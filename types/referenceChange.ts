import type { EnrichedIndicatorData } from '../hooks/useEnrichedIndicators';

export interface ReferenceClose {
  date: string;
  price: number;
}

export interface ReferenceChange {
  date: string;
  percent: number;
}

export interface ReferenceChangeValueProps {
  change?: ReferenceChange;
  showLabel?: boolean;
  pending?: boolean;
}
export interface PortfolioReferenceRequest {
  date: string;
  requestedAt: Date;
}

export interface ReferenceCloseSeries {
  closes: Readonly<Record<string, number>>;
  startedAt: Date;
  requestedDate?: string;
}

export type ReferenceCloseBatch = ReadonlyMap<string, ReferenceCloseSeries>;

export interface EnrichedReferenceResult {
  enrichedMap: Map<string, EnrichedIndicatorData>;
  referenceCloseSeries: ReferenceCloseBatch;
}

export interface PortfolioReferenceHistory {
  request: PortfolioReferenceRequest | null;
  attemptedKeys: ReadonlySet<string>;
  batches: readonly ReferenceCloseBatch[];
}
