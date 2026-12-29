import type { OwnerId } from './owner';

export interface TaxAccount {
  owner: OwnerId;
  broker: string;
  account: string;
  method: 'FIFO' | 'unverified';
}
export interface Security extends TaxAccount {
  market: string;
  ticker: string;
  currency: string;
}
export interface Settlement {
  settlementDate: string;
  fx?: { rate: string; unit: 1 | 100; date: string; source: string };
  amountKRW?: number;
  feeKRW: number;
  taxKRW: number;
  costsIncluded: boolean;
}
export interface FillEvidence extends Partial<Settlement> {
  sourceRow?: string;
  executedAt?: string; // ISO 8601 with offset
  sequence?: number;
}
export interface JournalEntry extends Security, FillEvidence {
  readonly id: string;
  sourceRow: string;
  source: string;
  tradeDate: string;
  replaces?: string;
  recordId?: string;
}
export interface StockTrade extends JournalEntry {
  kind: 'buy' | 'sell' | 'transferIn';
  quantity: string;
  unitPrice?: string;
  foreignTotal?: string;
  acquiredOn?: string;
}
export interface CorporateAction extends JournalEntry {
  kind: 'split' | 'rename' | 'transfer' | 'spinoff' | 'cancel';
  destination?: Security;
  lotId?: string;
  quantity?: string;
  ratio?: string;
  movedBasisKRW?: number;
}
export type TaxEvent = StockTrade | CorporateAction;
export interface TaxLot extends Security {
  id: string;
  acquiredOn: string;
  quantity: string;
  remaining: string;
  basisKRW: number;
  remainingKRW: number;
  links: string[];
}
export interface Allocation {
  lotId: string;
  quantity: string;
  basisKRW: number;
}
export interface Amounts {
  proceedsKRW: number;
  basisKRW: number;
  feeKRW: number;
}
export interface TaxSale extends Amounts {
  trade: StockTrade;
  netKRW: number;
  allocations: Allocation[];
}
export interface BrokerLine extends Amounts {
  ticker: string;
  quantity: number;
  netKRW?: number;
}
export interface ReportScope {
  owner: OwnerId;
  broker: string;
  account: string; // * = 전계좌
  asOf: string;
  version: number;
}
export interface BrokerReport extends ReportScope {
  year: number;
  status: 'provisional' | 'final';
  totals?: Amounts;
  rows: BrokerLine[];
  comparedIds?: string[];
}
export interface OpenLine {
  line: number;
  date: string;
  qty: number;
  foreign: number;
  shownFX: number;
  costKRW: number;
}
export interface OpenPosition {
  ticker: string;
  quantity: number;
  currency: string;
  totalForeign: number;
  fxUnit: number;
  displayKRW?: number;
  price?: number;
  lots: OpenLine[];
}
export interface BalanceSheet extends ReportScope {
  positions: OpenPosition[];
}
export interface AnnualPolicy {
  year: number;
  annualDeductionKRW: number;
  ratePct: number;
  rounding: 'floor' | 'round';
  condition: 'ordinary' | 'review';
}
/** Separate broker statement for comparison only. Never assigns an owner or enters the journal. */
export interface StatementComparison {
  broker: string;
  source: string;
  scope: 'all';
  status: 'provisional';
  year: number;
  asOf: string;
  version: number;
  rows: (BrokerLine & { recordId: string; sellDate: string; currency: string })[];
  example?: AnnualPolicy;
}
export interface TaxBook {
  comparisons?: StatementComparison[];
  schema: 1;
  events: TaxEvent[];
  /** Derived, never trusted when reading a file. */
  calculated?: TaxReplay;
  reports: BrokerReport[];
  balances: BalanceSheet[];
  policies: AnnualPolicy[];
}
export interface TaxReplay {
  lots: TaxLot[];
  sales: TaxSale[];
  issues: { event: TaxEvent; reason: string }[];
}
export interface LegacyInput {
  soldUnit: number;
  soldFxPerUnit: number;
  averageUnit: number;
  basisFxPerUnit: number;
}
export interface ReconciliationInput {
  ticker: string;
  quantity: number;
  broker: BrokerLine | Amounts;
  legacy: LegacyInput;
}
export interface TaxExample {
  taxYear: number;
  sales: ReconciliationInput[];
  positions: OpenPosition[];
  simulation: { ratePerUnit: Record<string, number>; annualDeductionKRW: number; ratePct: number };
}
export interface TaxFieldsProps {
  exchange?: string;
  categoryId: number;
  owner?: OwnerId;
  bound?: TaxAccount;
  mode: 'edit' | 'new' | 'fill' | 'sell';
}
export interface Fraction { n: bigint; d: bigint }
