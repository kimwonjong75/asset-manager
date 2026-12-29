export enum AssetCategory {
  KOREAN_STOCK = "한국주식",
  US_STOCK = "미국주식",
  FOREIGN_STOCK = "해외주식",
  OTHER_FOREIGN_STOCK = "기타해외주식",
  KOREAN_BOND = "한국채권",
  US_BOND = "미국채권",
  PHYSICAL_ASSET = "실물자산",
  CRYPTOCURRENCY = "암호화폐",
  CASH = "현금",
}

export enum Currency {
    KRW = "KRW",
    USD = "USD",
    JPY = "JPY",
    CNY = "CNY",
}

export const CURRENCY_SYMBOLS: Record<Currency, string> = {
    [Currency.KRW]: "₩",
    [Currency.USD]: "$",
    [Currency.JPY]: "¥",
    [Currency.CNY]: "¥",
};

/**
 * 원화 환산 환율. **USD/JPY만 실제로 제공된다.**
 *   · KRW — 항상 1이므로 저장하지 않는다.
 *   · CNY — 환율 소스가 없어 제공되지 않는다(`Currency`에는 있으나 미지원).
 *
 * `Currency`는 KRW·USD·JPY·CNY 4종이므로 `rates[asset.currency]` 조회는 **없을 수 있다**.
 * 그래서 KRW/CNY를 선택 필드로 선언해 타입이 런타임 현실과 일치하게 한다
 * (strict 이전에는 조회 실패가 조용히 `undefined`로 흘러 NaN/0을 만들 수 있었다).
 *
 * ⚠️ 부재 처리 관례가 코드베이스에 두 갈래로 존재하니 새 코드는 의도를 명시할 것:
 *   · `|| 0`      → 0원으로 평가(**과소평가**). `usePortfolioHistory`, `AllocationChart` 등
 *   · `null` 반환 → 평가 보류(**과소평가 금지**). `utils/turtlePositionView`
 */
export interface ExchangeRates {
  USD: number;
  JPY: number;
  /** 항상 1 — 보통 저장하지 않는다. */
  KRW?: number;
  /** 미지원(환율 소스 없음). 조회하면 undefined. */
  CNY?: number;
}

export const COMMON_EXCHANGES: string[] = [
  "KRX (코스피/코스닥)",
  "KONEX",
  "NASDAQ",
  "NYSE",
  "TSE (도쿄)",
  "SSE (상하이)",
  "HKEX (홍콩)",
  "KRX 금시장",
  "COMEX",
  "NYMEX",
  "주요 거래소 (종합)"
];

export const ALL_EXCHANGES: string[] = [
  "KRX (코스피/코스닥)",
  "KONEX",
  "NASDAQ",
  "NYSE",
  "AMEX",
  "NYSE American",
  "TSE (도쿄)",
  "SSE (상하이)",
  "SZSE (선전)",
  "HKEX (홍콩)",
  "KRX 금시장",
  "COMEX",
  "LBMA",
  "NYMEX",
  "CME",
  "ICE",
  "주요 거래소 (종합)"
];

export const inferCategoryFromExchange = (exchange: string): AssetCategory => {
  if (exchange.includes('KRX') || exchange.includes('KONEX')) {
    return AssetCategory.KOREAN_STOCK;
  } else if (['NASDAQ', 'NYSE', 'AMEX', 'NYSE American'].includes(exchange)) {
    return AssetCategory.US_STOCK;
  } else if (exchange.includes('TSE') || exchange.includes('도쿄')) {
    return AssetCategory.FOREIGN_STOCK;
  } else if (exchange.includes('SSE') || exchange.includes('SZSE') || exchange.includes('HKEX') || exchange.includes('상하이') || exchange.includes('선전') || exchange.includes('홍콩')) {
    return AssetCategory.FOREIGN_STOCK;
  } else if (exchange.includes('국채')) {
    if (exchange.includes('한국') || exchange.includes('대한민국')) {
      return AssetCategory.KOREAN_BOND;
    } else if (exchange.includes('미국')) {
      return AssetCategory.US_BOND;
    }
  } else if (exchange.includes('금') || exchange.includes('COMEX') || exchange.includes('LBMA') || exchange.includes('NYMEX') || exchange.includes('CME') || exchange.includes('ICE')) {
    return AssetCategory.PHYSICAL_ASSET;
  } else if (exchange.includes('거래소 (종합)')) {
    return AssetCategory.CRYPTOCURRENCY;
  }
  return AssetCategory.OTHER_FOREIGN_STOCK;
};

