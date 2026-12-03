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
}
export interface PortfolioReferenceRequest {
  date: string;
}

export interface PortfolioReferenceHistory {
  request: PortfolioReferenceRequest;
  stockKey: string;
  cryptoKey: string;
  stock: Record<string, { data?: Record<string, number> }>;
  crypto: Record<string, { data?: Record<string, number> }>;
  asOf: Date;
}
