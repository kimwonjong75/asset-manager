import { useEffect, useMemo, useState } from 'react';
import type { Asset } from '../types';
import { isBaseType } from '../types/category';
import type {
  PortfolioReferenceHistory, PortfolioReferenceRequest, ReferenceChange,
  ReferenceClose, ReferenceCloseBatch, ReferenceCloseSeries,
} from '../types/referenceChange';
import {
  convertTickerForAPI, fetchCryptoHistoricalPrices, fetchStockHistoricalPrices, isCryptoExchange,
  type HistoricalPriceResult,
} from '../services/historicalPriceService';
import { createLogger } from '../utils/logger';
import { getRequiredHistoryDaysForOHLCV } from '../utils/maCalculations';
import { resolveMarketCurrency } from '../utils/marketCurrency';
import {
  calculateReferenceChange, findReusableReferenceClose, referenceCloseKey, referenceEndpoint,
  referenceWindowStart, unambiguousReferenceKeys,
} from '../utils/referenceChange';
import { addIsoDays, marketLocalDate, resolveMarketTz, todayInTz } from '../utils/todayTurtle';

const log = createLogger('usePortfolioReferenceChange');
const EMPTY_HISTORY: Record<string, HistoricalPriceResult> = {};
const MAX_FALLBACK_BATCHES = 4;

export function usePortfolioReferenceChange(
  assets: Asset[], request: PortfolioReferenceRequest | null,
  indicatorSeries: ReferenceCloseBatch, isEnrichedLoading: boolean,
) {
  const date = request?.date ?? '';
  const today = request ? todayInTz('Asia/Seoul', request.requestedAt) : '';
  const activeDate = /^\d{4}-\d{2}-\d{2}$/.test(date) && addIsoDays(date, 0) === date && date <= today ? date : '';
  const waitingForIndicators = Boolean(activeDate && isEnrichedLoading
    && activeDate >= addIsoDays(today, -getRequiredHistoryDaysForOHLCV() - 1));
  const targets = useMemo(() => {
    const eligible = assets
      .filter(asset => !isBaseType(asset.categoryId, 'CASH') && asset.ticker?.trim())
      .map(asset => ({
        asset,
        crypto: isCryptoExchange(asset.exchange),
        key: referenceCloseKey(convertTickerForAPI(asset.ticker, asset.exchange), asset.exchange, asset.currency),
      }));
    const keys = unambiguousReferenceKeys(eligible.map(target => target.key));
    return eligible.filter(({ asset, key }) => keys.has(key) && Number.isFinite(asset.priceOriginal)
      && asset.priceOriginal > 0 && resolveMarketCurrency(asset.exchange, undefined, asset.currency, asset.ticker) === asset.currency);
  }, [assets]);
  const [history, setHistory] = useState<PortfolioReferenceHistory>({
    request: null, attemptedKeys: new Set(), batches: [],
  });

  const { changes, pendingIds, pendingKey } = useMemo(() => {
    const byId = new Map<string, ReferenceChange>();
    const pendingIds = new Set<string>();
    const missingKeys = new Set<string>();
    if (activeDate && request) {
      const closeByKey = new Map<string, ReferenceClose | undefined>();
      const sources = [indicatorSeries, ...history.batches];
      for (const { asset, crypto, key } of targets) {
        if (!closeByKey.has(key)) {
          const market = resolveMarketTz(asset.exchange, crypto);
          const series = sources.flatMap(source => source.get(key) ?? [])
            .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
          let best: ReferenceClose | undefined;
          for (const candidate of series) {
            const close = findReusableReferenceClose(candidate, activeDate, market, request.requestedAt);
            if (close && (!best || close.date > best.date)) best = close;
          }
          closeByKey.set(key, best);
        }
        const close = closeByKey.get(key);
        if (!close) {
          if (history.request !== request || !history.attemptedKeys.has(key)) {
            pendingIds.add(asset.id);
            missingKeys.add(key);
          }
          continue;
        }
        const tradeTime = Date.parse(asset.quoteTradeAt ?? '');
        const quoteDate = crypto && Number.isFinite(tradeTime)
          ? marketLocalDate('CRYPTO', new Date(tradeTime))
          : asset.quoteDate;
        const change = calculateReferenceChange(close, asset.priceOriginal, quoteDate);
        if (change) byId.set(asset.id, change);
      }
    }
    return { changes: byId, pendingIds, pendingKey: JSON.stringify([...missingKeys].sort()) };
  }, [activeDate, request, indicatorSeries, targets, history]);

  useEffect(() => {
    if (!request || !activeDate || waitingForIndicators || pendingKey === '[]') return;
    const keys = JSON.parse(pendingKey) as string[];
    const targets = keys.map(key => ({ key, ...referenceEndpoint(key) }));
    const stockTickers = targets.filter(target => !target.crypto).map(target => target.ticker);
    const cryptoTickers = targets.filter(target => target.crypto).map(target => target.ticker);
    const start = referenceWindowStart(activeDate);
    const end = addIsoDays(activeDate, 1);
    const startedAt = new Date();
    let cancelled = false;
    const fallback = (error: unknown) => {
      log.error('기준일 종가 조회 실패', error);
      return EMPTY_HISTORY;
    };
    void Promise.all([
      stockTickers.length ? fetchStockHistoricalPrices(stockTickers, start, end).catch(fallback) : EMPTY_HISTORY,
      cryptoTickers.length ? fetchCryptoHistoricalPrices(cryptoTickers, start, end).catch(fallback) : EMPTY_HISTORY,
    ]).then(([stocks, coins]) => {
      if (cancelled) return;
      const batch = new Map<string, ReferenceCloseSeries>();
      for (const { key, crypto, ticker } of targets) {
        const entry = (crypto ? coins : stocks)[ticker];
        if (entry?.data && !entry.error && Object.values(entry.data).some(price => Number.isFinite(price) && price > 0)) {
          batch.set(key, { closes: entry.data, startedAt, requestedDate: activeDate });
        }
      }
      setHistory(previous => ({
        request,
        attemptedKeys: new Set([...(previous.request === request ? previous.attemptedKeys : []), ...keys]),
        batches: batch.size === 0 ? previous.batches : [batch, ...previous.batches].slice(0, MAX_FALLBACK_BATCHES),
      }));
    });
    return () => { cancelled = true; };
  }, [activeDate, request, waitingForIndicators, pendingKey]);

  return { activeDate, changes, pendingIds, loading: pendingIds.size > 0 };
}
