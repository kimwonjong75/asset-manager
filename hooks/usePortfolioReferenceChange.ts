import { useEffect, useMemo, useState } from 'react';
import type { Asset } from '../types';
import { isBaseType } from '../types/category';
import type { PortfolioReferenceHistory, PortfolioReferenceRequest, ReferenceChange } from '../types/referenceChange';
import {
  convertTickerForAPI, fetchCryptoHistoricalPrices, fetchStockHistoricalPrices, isCryptoExchange,
  type HistoricalPriceResult,
} from '../services/historicalPriceService';
import { createLogger } from '../utils/logger';
import { resolveMarketCurrency } from '../utils/marketCurrency';
import { calculateReferenceChange, findReferenceClose } from '../utils/referenceChange';
import { addIsoDays, marketLocalDate, resolveMarketTz, todayInTz } from '../utils/todayTurtle';

const log = createLogger('usePortfolioReferenceChange');
const LOOKBACK_DAYS = 30;
const EMPTY_HISTORY: Record<string, HistoricalPriceResult> = {};

export function usePortfolioReferenceChange(assets: Asset[], request: PortfolioReferenceRequest | null) {
  const date = request?.date ?? '';
  const today = todayInTz('Asia/Seoul', new Date());
  const activeDate = /^\d{4}-\d{2}-\d{2}$/.test(date) && addIsoDays(date, 0) === date && date <= today ? date : '';
  const targets = useMemo(() => assets
    .filter(asset => !isBaseType(asset.categoryId, 'CASH') && asset.ticker?.trim())
    .map(asset => ({
      asset,
      crypto: isCryptoExchange(asset.exchange),
      ticker: convertTickerForAPI(asset.ticker, asset.exchange),
    })), [assets]);
  const tickerKey = (crypto: boolean) => [...new Set(targets.filter(t => t.crypto === crypto).map(t => t.ticker))].sort().join('\n');
  const stockKey = tickerKey(false);
  const cryptoKey = tickerKey(true);
  const [loaded, setLoaded] = useState<PortfolioReferenceHistory>();
  const result = activeDate && loaded?.request === request && loaded.stockKey === stockKey && loaded.cryptoKey === cryptoKey
    ? loaded : undefined;

  useEffect(() => {
    if (!request || !activeDate || (!stockKey && !cryptoKey)) return;
    let cancelled = false;
    const lookback = addIsoDays(activeDate, -LOOKBACK_DAYS);
    const start = lookback < '0001-01-01' ? '0001-01-01' : lookback;
    const end = addIsoDays(activeDate, 1);
    const asOf = new Date();
    const fallback = (error: unknown) => {
      log.error('기준일 종가 조회 실패', error);
      return EMPTY_HISTORY;
    };
    void Promise.all([
      stockKey ? fetchStockHistoricalPrices(stockKey.split('\n'), start, end).catch(fallback) : EMPTY_HISTORY,
      cryptoKey ? fetchCryptoHistoricalPrices(cryptoKey.split('\n'), start, end).catch(fallback) : EMPTY_HISTORY,
    ]).then(([stock, crypto]) => {
      if (!cancelled) setLoaded({ request, stockKey, cryptoKey, stock, crypto, asOf });
    });
    return () => { cancelled = true; };
  }, [request, activeDate, stockKey, cryptoKey]);

  const changes = useMemo(() => {
    const byId = new Map<string, ReferenceChange>();
    if (!result) return byId;
    for (const { asset, crypto, ticker } of targets) {
      if (resolveMarketCurrency(asset.exchange, undefined, asset.currency, asset.ticker) !== asset.currency) continue;
      const market = resolveMarketTz(asset.exchange, crypto);
      const history = crypto ? result.crypto : result.stock;
      const close = findReferenceClose(history[ticker]?.data, activeDate, market, result.asOf);
      const tradeTime = Date.parse(asset.quoteTradeAt ?? '');
      const quoteDate = crypto && Number.isFinite(tradeTime)
        ? marketLocalDate('CRYPTO', new Date(tradeTime))
        : asset.quoteDate;
      const change = calculateReferenceChange(close, asset.priceOriginal, quoteDate);
      if (change) byId.set(asset.id, change);
    }
    return byId;
  }, [activeDate, result, targets]);

  return { activeDate, changes, loading: Boolean(activeDate && (stockKey || cryptoKey) && !result) };
}