export const EXCHANGE_MAP: Record<string, string[]> = {
    [AssetCategory.KOREAN_STOCK]: ["KRX (코스피/코스닥)", "KONEX"],
    [AssetCategory.US_STOCK]: ["NASDAQ", "NYSE", "AMEX", "NYSE American"],
    [AssetCategory.FOREIGN_STOCK]: ["TSE (도쿄)", "SSE (상하이)", "SZSE (선전)", "HKEX (홍콩)"],
    [AssetCategory.OTHER_FOREIGN_STOCK]: ["TSE (도쿄)", "SSE (상하이)", "SZSE (선전)", "HKEX (홍콩)"],
    [AssetCategory.KOREAN_BOND]: ["대한민국 국채"],
    [AssetCategory.US_BOND]: ["미국 국채"],
    [AssetCategory.PHYSICAL_ASSET]: ["KRX 금시장", "COMEX", "LBMA", "NYMEX", "CME", "ICE"],
    [AssetCategory.CRYPTOCURRENCY]: ["주요 거래소 (종합)"],
    [AssetCategory.CASH]: ["현금"],
};

export const ALLOWED_CATEGORIES: AssetCategory[] = [
  AssetCategory.KOREAN_STOCK,
  AssetCategory.US_STOCK,
  AssetCategory.OTHER_FOREIGN_STOCK,
  AssetCategory.KOREAN_BOND,
  AssetCategory.US_BOND,
  AssetCategory.CRYPTOCURRENCY,
  AssetCategory.PHYSICAL_ASSET,
];

export const normalizeExchange = (exchange: string): string => {
  const e = exchange.trim();
  if (e.toUpperCase() === 'AMEX' || e.toUpperCase() === 'NYSE MKT') return 'NYSE American';
  if (e.toUpperCase() === 'NYSE AMERICAN') return 'NYSE American';
  return e;
};

import type { Indicators } from './api';
import type { BucketId } from './bucket';
import type { OwnerId } from './owner';
import type { CleanupTag } from './cleanup';
import type { TradePlan } from './tradePlan';
import type { TurtleHoldingsWatchEntry, TurtleHoldDecision } from './turtleHoldings';

export interface WatchlistItem {
  id: string;
  /** 매도 후 재진입 감시를 이어가는 실제 보유자. 이전 관심 종목은 원종으로 처리한다. */
  owner?: OwnerId;
  holdingPolicy?: import('./holdingPolicy').HoldingPolicy;
  ticker: string;
  exchange: string;
  name: string;
  categoryId: number;
  category?: AssetCategory; // deprecated: 마이그레이션 호환용
  notes?: string;
  pinned?: boolean;
  currentPrice?: number;
  priceOriginal?: number;
  currency?: Currency;
  previousClosePrice?: number;
  highestPrice?: number;
  changeRate?: number;
  yesterdayChange?: number;   // 어제대비 변동률 (%), hooks에서 사전 계산
  quoteTradeAt?: string; // 업비트 시세와 같은 체결의 UTC ISO 시각
  quoteDate?: string; // 서버가 제공한 시세 거래일
  indicators?: Indicators;
  /** 터틀 진입 후보 — true면 실행 큐 생성기가 55일 돌파 매수를 감시 (90/10 Phase 2). 미지정=false */
  isTurtleCandidate?: boolean;
  /** 매매 계획(매수 전 계획, mode 'new-buy'). 매수 기록 시 자산으로 이전. 미지정=계획 없음 */
  tradePlan?: TradePlan;
  /**
   * "보유종목 터틀" 재매수 감시 표식(P1, 계획서 §6 P1) — 터틀 청산선 이탈로 판 종목이 여기 등록된다.
   * `isTurtleCandidate`와 함께 설정(재사용, 새 필드 아님). 미지정=감시 대상 아님(또는 수동 등록만).
   * 저장·전이는 `utils/turtleHoldingsState.recordTurtleExit`.
   */
  turtleWatch?: TurtleHoldingsWatchEntry;
}

