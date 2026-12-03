import type { Currency } from '../types';
import type { ReferenceChange, ReferenceClose, ReferenceCloseSeries } from '../types/referenceChange';
import type { MarketTz } from '../types/todayTurtle';
import type { SortDirection } from '../types/ui';
import { isCryptoExchange } from './marketCurrency';
import { instrumentMarket } from './ownerHoldings';
import { addIsoDays, isSessionBarConfirmed, marketLocalDate, todayInTz } from './todayTurtle';

const REFERENCE_HISTORY_DAYS = 30;
const REFERENCE_CACHE_TTL_MS = 30 * 60_000;

export function referenceWindowStart(date: string): string {
  const start = addIsoDays(date, -REFERENCE_HISTORY_DAYS);
  return start < '0001-01-01' ? '0001-01-01' : start;
}

export function referenceCloseKey(apiTicker: string, exchange: string, currency: Currency): string {
  return JSON.stringify([apiTicker, isCryptoExchange(exchange), instrumentMarket(exchange), currency]);
}

export function referenceEndpoint(key: string): { ticker: string; crypto: boolean } {
  const [ticker, crypto] = JSON.parse(key) as [string, boolean, string, Currency];
  return { ticker, crypto };
}

/** The history API accepts a ticker only. Exclude ambiguous matches within each endpoint. */
export function unambiguousReferenceKeys(keys: Iterable<string>): Set<string> {
  const byEndpoint = new Map<string, string | null>();
  for (const key of keys) {
    const { ticker, crypto } = referenceEndpoint(key);
    const endpoint = JSON.stringify([ticker, crypto]);
    const existing = byEndpoint.get(endpoint);
    byEndpoint.set(endpoint, existing === undefined || existing === key ? key : null);
  }
  return new Set([...byEndpoint.values()].filter(key => key !== null));
}

export function referenceDateFromDays(input: string, now: Date): string | null {
  const text = input.trim();
  const days = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(days) || days < 1) return null;
  const today = todayInTz('Asia/Seoul', now);
  const midnight = Date.parse(`${today}T00:00:00Z`);
  const date = new Date(midnight - days * 86_400_000);
  if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() < 1) return null;
  return date.toISOString().slice(0, 10);
}

function latestCompletedReferenceDay(market: MarketTz, now: Date): string {
  const today = market === 'UNKNOWN' ? todayInTz('Asia/Seoul', now) : marketLocalDate(market, now);
  return isSessionBarConfirmed(market, today, now) ? today : addIsoDays(today, -1);
}

export function findReferenceClose(
  closes: Readonly<Record<string, number>> | undefined, date: string, market: MarketTz, now: Date,
): ReferenceClose | undefined {
  if (!closes) return undefined;
  const latestComplete = latestCompletedReferenceDay(market, now);
  const latest = date < latestComplete ? date : latestComplete;
  const earliest = referenceWindowStart(date);
  let close: ReferenceClose | undefined;
  for (const [day, price] of Object.entries(closes)) {
    if (day >= earliest && day <= latest && Number.isFinite(price) && price > 0 && (!close || day > close.date)) {
      close = { date: day, price };
    }
  }
  return close;
}

export function findReusableReferenceClose(
  series: ReferenceCloseSeries | undefined, date: string, market: MarketTz, requestedAt: Date,
): ReferenceClose | undefined {
  if (!series || requestedAt.getTime() - series.startedAt.getTime() >= REFERENCE_CACHE_TTL_MS) return undefined;
  const completedNow = latestCompletedReferenceDay(market, requestedAt);
  const cutoff = date < completedNow ? date : completedNow;
  const completedWhenFetched = latestCompletedReferenceDay(market, series.startedAt);
  if (cutoff > completedWhenFetched) return undefined;

  const price = series.closes[cutoff];
  if (Number.isFinite(price) && price > 0) return { date: cutoff, price };

  // A later completed bar covers an interior gap. A direct lookup also covers its requested date.
  const coversGap = series.requestedDate === date || Object.entries(series.closes).some(([day, value]) =>
    day > cutoff && day <= completedWhenFetched && Number.isFinite(value) && value > 0,
  );
  return coversGap ? findReferenceClose(series.closes, date, market, requestedAt) : undefined;
}
export function calculateReferenceChange(
  close: ReferenceClose | undefined, currentPrice: number, quoteDate?: string,
): ReferenceChange | undefined {
  if (!close || !Number.isFinite(currentPrice) || currentPrice <= 0 || (quoteDate && quoteDate < close.date)) {
    return undefined;
  }
  const percent = (currentPrice - close.price) / close.price * 100;
  return Number.isFinite(percent) ? { date: close.date, percent } : undefined;
}

export function compareReferenceChanges(
  first: ReferenceChange | undefined, second: ReferenceChange | undefined, direction: SortDirection,
): number {
  if (!first) return second ? 1 : 0;
  if (!second) return -1;
  return direction === 'descending' ? second.percent - first.percent : first.percent - second.percent;
}
