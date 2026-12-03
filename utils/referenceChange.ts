import type { ReferenceChange, ReferenceClose } from '../types/referenceChange';
import type { MarketTz } from '../types/todayTurtle';
import type { SortDirection } from '../types/ui';
import { addIsoDays, isSessionBarConfirmed, marketLocalDate, todayInTz } from './todayTurtle';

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

export function findReferenceClose(
  closes: Record<string, number> | undefined, date: string, market: MarketTz, now: Date,
): ReferenceClose | undefined {
  if (!closes) return undefined;
  const today = market === 'UNKNOWN' ? todayInTz('Asia/Seoul', now) : marketLocalDate(market, now);
  const latestComplete = isSessionBarConfirmed(market, today, now) ? today : addIsoDays(today, -1);
  const latest = date < latestComplete ? date : latestComplete;
  let close: ReferenceClose | undefined;
  for (const [day, price] of Object.entries(closes)) {
    if (day <= latest && Number.isFinite(price) && price > 0 && (!close || day > close.date)) {
      close = { date: day, price };
    }
  }
  return close;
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