/** 매수 당시의 체결 정보. 현재 자산이 없어져도 독립적으로 보관한다. */
export interface BuyRecord {
  taxAccount?: import('./stockTax').TaxAccount;
  id: string;
  assetId: string;
  ticker: string;
  exchange: string;
  name: string;
  owner: OwnerId;
  buyDate: string;
  buyQuantity: number;
  quantityUnit?: string;
  buyPrice: number;
  currency: Currency;
  buyExchangeRate: number;
}

export interface SellTransaction {
  taxAccount?: import('./stockTax').TaxAccount;
  /** 계좌 없는 부분 매도도 거래 당시 해외 상장 여부를 판별한다. */
  exchange?: string;
  originalPurchasePrice?: number;
  originalPurchaseExchangeRate?: number;
  originalCurrency?: Currency;
  id: string;
  /** 거래 당시 보유자. 기록이 없는 이전 매도는 미분류. */
  owner?: OwnerId;
  sellDate: string;
  sellPrice: number;
  sellPriceOriginal?: number;
  sellQuantity: number;
  quantityUnit?: string;
  sellExchangeRate?: number;
  settlementCurrency?: Currency;
  sellPriceSettlement?: number;
}

export interface SellRecord extends SellTransaction {
  /** 전량 체결 당시의 거래소와 방침. 잔고 삭제 후에도 이전 주문의 종목·소유자를 확인한다. */
  closedHolding?: { exchange: string; policy?: import('./holdingPolicy').HoldingPolicy };
  assetId: string;
  ticker: string;
  name: string;
  categoryId: number;
  category?: AssetCategory; // deprecated: 마이그레이션 호환용
}

export interface Asset {
  taxAccount?: import('./stockTax').TaxAccount;
  holdingPolicy?: import('./holdingPolicy').HoldingPolicy;
  id: string;
  categoryId: number;
  category?: AssetCategory; // deprecated: 마이그레이션 호환용
  ticker: string;
  exchange: string;
  name: string;
  customName?: string;
  quantity: number;
  purchasePrice: number;
  purchaseDate: string;
  currency: Currency;
  purchaseExchangeRate?: number;
  currentPrice: number;
  priceOriginal: number;
  highestPrice: number;
  previousClosePrice?: number; // Renamed from yesterdayPrice
  sellAlertDropRate?: number;
  memo?: string;
  pinned?: boolean;
  /** 전략 버킷 (코어=자산배분 본체 / 투더문=개별 위성). 미지정=코어. categoryId와 직교. */
  bucket?: BucketId;
  /** 계정(소유자) 축 (원종=본인/유선=가족). 미지정=원종. 유선은 리밸런싱·터틀·대청소 상시 제외. bucket과 직교. */
  owner?: OwnerId;
  /** 공동 표기에서 확인한 시작 잔고. 거래 이력은 원래 자산 ID로 보존한다. */
  ownerAllocation?: import('./owner').OwnerAllocation;
  /** 대청소 분류 확정 태그 (Phase 3). **미지정=미검토**(≠'keep'). 기본값 강제 주입 금지 */
  cleanupTag?: CleanupTag;
  /** 가족('유선') 등 의사결정 밖 자산 — 대청소 후보에서 제외. **미지정=false로 해석**(false를 저장하지 않음) */
  excludedFromCleanup?: boolean;
  sellTransactions?: SellTransaction[];
  changeRate?: number;
  quoteTradeAt?: string; // 업비트 시세와 같은 체결의 UTC ISO 시각
  quoteDate?: string; // 서버가 제공한 시세 거래일
  indicators?: Indicators;
  /** 매매 계획(손절선·익절선·추세선·불타기선). **미지정=계획 없음** — 기본값 강제 주입 금지 */
  tradePlan?: TradePlan;
  /**
   * "보유종목 터틀" 보류 결정 이력(P1, 계획서 §6 P1) — 청산/재매수 신호가 왔는데도 사용자가 "이번엔 보류"를
   * 선택한 기록. **미지정=보류 이력 없음** — 기본값 강제 주입 금지. 최근 `TURTLE_HOLD_DECISIONS_CAP`개만 유지.
   * 연속 보류 횟수는 `utils/turtleHoldingsState.consecutiveHoldCount`로 파생(저장하지 않음).
   */
  turtleDecisions?: TurtleHoldDecision[];
}

