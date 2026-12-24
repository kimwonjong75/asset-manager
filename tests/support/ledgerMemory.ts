import { DriveLedger } from '../../services/driveLedger';
import type { LedgerCommit, DriveEntry, LedgerTransport, LedgerWrite, LedgerMark, LedgerIntent } from '../../types/driveLedger';
import { generationName, receiptName, LEGACY_NAME, OccupiedId, bodyProperties } from '../../utils/driveLedger';
import { bytesOf, decodeLedger } from '../../utils/ledgerCodec';

export class LedgerMemory implements LedgerTransport {
  readonly files = new Map<string, DriveEntry>();
  readonly content = new Map<string,string>();
  private serial = 0;
  readonly folder = 'folder';
  private last?: LedgerMark;
  unavailable = false;
  fail: 'before' | 'after' | undefined;
  onCreate?: () => Promise<void>;
  constructor(original: string) { this.editLegacy(original); }
  connect() { return new DriveLedger(this); }
  editLegacy(original: string, id = 'original') {
    const version = String(++this.serial);
    this.files.set(id, { id, version, name: LEGACY_NAME, parents:['folder'], modifiedTime:version, trashed:false });
    this.content.set(id,original);
  }
  readonly intents = new Map<string, LedgerIntent>();
  intent(operation: string) { return this.intents.get(operation); }
  remember(operation: string,intent?: LedgerIntent) {
    if (intent) this.intents.set(operation,intent);
    else this.intents.delete(operation);
  }
  watermark() { return this.last; }
  mark(generation: number, id: string, pair:string) { this.last = {generation,id,pair}; }
  async list() {
    if (this.unavailable) throw Error('offline');
    return [...this.files.values()].map(f => structuredClone(f));
  }
  async read(id: string) { return decodeLedger(await this.readRaw(id)); }
  async readRaw(id: string) {
    const body = this.content.get(id);
    if (body === undefined) throw Error('missing');
    return bytesOf(body);
  }
  async ids(n: number) { return Array.from({length:n}, () => 'id' + ++this.serial); }
  async confirm(c: LedgerCommit, link: Record<string,string>) {
    if (this.files.has(c.receipt)) throw new OccupiedId();
    const entry = {id:c.receipt,version:'1',modifiedTime:new Date(1700000000000 + ++this.serial).toISOString(),
      createdTime:new Date(1700000000000 + this.serial).toISOString(),headRevisionId:'receipt1',
      name:receiptName(c.generation),parents:['folder'],trashed:false,appProperties:link};
    this.files.set(c.receipt,entry);
    this.content.set(c.receipt,JSON.stringify(link));
    return {...entry};
  }
  async create({commit:c,encoded,digest}: LedgerWrite) {
    await this.onCreate?.();
    if (this.fail === 'before') throw Error('offline');
    if (this.files.has(c.id)) throw new OccupiedId();
    const entry = {id:c.id,version:'1',modifiedTime:String(++this.serial),headRevisionId:'body1',name:generationName(c.generation),
      parents:['folder'],trashed:false,appProperties:bodyProperties(c,digest)};
    this.files.set(c.id,entry);
    this.content.set(c.id,encoded);
    if (this.fail === 'after') throw Error('response lost');
    return {...entry};
  }
}
