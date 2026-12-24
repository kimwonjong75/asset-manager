import { sha256 } from './ledgerCodec';
import { encodePortfolio } from './portfolioCodec';
import type { PortfolioSaveSnapshot } from '../types/portfolioSave';
import type { ParsedPortfolioPayload } from './parsePortfolioPayload';
import type { DriveEntry, DriveStamp, LedgerCommit, LedgerIndex, LedgerMark } from '../types/driveLedger';
import { normalizeTaxBook } from './taxBook';
import { mergeEvidence, recoveryChoices } from './taxRecovery';

export const LEDGER_PREFIX = 'am-ledger-v2-';
export const LEGACY_NAME = 'portfolio.json';
export const COPY_PREFIX = 'am-safecopy-v2-';
export const MANUAL_PREFIX = 'am-manualcopy-v2-';
export const generationName = (n: number) => LEDGER_PREFIX + String(n).padStart(12, '0') + '.am2';
export const receiptName = (n: number) => generationName(n) + '.ok';
export const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]+$/.test(value);
const validHash = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
export function stamp(f: DriveStamp): DriveStamp {
  const {id,version,modifiedTime,sha256Checksum,headRevisionId} = f;
  return {id,version,modifiedTime,sha256Checksum,headRevisionId};
}
export function identical(a?: DriveStamp, b?: DriveStamp) {
  if (!a || !b || a.id !== b.id || a.modifiedTime !== b.modifiedTime) return false;
  // A v2 source has no stored byte evidence. Never relax its version check.
  if (!a.sha256Checksum) return a.version === b.version && (!a.headRevisionId || a.headRevisionId === b.headRevisionId);
  return a.sha256Checksum === b.sha256Checksum && a.headRevisionId === b.headRevisionId;
}
export class LedgerConflict extends Error {
  constructor(message = '다른 PC의 저장을 확인했습니다. 현재 작업을 내려받은 다음 최신 원장과 대조하세요.') {
    super(message);
    this.name = 'LedgerConflict';
  }
}
export class OccupiedId extends Error {}
export function ensure(condition: unknown, message?: string): asserts condition {
  if (!condition) throw new LedgerConflict(message);
}
const broken = '저장 파일의 내용·위치·연결 또는 확인 기록이 다릅니다. 저장을 멈추고 원래 ID의 파일과 별도 백업을 대조하세요.';
const oldProof = '이전 형식의 확인 기록으로 내용을 입증할 수 없습니다. 기존 파일을 보존하고 격리 사본에서 마지막 정상 백업과 거래를 대조하세요.';
export function bodyProperties(c: LedgerCommit, digest: string) {
  ensure(c.operation && c.ledger);
  return {parent:c.parent, prior:c.prior, next:c.next, receipt:c.receipt, operation:c.operation,
    ledger:c.ledger, generation:String(c.generation), digest};
}
function identity(f: DriveEntry) {
  return [f.id,f.name,f.parents[0],f.modifiedTime,f.createdTime,f.headRevisionId,f.sha256Checksum,
    Object.entries(f.appProperties ?? {}).sort(([a],[b])=>a<b?-1:a>b?1:0)];
}
export async function receiptProperties(f: DriveEntry) {
  const { generation, operation, digest } = f.appProperties!;
  return { generation, target:f.id, operation, digest, seal:await sha256(JSON.stringify(identity(f))) };
}
export function ledgerIndex(files: DriveEntry[], mark?: LedgerMark, folder = files[0]?.parents?.[0]): LedgerIndex {
  const old = files.filter(f => f.name === LEGACY_NAME && !f.trashed);
  const entries = files.filter(f => f.name.startsWith(LEDGER_PREFIX));
  const proofs = entries.filter(f => f.name.endsWith('.ok'));
  const receipts = new Map(proofs.map(f => [f.id,f]));
  const chain = entries.filter(f => !f.name.endsWith('.ok')).sort((a,b) => a.name.localeCompare(b.name));
  ensure(old.length <= 1 && new Set(files.map(f => f.id)).size === files.length, broken);
  for (const f of [...old,...entries]) {
    ensure(validId(folder) && f.parents?.length === 1 && f.parents[0] === folder && validId(f.id) &&
      typeof f.version === 'string' && /^\d+$/.test(f.version) && f.modifiedTime && f.trashed === false &&
      (f.sha256Checksum === undefined || validHash(f.sha256Checksum)) &&
      (f.headRevisionId === undefined || !!f.headRevisionId), broken);
  }
  const reserved = new Set(files.map(f=>f.id));
  const operations = new Set<string>();
  for (const [i,f] of chain.entries()) {
    const p = f.appProperties, prev = chain[i-1];
    ensure(f.name === generationName(i+1) && p && validId(p.receipt) && validId(p.next) &&
      p.parent === (prev?.id ?? 'root') && (!prev || prev.appProperties?.next === f.id) &&
      (i+1 < chain.length || !reserved.has(p.next)) && p.receipt !== p.next, broken);
    const r = receipts.get(p.receipt);
    ensure(r || (i === chain.length-1 && !reserved.has(p.receipt)),broken);
    // Generation files are create-only. Even byte-identical replacements have no valid edit time.
    ensure(!f.createdTime || f.createdTime === f.modifiedTime,broken);
    if (r) ensure((!r.createdTime || r.createdTime === r.modifiedTime) &&
      r.name === receiptName(i+1) && r.appProperties?.target === f.id &&
      r.appProperties.generation === String(i+1),broken);
    if (p.operation) {
      ensure(validId(p.operation) && !operations.has(p.operation) && validHash(p.digest) &&
        p.ledger === chain[0].id && p.generation === String(i+1) && Object.keys(p).length === 8 &&
        (prev ? validHash(p.prior) : p.prior === '0') && (!f.sha256Checksum || p.digest === f.sha256Checksum),broken);
      operations.add(p.operation);
    } else {
      ensure(!prev?.appProperties?.operation && Object.keys(p).length === 4 &&
        p.prior === (prev?.version ?? '0') && r?.appProperties?.version === f.version,oldProof);
    }
  }
  for (const f of proofs) {
    const g = Number(f.appProperties?.generation);
    ensure(chain[g-1]?.appProperties?.receipt === f.id && f.name === receiptName(g),broken);
  }
  const head = chain.at(-1);
  if (mark) ensure(chain[mark.generation-1]?.id === mark.id, broken);
  return { legacy: old[0], head, chain, receipts, confirmed: !!head && receipts.has(head.appProperties!.receipt) };
}