export type NewAssetForm = Omit<Asset, 'id' | 'name' | 'currentPrice' | 'priceOriginal' | 'highestPrice' | 'purchaseExchangeRate' | 'previousClosePrice'> & { evidence?: import('./stockTax').FillEvidence };

export interface SymbolSearchResult {
  ticker: string;
  name: string;
  exchange: string;
}

export interface BulkUploadResult {
  successCount: number;
  failedCount: number;
  errors: { ticker: string; reason: string }[];
}

// [수정] AssetSnapshot에 외화 원본 가격 필드 추가
export interface AssetSnapshot {
  id: string;
  name: string;
  currentValue: number;      // 원화 환산 평가액
  purchaseValue: number;     // 원화 환산 매수액
  unitPrice?: number;        // 원화 환산 단가 (KRW)
  unitPriceOriginal?: number; // [추가] 외화 원본 단가 (USD, JPY 등)
  currency?: Currency;        // [추가] 통화 정보
  /**
   * 원통화 평균 매수단가 (**외화 자산만** 기록. KRW 자산은 purchaseValue로 충분하므로 미기록).
   * `purchaseValue`는 항상 원화 기준(매수 당시 환율)이라 달러 모드 차트가 그대로 쓸 수 없다.
   * 이 값이 있으면 `deriveSnapshotPurchaseValue`가 `purchaseUnitOriginal × currentValue / unitPriceOriginal`로
   * 그날의 환율을 약분해 달러 기준 원금을 복원한다(`utils/portfolioMetrics.ts`).
   * 필드가 없는 구 스냅샷은 저장값(원화 기준)으로 폴백 — 365일 캡으로 자연 소멸한다.
   */
  purchaseUnitOriginal?: number;
}

export interface PortfolioSnapshot {
  date: string;
  assets: AssetSnapshot[];
}

export interface DriveFileMetadata {
  name: string;
  mimeType: string;
  parents?: string[];
}

/**
 * 리밸런싱 대표 매수 종목 (Phase 4b) — 코어 카테고리가 목표 대비 부족할 때 "무엇을 살지".
 * categoryId별 1개 지정. currency/name은 지정 시 보유 종목에서 채우거나(있으면) 미지정(4b-3에서 가격 fetch로 확정).
 */
export interface RebalanceInstrument {
  ticker: string;
  exchange: string;
  categoryId: number;
  name?: string;
  currency?: Currency;
}

export interface AllocationTargets {
  /** 카테고리 목표 비중(%). 코어 버킷 내부 기준(코어 합계=100%로 운용). 키=categoryId 문자열 */
  weights: Record<string, number>;
  targetTotalAmount?: number;
  /** 전략 버킷 목표 비중(%). 키='CORE'|'SATELLITE'. 미설정=레거시(전부 코어) */
  bucketWeights?: Record<string, number>;
  /** 카테고리별 대표 매수 종목 (Phase 4b). 키=categoryId 문자열. 미지정 카테고리는 리밸런싱 매수 스킵 */
  categoryInstruments?: Record<string, RebalanceInstrument>;
}

export interface LegacyAssetShape {
  taxAccount?: import('./stockTax').TaxAccount;
  id?: string;
  categoryId?: number;
  category: AssetCategory | string; // still required for legacy data parsing
  ticker: string;
  exchange?: string;
  name: string;
  customName?: string;
  quantity: number;
  purchasePrice: number;
  purchaseDate: string;
  currency?: Currency;
  purchaseExchangeRate?: number;
  currentPrice: number;
  priceOriginal?: number;
  highestPrice?: number;
  yesterdayPrice?: number; // Keep for migration
  previousClosePrice?: number; // Keep for migration
  sellAlertDropRate?: number;
  memo?: string;
  bucket?: BucketId;
  owner?: OwnerId;
  cleanupTag?: CleanupTag;
  excludedFromCleanup?: boolean;
  region?: string;
}
