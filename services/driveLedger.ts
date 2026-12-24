import { decodeLedger, encodeLedger, sha256 } from '../utils/ledgerCodec';
import type { ConfirmedLedger, DriveEntry, LedgerCommit, LedgerIndex, LedgerNotice, LedgerTransport, LedgerWrite } from '../types/driveLedger';
import { checkCommit, ensure, guardEvidence, identical, ledgerDifferences, ledgerIndex, LedgerConflict,
  OccupiedId, receiptProperties, samePortfolio, verifyChain, stamp, upgradePortfolio, validId } from '../utils/driveLedger';

export { LedgerConflict };

/** One instance per logged-in reader. Reading a backup must never move the writer's base. */
export class DriveLedger {
  private index?: LedgerIndex;
  private commit?: LedgerCommit;
  private legacyText?: string;
  private pending?: LedgerWrite;
  private writing = false;
  private stopped = false;
  notice: LedgerNotice | null = null;

  constructor(private readonly io: LedgerTransport, private readonly readOnly = false) {}
  get remote() { return this.commit?.content; }
  get unsaved() { return this.pending?.commit.content; }
  get legacy() { return this.legacyText; }
  get ready() { return !!this.commit && !this.notice && !this.stopped; }
  close() { this.stopped = true; }

  private async lookup<T>(read: () => Promise<T>): Promise<T> {
    for (let attempt=0; ; attempt++) {
      ensure(!this.stopped);
      try { return await read(); }
      catch (e) { if (e instanceof LedgerConflict || attempt >= 2) throw e; }
    }
  }
  private async scan(expect?: string, receipt = false) {
    return this.lookup(async () => {
      const files = await this.io.list();
      const mark = this.io.watermark();
      const index = ledgerIndex(files,mark,this.io.folder);
      if (expect && !index.chain.some(f=>f.id === expect)) {
        if (index.head && index.head.id !== this.pending?.commit.parent) throw new LedgerConflict();
        throw Error('Pending visibility');
      }
      if (receipt && !index.confirmed) throw Error('Pending confirmation');
      // Metadata usually supplies these hashes. Never substitute decoded/re-encoded JSON.
      for (const file of files) {
        if (!file.sha256Checksum) file.sha256Checksum = await sha256(await this.io.readRaw(file.id));
      }
      const verified = await verifyChain(index,mark);
      ensure(!this.stopped);
      return verified;
    });
  }
  private async stableRead(f: DriveEntry, old = false) {
    const bytes = await this.lookup(()=>this.io.readRaw(f.id));
    ensure(await sha256(bytes) === f.sha256Checksum);
    const index = await this.scan();
    ensure(identical(f,old ? index.legacy : index.head));
    return decodeLedger(bytes);
  }
  private async readCommit(index: LedgerIndex) {
    ensure(index.head);
    const read: LedgerCommit = JSON.parse(await this.stableRead(index.head));
    checkCommit(read,index.head,index.chain.length);
    return read;
  }
  private async observeLegacy(index: LedgerIndex) {
    const base = this.commit;
    ensure(base && index.legacy, '기존 원본을 찾지 못했습니다. 삭제·이동·접근 권한과 이전 ID를 확인하세요.');
    if (identical(base.legacy,index.legacy)) return;
    ensure(base.legacy.id === index.legacy.id, '기존 원본 ID가 다릅니다. 원래 파일을 복구한 후 다시 여세요.');
    const old = await this.stableRead(index.legacy,true);
    this.legacyText = old;
    this.index = index;
    this.notice = { kind: 'legacy', message: '구버전에서 원본이 변경되어 저장을 중단했습니다. 두 파일을 내려받고 차이를 확인하세요.',
      changes: ledgerDifferences(old,base.content) };
  }
  private accept(index: LedgerIndex, commit: LedgerCommit) {
    ensure(index.confirmed && index.pair);
    if (!this.readOnly) {
      this.io.mark(commit.generation,commit.id,index.pair);
      if (commit.operation) this.io.remember(commit.operation);
    }
    this.index = index;
    this.commit = commit;
    this.pending = undefined;
    this.legacyText = undefined;
    this.notice = null;
  }
  async open(): Promise<string> {
    ensure(!this.stopped && !this.index && !this.writing);
    const index = await this.scan();
    if (this.readOnly) ensure(index.head && index.confirmed,'확인된 원장이 없습니다. 저장 중단과 누락 여부를 확인하세요.');
    if (!index.head) {
      ensure(index.legacy, '저장 파일이 보이지 않습니다. 빈 파일을 만들지 않았습니다. 폴더와 권한을 확인하세요.');
      const text = await this.stableRead(index.legacy,true);
      upgradePortfolio(text);
      this.legacyText = text;
      this.index = index;
      this.notice = {kind:'start', message:'최신 기존 원본을 읽었습니다. 이전 PC의 편집을 마치고 백업한 뒤 분리 저장을 시작하세요.'};
      return text;
    }
    if (!index.confirmed) {
      const op = index.head.appProperties?.operation;
      const intent = op && this.io.intent(op);
      ensure(intent && intent.id === index.head.id && intent.digest === index.head.sha256Checksum &&
        (!intent.uploaded || identical(intent.uploaded,index.head)),
        '확인 파일이 없습니다. 원래 저장 탭에서 재시도하거나 원래 ID의 확인 파일과 백업을 복구하세요. 새 원장을 만들지 마세요.');
      const bytes = await this.lookup(()=>this.io.readRaw(intent.id));
      ensure(await sha256(bytes) === intent.digest);
      const commit: LedgerCommit = JSON.parse(await decodeLedger(bytes));
      checkCommit(commit,index.head,index.chain.length);
      this.index = index;
      this.pending = {...intent,commit,encoded:new TextDecoder().decode(bytes)};
      this.notice = {kind:'retry',message:'이 기기에서 시작한 저장의 확인 기록이 없습니다. 같은 작업을 검증하고 재시도하세요.'};
      return commit.content;
    }
    const commit = await this.readCommit(index);
    const current = await this.scan();
    ensure(current.confirmed && current.pair === index.pair && identical(current.head,index.head));
    this.accept(current,commit);
    try { await this.observeLegacy(current); }
    catch (e) { this.block(e); }
    return commit.content;
  }
  /** An independent reader must not advance the editor's watermark or resume an upload. */
  async readConfirmed(assertLocal: () => void = () => {}): Promise<ConfirmedLedger> {
    const base = this.index;
    const changed = '현재 탭과 Drive 원장이 다릅니다. 작업 사본을 보존하고 최신 원장을 다시 여세요.';
    const guard = () => {
      assertLocal();
      ensure(this.ready && !this.writing && !this.pending && this.index === base,changed);
    };
    guard();
    ensure(base?.confirmed && base.pair && base.head,changed);
    const reader = new DriveLedger(this.io,true);
    const content = await reader.open();
    guard();
    const index = reader.index;
    const commit = reader.commit;
    ensure(reader.ready && index?.confirmed && index.head && commit && index.pair === base.pair &&
      index.chain[0].id === base.chain[0].id && commit.generation === base.chain.length &&
      commit.id === base.head.id && content === this.remote,changed);
    const receipt = index.receipts.get(commit.receipt);
    ensure(receipt?.createdTime && Number.isFinite(Date.parse(receipt.createdTime)) &&
      index.head.sha256Checksum && receipt.sha256Checksum,'확인 기록의 시각 또는 해시를 확인할 수 없습니다. 연결을 확인하고 다시 여세요.');
    return {
      content,ledgerId:index.chain[0].id,generation:commit.generation,
      receiptCreatedAt:new Date(receipt.createdTime).toISOString(),checkedAt:new Date().toISOString(),
      bodySHA256:index.head.sha256Checksum,receiptSHA256:receipt.sha256Checksum,
      // An earlier successful daily backup can predate today's latest save.
      sourceAt:async (generation,bodyHash) => {
        guard();
        if (!Number.isSafeInteger(generation) || generation < 1) return;
        const entry = index.chain[generation-1];
        if (!entry || entry.sha256Checksum !== bodyHash) return;
        if (generation === commit.generation) return content;
        const bytes = await reader.lookup(()=>this.io.readRaw(entry.id));
        ensure(await sha256(bytes) === bodyHash,changed);
        const previous: LedgerCommit = JSON.parse(await decodeLedger(bytes));
        checkCommit(previous,entry,generation);
        guard();
        return previous.content;
      },
      recheck:async () => {
        guard();
        const now = await reader.scan();
        guard();
        ensure(now.confirmed && now.pair === index.pair && identical(index.legacy,now.legacy) &&
          now.chain.length === commit.generation && now.head?.id === commit.id,changed);
      },
      assertLocal:guard,
    };
  }
  private block(error: unknown) {
    if (this.notice?.kind === 'legacy') return;
    this.notice = error instanceof LedgerConflict ? {kind:'stale',message:error.message} :
      {kind:'retry', message:'Drive 확인을 완료하지 못했습니다. 저장되지 않은 작업을 내려받고 연결 후 재시도하세요.'};
  }
  private async checkBase() {
    const latest = await this.scan();
    ensure(this.index && latest.confirmed && latest.pair === this.index?.pair && identical(latest.head,this.index.head));
    await this.observeLegacy(latest);
    ensure(!this.notice);
    return latest;
  }
  async check() {
    if (!this.ready || this.writing) return;
    const head = this.index?.head;
    try {
      const latest = await this.scan();
      if (this.writing || head !== this.index?.head) return;
      ensure(latest.confirmed && latest.pair === this.index?.pair && identical(latest.head,head));
      await this.observeLegacy(latest);
    } catch (e) { this.block(e); }
  }
  /** No UPDATE. The previous generation owns the only permitted ID for its successor. */
  private async publish(content: string, basis: LedgerIndex, archivedLegacy?: string) {
    const previous = basis.head;
    ensure(basis.legacy && (!previous || basis.pair));
    const ids = await this.io.ids(previous ? 2 : 3);
    const id = previous ? previous.appProperties?.next : ids[2];
    ensure(validId(id) && validId(ids[0]) && validId(ids[1]) &&
      new Set([id,ids[0],ids[1],basis.legacy.id]).size === 4);
    const commit: LedgerCommit = {schema:3, ledger:basis.chain[0]?.id ?? id, operation:crypto.randomUUID(),
      generation:basis.chain.length+1,id,parent:previous?.id ?? 'root',prior:basis.pair ?? '0',
      next:ids[0],receipt:ids[1],legacy:stamp(basis.legacy),content,...(archivedLegacy ? {archivedLegacy} : {})};
    const encoded = await encodeLedger(JSON.stringify(commit));
    const digest = await sha256(encoded);
    const fresh = await this.scan();
    ensure(identical(fresh.legacy,basis.legacy) && (previous ? fresh.confirmed &&
      fresh.pair === basis.pair && identical(fresh.head,previous) : !fresh.head));
    this.pending = {commit,encoded,digest};
    await this.send(this.pending);
  }
  private async send(write: LedgerWrite) {
    ensure(!this.stopped);
    const {commit,digest} = write;
    ensure(commit.operation);
    this.io.remember(commit.operation,{id:commit.id,digest});
    try {
      const uploaded = await this.io.create(write);
      write.uploaded = {...uploaded,sha256Checksum:uploaded.sha256Checksum ?? digest};
      this.io.remember(commit.operation,{id:commit.id,digest,uploaded:stamp(write.uploaded)});
    }
    catch (e) { if (!(e instanceof OccupiedId)) throw e; }
    await this.verify(write);
  }
  private async verify(write: LedgerWrite) {
    const {commit,digest} = write;
    const next = await this.scan(commit.id);
    ensure(next.head?.id === commit.id && next.head.sha256Checksum === digest &&
      next.head.appProperties?.operation === commit.operation && (!write.uploaded || identical(write.uploaded,next.head)));
    write.uploaded = stamp(next.head);
    this.io.remember(commit.operation!,{id:commit.id,digest,uploaded:write.uploaded});
    const saved = await this.readCommit(next);
    ensure(JSON.stringify(saved) === JSON.stringify(commit));
    if (!next.confirmed) {
      const link = await receiptProperties(next.head);
      ensure(!this.stopped);
      try {
        const receipt = await this.io.confirm(saved,link);
        write.receipt = {...receipt,sha256Checksum:receipt.sha256Checksum ?? await sha256(JSON.stringify(link))};
      }
      catch (e) { if (!(e instanceof OccupiedId)) throw e; }
    }
    const confirmed = await this.scan(commit.id,true);
    ensure(identical(confirmed.head,next.head) && (!write.receipt || identical(write.receipt,confirmed.receipts.get(commit.receipt))));
    this.accept(confirmed,saved);
    await this.observeLegacy(confirmed);
    ensure(!this.notice);
  }
  private async recoverPending() {
    const write = this.pending;
    ensure(write);
    const p = write.commit;
    const index = await this.scan();
    if (index.head?.id === p.id) return this.verify(write);
    ensure(!write.uploaded && (p.parent === 'root' ? !index.head :
      index.confirmed && index.pair === p.prior && identical(index.head,this.index?.head)) && identical(index.legacy,p.legacy));
    await this.send(write);
  }
  private async exclusive(task: () => Promise<void>) {
    ensure(!this.readOnly && !this.stopped && !this.writing);
    this.writing = true;
    try { await task(); }
    catch (e) { this.block(e); throw e; }
    finally { this.writing = false; }
  }
  async start() {
    ensure(this.notice?.kind === 'start' && this.index?.legacy && !this.commit);
    const basis = this.index;
    return this.exclusive(async () => {
      ensure(basis.legacy);
      const latest = await this.stableRead(basis.legacy,true);
      ensure(latest === this.legacyText);
      await this.publish(upgradePortfolio(latest),basis);
    });
  }
  async acknowledge() {
    ensure(this.notice?.kind === 'legacy' && this.index?.legacy && this.legacyText && this.commit);
    const basis = this.index, archive = this.legacyText, content = this.commit.content;
    return this.exclusive(async () => {
      ensure(basis.legacy && await this.stableRead(basis.legacy,true) === archive);
      this.notice = null;
      await this.publish(content,basis,archive);
    });
  }
  async retry() {
    ensure(this.notice?.kind === 'retry');
    return this.exclusive(async () => {
      this.notice = null;
      if (this.pending) await this.recoverPending();
      else if (this.commit) await this.checkBase();
      else throw new LedgerConflict('전환을 완료하지 못했습니다. 최신 원본을 다시 여세요.');
    });
  }
  async save(content: string) {
    ensure(this.ready && this.commit);
    return this.exclusive(async () => {
      const base = await this.checkBase();
      ensure(this.commit);
      try { guardEvidence(this.commit.content,content); }
      catch { throw new LedgerConflict('기존 세무 증빙·연결 거래 누락 또는 빈 원장입니다. 작업을 내려받고 원본을 확인하세요.'); }
      if (!samePortfolio(this.commit.content,content)) await this.publish(content,base);
    });
  }
}
