export interface DriveStamp {
  id: string;
  version: string;
  modifiedTime: string;
  sha256Checksum?: string;
  headRevisionId?: string;
}
export interface DriveEntry extends DriveStamp {
  name: string;
  createdTime?: string;
  trashed: boolean;
  parents: string[];
  appProperties?: Record<string,string>;
}
export interface LedgerCommit {
  schema: 2 | 3;
  operation?: string;
  ledger?: string;
  generation: number;
  id: string;
  parent: string;
  prior: string;
  next: string;
  receipt: string;
  legacy: DriveStamp;
  /** Only on explicit resolution. Original legacy payload retained without merging. */
  archivedLegacy?: string;
  content: string;
}
export interface LedgerIndex {
  legacy?: DriveEntry;
  head?: DriveEntry;
  chain: DriveEntry[];
  receipts: Map<string, DriveEntry>;
  pair?: string;
  confirmed: boolean;
}
export interface LedgerWrite {
  commit: LedgerCommit;
  encoded: string;
  digest: string;
  uploaded?: DriveStamp;
  receipt?: DriveStamp;
}
export interface LedgerIntent {
  id: string;
  digest: string;
  uploaded?: DriveStamp;
}
export interface LedgerMark {
  generation: number;
  id: string;
  pair?: string;
}
export interface LedgerTransport {
  folder: string;
  intent: (operation: string) => LedgerIntent | undefined;
  remember: (operation: string, intent?: LedgerIntent) => void;
  list: () => Promise<DriveEntry[]>;
  ids: (count: number) => Promise<string[]>;
  readRaw: (id: string) => Promise<ArrayBuffer>;
  create: (write: LedgerWrite) => Promise<DriveStamp>;
  confirm: (entry: LedgerCommit, link: Record<string,string>) => Promise<DriveStamp>;
  watermark: () => LedgerMark | undefined;
  mark: (generation: number, id: string, pair: string) => void;
}
export interface LedgerNotice {
  kind: 'start' | 'legacy' | 'stale' | 'unavailable' | 'retry' | 'busy' | 'invalid';
  message: string;
  changes?: string[];
  hasLocal?: boolean;
}
export interface LedgerControls {
  savePending: boolean;
  storageNotice: LedgerNotice | null;
  startLedger: () => Promise<void>;
  retryLedger: () => Promise<void>;
  downloadLedger: (which: 'local' | 'legacy' | 'remote') => void;
  acknowledgeLegacy: () => Promise<void>;
}
export interface LedgerDialogProps {
  notice: LedgerNotice;
  controls: LedgerControls;
}

export interface ConfirmedLedger {
  content: string;
  ledgerId: string;
  generation: number;
  receiptCreatedAt: string;
  checkedAt: string;
  bodySHA256: string;
  receiptSHA256: string;
  sourceAt: (generation: number, bodyHash: string) => Promise<string | undefined>;
  recheck: () => Promise<void>;
  assertLocal: () => void;
}
export type ReadConfirmed = () => Promise<ConfirmedLedger>;