/** Reconstruct the exact receipt bytes, including the body revision, from independently listed metadata. */
export async function verifyChain(index: LedgerIndex, mark?: LedgerMark) {
  const pairs = await Promise.all(index.chain.map(async (f,i) => {
    const p = f.appProperties!, r = index.receipts.get(p.receipt);
    ensure(validHash(f.sha256Checksum),broken);
    if (p.operation) ensure(p.digest === f.sha256Checksum,broken);
    if (!r) {
      ensure(!mark?.pair || mark.generation !== i+1,'저장이 완료된 세대의 확인 파일이 없습니다. 원래 ID로 복원하세요.');
      return;
    }
    const link: Record<string,string> = p.operation ? await receiptProperties(f) :
      {generation:String(i+1),target:f.id,version:f.version};
    const payload = JSON.stringify(link);
    const expected = await sha256(p.operation ? payload : encodePortfolio(payload));
    ensure(r.sha256Checksum === expected && r.appProperties &&
      Object.keys(r.appProperties).length === Object.keys(link).length &&
      Object.entries(link).every(([k,v])=>r.appProperties?.[k] === v),broken);
    const pair = await sha256(JSON.stringify([identity(f),identity(r)]));
    if (mark?.generation === i+1 && mark.pair) ensure(mark.pair === pair,broken);
    return pair;
  }));
  index.chain.forEach((f,i) => {
    if (i && f.appProperties?.operation) ensure(f.appProperties.prior === pairs[i-1],broken);
  });
  return {...index,pair:pairs.at(-1)};
}

export function checkCommit(c: LedgerCommit, head: DriveEntry, generation: number) {
  const p = head.appProperties;
  ensure(c && p && (p.operation ? c.schema === 3 && c.operation === p.operation && c.ledger === p.ledger &&
    validHash(c.legacy?.sha256Checksum) : c.schema === 2) &&
    c.id === head.id && c.generation === generation && c.next === p.next && c.receipt === p.receipt &&
    c.parent === p.parent && c.prior === p.prior && validId(c.legacy?.id) && c.legacy.version &&
    c.legacy.modifiedTime && typeof c.content === 'string',broken);
  portfolio(c.content, true);
}

