// utils/priceFreshness.ts
// 시세 신선도 게이트 — 순수 함수(부수효과 없음). `usePortfolioData`/`usePriceFreshnessRefresh`가
// localStorage 'asset-manager-last-price-refresh-at-v2'(ISO)와 조합해 사용한다(RULES.md §8).
//
// 판정 우선순위: never(기록 없음) → market-open-stale(보유 시장 개장 중 30분 경과) →
// closed-since-refresh(보유 시장 마감 확정 시각이 마지막 갱신 이후 지남) → fresh.
import { isMarketHoliday, isMarketOpen, lastSessionDate, closeConfirmTime, toKstParts, type MarketId } from './marketHours';

/** 마지막 시세 갱신 완료 시각(ISO) localStorage 키 — 자동/수동 갱신 경로 공용(RULES.md §8). */
export const LAST_PRICE_REFRESH_AT_KEY = 'asset-manager-last-price-refresh-at-v2';

export interface PriceFreshnessHoldings {
  hasKR: boolean;
  hasUS: boolean;
  hasCrypto: boolean;
}

export interface ShouldRefreshPricesInput {
  /** 마지막 시세 갱신 완료 시각(ISO). 아직 한 번도 갱신 안 했으면 null */
  lastRefreshAt: string | null;
  /** 판정 기준 시각(ISO) — 호출부가 주입(`new Date()` 직접 생성 금지, 테스트 가능성) */
  now: string;
  holdings: PriceFreshnessHoldings;
}

export type PriceFreshnessReason = 'never' | 'market-open-stale' | 'closed-since-refresh' | 'fresh';

export interface ShouldRefreshPricesResult {
  refresh: boolean;
  reason: PriceFreshnessReason;
}

const THIRTY_MIN_MS = 30 * 60_000;

function heldMarkets(holdings: PriceFreshnessHoldings): MarketId[] {
  const list: MarketId[] = [];
  if (holdings.hasKR) list.push('KR');
  if (holdings.hasUS) list.push('US');
  if (holdings.hasCrypto) list.push('CRYPTO');
  return list;
}

export function shouldRefreshPrices(input: ShouldRefreshPricesInput): ShouldRefreshPricesResult {
  const { lastRefreshAt, now, holdings } = input;
  if (!lastRefreshAt) return { refresh: true, reason: 'never' };

  const lastMs = new Date(lastRefreshAt).getTime();
  const nowMs = new Date(now).getTime();
  if (!Number.isFinite(lastMs) || !Number.isFinite(nowMs)) return { refresh: true, reason: 'never' };

  const markets = heldMarkets(holdings);
  if (markets.length === 0) return { refresh: false, reason: 'fresh' };

  // 1) 보유 시장 중 하나라도 지금 개장 중이고, 마지막 갱신이 30분 넘게 지났다.
  const anyOpenStale = markets.some(m => isMarketOpen(m, now) && (nowMs - lastMs) > THIRTY_MIN_MS);
  if (anyOpenStale) return { refresh: true, reason: 'market-open-stale' };

  // 2) 보유 시장의 최근 세션 마감 확정 시각이 (마지막 갱신, 지금] 구간에 있다
  //    → 마감 후 확정 종가를 아직 반영하지 못했다.
  const closedSinceRefresh = markets.some(m => {
    const sessionDate = lastSessionDate(m, now);
    const confirmMs = new Date(closeConfirmTime(m, sessionDate)).getTime();
    return confirmMs > lastMs && confirmMs <= nowMs;
  });
  if (closedSinceRefresh) return { refresh: true, reason: 'closed-since-refresh' };

  return { refresh: false, reason: 'fresh' };
}

/** 마지막 갱신 당시의 시장 상태. 한국 시각으로 날짜와 시간을 표시한다. */
export function describeFreshness(lastRefreshAt: string | null, now: string): string {
  void now;
  if (!lastRefreshAt) return '기준 시각 없음';
  const ms = new Date(lastRefreshAt).getTime();
  if (!Number.isFinite(ms)) return '기준 시각 없음';

  const p = toKstParts(lastRefreshAt);
  const mm = String(p.m).padStart(2, '0');
  const dd = String(p.d).padStart(2, '0');
  const hh = String(p.hh).padStart(2, '0');
  const min = String(p.mm).padStart(2, '0');

  const stamp = `${mm}-${dd} ${hh}:${min}`;
  if (isMarketOpen('KR', lastRefreshAt)) return `${stamp} (장중)`;
  // 한국 공휴일 새벽에도 전날 미국 정규장은 진행 중일 수 있다.
  if (isMarketOpen('US', lastRefreshAt)) return `${stamp} (미국 장중)`;

  const kr = isMarketHoliday('KR', lastRefreshAt);
  const us = isMarketHoliday('US', lastRefreshAt);
  if (kr || us) {
    const market = kr && us ? '한·미' : kr ? '국내' : '미국';
    return `${stamp} (${market} 휴장)`;
  }
  return `${mm}-${dd} 마감 후`;
}