// Object insertion order and whitespace are not edits. Keep array order and every persisted field.
export function samePortfolio(before: string, after: string) {
  const equal = (a: unknown,b: unknown): boolean => {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const right = b as Record<string,unknown>;
    return Object.keys(a).length === Object.keys(b).length &&
      Object.entries(a).every(([key,value]) => Object.hasOwn(right,key) && equal(value,right[key]));
  };
  return before === after || equal(JSON.parse(before),JSON.parse(after));
}
export function portfolio(json: string, protectedFile = false) {
  const raw = JSON.parse(json);
  ensure(Array.isArray(raw?.assets) && ['buyHistory','sellHistory','portfolioHistory'].every(k =>
    Array.isArray(raw[k]) || (!protectedFile && raw[k] === undefined)) && (!protectedFile || raw.taxBook),
    '보유·거래·세무 자료가 없는 파일로 저장할 수 없습니다.');
  normalizeTaxBook(raw.taxBook);
  return raw as Record<string, unknown>;
}
export function upgradePortfolio(json: string) {
  const raw = portfolio(json);
  ensure((raw.assets as unknown[]).length || (raw.sellHistory as unknown[] | undefined)?.length ||
    (raw.buyHistory as unknown[] | undefined)?.length, '빈 원장은 자동 전환할 수 없습니다.');
  return JSON.stringify({ buyHistory: [], sellHistory: [], portfolioHistory: [], taxBook: normalizeTaxBook(undefined), ...raw });
}
export function guardEvidence(previous: string, current: string) {
  const before = portfolio(previous,true), after = portfolio(current,true);
  const base = normalizeTaxBook(before.taxBook), next = normalizeTaxBook(after.taxBook);
  const reason = '기존 세무 자료 또는 거래가 누락되었습니다. 현재본을 내보내고 최신 원장에 변경분만 반영하세요.';
  ensure(recoveryChoices(mergeEvidence(next,base)).length === recoveryChoices(next).length, reason);
  for (const key of ['buyHistory','sellHistory'] as const) {
    const rows = after[key] as { id?: string }[];
    const ids = new Set(rows.map(r => r.id));
    const linked = new Set([...base.events.map(e => e.recordId), ...base.reports.flatMap(r => r.comparedIds ?? []),
      ...(base.comparisons ?? []).flatMap(c => c.rows.map(r => r.recordId))]);
    ensure((before[key] as { id?: string }[]).every(r => !r.id || !linked.has(r.id) || ids.has(r.id)),reason);
  }
  ensure((after.assets as unknown[]).length || (after.buyHistory as unknown[]).length ||
    (after.sellHistory as unknown[]).length,reason);
}
/** Restore/import must not silently roll transactions back. */
export function guardRestore(current: PortfolioSaveSnapshot, incoming: ParsedPortfolioPayload) {
  const reason = '백업에 최신 거래 또는 세무 근거가 누락되었습니다.';
  const next = incoming.taxBook;
  ensure(recoveryChoices(mergeEvidence(next,current.taxBook)).length === recoveryChoices(next).length,reason);
  for (const key of ['buyHistory','sellHistory'] as const) {
    const rows = new Map(incoming[key].map(r => [r.id,r]));
    ensure(current[key].every(r => rows.has(r.id) && JSON.stringify(rows.get(r.id)) === JSON.stringify(r)),reason);
  }
  ensure(!current.assets.length || incoming.assets.length, reason);
}

export function ledgerDifferences(source: string, target: string) {
  const a = portfolio(source), b = portfolio(target);
  return [['assets','보유'],['buyHistory','매수'],['sellHistory','매도']].map(([key,label]) => {
    const index = (v: unknown) => new Map(((v ?? []) as { id?: string }[])
      .map((r,i) => [r.id ?? '#' + i,JSON.stringify(r)]));
    const left = index(a[key]), right = index(b[key]);
    const added = [...left.keys()].filter(id => !right.has(id)).length;
    const other = [...right.keys()].filter(id => !left.has(id)).length;
    const changed = [...left].filter(([id,row]) => right.has(id) && right.get(id) !== row).length;
    return label + ' · 구버전만 ' + added + '건 / 신버전만 ' + other + '건 / 내용 차이 ' + changed + '건';
  });
}
