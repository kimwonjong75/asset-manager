import { fetchUpbitPrice, toUpbitPair } from './upbitService';
import { isCryptoExchange } from './historicalPriceService';
import { AssetCategory, Currency, normalizeExchange } from '../types';
import { isBaseType } from '../types/category';
import { AssetDataResult, PriceAPIResponse, PriceItem } from '../types/api';
import { MAX_REASONABLE_EXCHANGE_RATES } from '../utils/portfolioMetrics';
import { CLOUD_RUN_BASE_URL } from '../constants/api';
import { createLogger } from '../utils/logger';
import { resolveMarketCurrency, toQuoteTicker } from '../utils/marketCurrency';
import { recordLoadRequest, loadTimingNow } from '../utils/loadTiming';

const log = createLogger('priceService');
const STOCK_API_URL = CLOUD_RUN_BASE_URL;
const CHUNK_SIZE = 20;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function toNumber(v: unknown, fallback = 0): number {
  const n = Number(v);
  return isFinite(n) ? n : fallback;
}

// 배치 조회 함수
// 동시 요청 수 — 서버는 병렬도와 무관하게 초당 6~8종목 처리라 2면 충분(요청 수 감소가 핵심).
export const PRICE_CHUNK_CONCURRENCY = 2;
const CHUNK_RETRY_DELAY_MS = 1000;

export async function fetchBatchAssetPrices(
  assets: { ticker: string; exchange: string; id: string; category?: AssetCategory; categoryId?: number; currency?: Currency }[],
  opts?: { retryDelayMs?: number },
): Promise<Map<string, AssetDataResult>> {
  const resultMap = new Map<string, AssetDataResult>();
  if (assets.length === 0) return resultMap;

  // 로깅: 요청 대상 확인
  log.debug(`Fetching prices for ${assets.length} assets...`);

  // 요청과 응답에 같은 조회 코드를 사용한다. 저장 코드가 570A와 570A.T인 도쿄 자산도 한 번만 요청한다.
  const assetsByTicker = new Map<string, typeof assets>();
  for (const a of assets) {
    const reqTicker = toQuoteTicker(a.ticker, a.exchange);
    const group = assetsByTicker.get(reqTicker);
    if (group) group.push(a);
    else assetsByTicker.set(reqTicker, [a]);
  }
  const allRequests = Array.from(assetsByTicker, ([ticker, group]) => ({
    ticker, exchange: normalizeExchange(group[0].exchange),
  }));
  const chunks: { ticker: string; exchange: string }[][] = [];
  for (let i = 0; i < allRequests.length; i += CHUNK_SIZE) chunks.push(allRequests.slice(i, i + CHUNK_SIZE));

  const retryDelayMs = opts?.retryDelayMs ?? CHUNK_RETRY_DELAY_MS;

  // 청크 1회 시도 — 실패 시 throw
  const attemptChunk = async (uniqueRequests: { ticker: string; exchange: string }[]): Promise<void> => {
    const t0 = loadTimingNow();
    let ok = false;
    try {
      const response = await fetch(STOCK_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tickers: uniqueRequests }),
      });

      if (!response.ok) throw new Error(`API Error: ${response.status}`);

      // 백엔드가 NaN을 반환할 수 있으므로 텍스트로 받아 치환 후 파싱
      const rawText = await response.text();
      const data = JSON.parse(rawText.replace(/\bNaN\b/g, 'null'));

      // 응답 데이터를 평탄화 (Flat List)
      const items: any[] = []; 
      
      if (Array.isArray(data)) {
        items.push(...data);
      } else if (data && typeof data === 'object') {
        if ('results' in data && Array.isArray((data as any).results)) {
           items.push(...(data as any).results);
        } else {
           // Object key-value 구조 처리 {"005930": {...}}
           Object.keys(data).forEach(key => {
             const val = data[key];
             if (val && typeof val === 'object') {
               items.push({ ...val, ticker: key }); // 키를 티커로 주입
             }
           });
        }
      }

      // 수신된 데이터를 자산 ID와 매핑
      items.forEach((item: any) => {
        const itemTicker = String(item.ticker || item.symbol || '').toUpperCase();
        const normalizedItemTicker = itemTicker.endsWith('-USD') ? itemTicker.replace(/-USD$/i, '') : itemTicker;

        // 동일 티커를 가진 모든 자산을 찾아 업데이트
        const matchedAssets = assetsByTicker.get(normalizedItemTicker) ?? [];

        matchedAssets.forEach(matched => {
            const priceOrig = toNumber(item.priceOriginal ?? item.price ?? item.close, 0);
            
            // 전일 종가 파싱 (API 응답 우선 -> 계산된 값 -> 0)
            const prev = toNumber(item.prev_close ?? item.previousClose ?? item.yesterdayPrice, 0);
            
            // 등락률 파싱 (undefined = 데이터 없음, 0 = 실제 변동 없음)
            let changeRate: number | undefined;
            if (typeof item.change_rate === 'number') {
                changeRate = item.change_rate;
            } else if (typeof item.changeRate === 'number') {
                changeRate = item.changeRate;
            } else if (prev > 0) {
                changeRate = (priceOrig - prev) / prev;
            }

            // 백엔드가 prev_close=NaN일 때 change_rate=0을 기본값으로 반환하는 패턴 대응
            // prev_close가 유효하지 않은데 change_rate=0이면 신뢰할 수 없는 기본값
            if (changeRate === 0 && prev <= 0 && priceOrig > 0) {
                changeRate = undefined;
            }

            // 통화 처리
            const currencyFromServer = String(item.currency ?? '');
            const keepOriginalCurrency = matched.category === AssetCategory.CRYPTOCURRENCY || (matched.categoryId != null && isBaseType(matched.categoryId, 'CRYPTOCURRENCY'));
            const currencyStr = keepOriginalCurrency ? String(matched.currency ?? currencyFromServer) : currencyFromServer;
            const apiCurrency = [Currency.KRW, Currency.USD, Currency.JPY, Currency.CNY].includes(currencyStr as Currency)
              ? (currencyStr as Currency)
              : undefined;
            const currency = resolveMarketCurrency(matched.exchange, apiCurrency, matched.currency, matched.ticker);

            const priceKRW = typeof item.priceKRW === 'number'
              ? item.priceKRW
              : priceOrig;

            // [수정됨] 최고가 매핑 로직 개선
            // 백엔드에서 high52w, high_52_week_price 등을 보내준다면 우선 사용
            // 없다면 당일 고가(high), 그것도 없다면 현재가 사용
            const highestPrice = toNumber(
                item.high52w ?? item.highest_52_week_price ?? item.high ?? priceOrig, 
                priceOrig
            );

            const result: AssetDataResult = {
              name: String(item.name ?? matched.ticker),
              priceOriginal: priceOrig,
              priceKRW,
              currency,
              previousClosePrice: prev, // API가 준 전일종가 사용
              highestPrice: highestPrice, // [수정됨] API 값 사용
              isMocked: !(priceOrig > 0),
              changeRate: changeRate,
              quoteDate: typeof item.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.date) ? item.date : undefined,
              indicators: item.indicators, // 퀀트 지표 전달
            };
            
            resultMap.set(matched.id, result);
        });
      });
      ok = true;
    } finally {
      recordLoadRequest('price', { tickers: uniqueRequests.length, ms: loadTimingNow() - t0, ok });
    }
  };

  const runChunk = async (uniqueRequests: { ticker: string; exchange: string }[]): Promise<void> => {
    try {
      await attemptChunk(uniqueRequests);
    } catch (e) {
      log.warn('Batch chunk failed, retrying once:', e);
      await sleep(retryDelayMs);
      try {
        await attemptChunk(uniqueRequests);
      } catch (e2) {
        log.error('Batch fetch failed:', e2);
      }
    }
  };

  // 제한된 동시성으로 청크 실행
  let cursor = 0;
  const workers = Array.from({ length: Math.min(PRICE_CHUNK_CONCURRENCY, chunks.length) }, async () => {
    while (cursor < chunks.length) {
      const idx = cursor++;
      await runChunk(chunks[idx]);
    }
  });
  await Promise.all(workers);

  // 데이터가 없는 자산들 처리 (Mock)
  assets.forEach(s => {
    if (!resultMap.has(s.id)) {
        log.warn(`No data for: ${s.ticker}`);
        resultMap.set(s.id, {
            name: s.ticker,
            priceOriginal: 0,
            priceKRW: 0,
            currency: resolveMarketCurrency(s.exchange, undefined, s.currency, s.ticker),
            previousClosePrice: 0,
            highestPrice: 0,
            isMocked: true,
        });
    }
  });

  return resultMap;
}

// 단일 조회 함수 (배치 함수 재사용)
export async function fetchAssetData(asset: { ticker: string; exchange: string; category?: AssetCategory; categoryId?: number; currency?: Currency }): Promise<AssetDataResult> {
    if (isCryptoExchange(asset.exchange) && toUpbitPair(asset.ticker).startsWith('KRW-')) {
      const quote = await fetchUpbitPrice(asset.ticker);
      if (quote && quote.market.startsWith('KRW-')) {
        return {
          name: asset.ticker, priceOriginal: quote.trade_price, priceKRW: quote.trade_price, currency: Currency.KRW,
          previousClosePrice: quote.prev_closing_price, highestPrice: quote.highest_52_week_price,
          quoteTradeAt: quote.quoteTradeAt, changeRate: quote.signed_change_rate, isMocked: false,
        };
      }
    }
    const map = await fetchBatchAssetPrices([{ ...asset, id: 'temp-id' }]);
    return map.get('temp-id') as AssetDataResult;
}

export async function fetchExchangeRate(): Promise<number> {
    return fetchCurrentExchangeRate(Currency.USD, Currency.KRW);
}

export async function fetchExchangeRateJPY(): Promise<number> {
    return fetchCurrentExchangeRate(Currency.JPY, Currency.KRW);
}

// 기본 환율 (폴백용)
const DEFAULT_EXCHANGE_RATES: Record<string, number> = {
    'USD-KRW': 1400,
    'JPY-KRW': 9.5,
    'EUR-KRW': 1500,
    'CNY-KRW': 195,
};

// 환율 캐시 (5분 TTL)
const exchangeRateCache = new Map<string, { rate: number; timestamp: number }>();
const EXCHANGE_RATE_CACHE_TTL = 5 * 60 * 1000; // 5분

function getCachedExchangeRate(key: string): number | null {
    const cached = exchangeRateCache.get(key);
    if (cached && Date.now() - cached.timestamp < EXCHANGE_RATE_CACHE_TTL) {
        log.debug(`Cache hit: ${key}`);
        return cached.rate;
    }
    exchangeRateCache.delete(key);
    return null;
}

function setCachedExchangeRate(key: string, rate: number): void {
    exchangeRateCache.set(key, { rate, timestamp: Date.now() });
}

/**
 * 현재 환율 조회 (Cloud Run API 사용, 5분 캐싱)
 */
export async function fetchCurrentExchangeRate(from: Currency, to: Currency): Promise<number> {
    const cacheKey = `current-${from}-${to}`;
    const cached = getCachedExchangeRate(cacheKey);
    if (cached !== null) return cached;

    const fxT0 = loadTimingNow();
    let fxOk = false;
    try {
        const response = await fetch(`${STOCK_API_URL}/exchange-rate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ from, to }),
        });

        if (!response.ok) throw new Error(`API Error: ${response.status}`);

        const data = await response.json();
        const rate = data.rate || DEFAULT_EXCHANGE_RATES[`${from}-${to}`] || 1;
        setCachedExchangeRate(cacheKey, rate);
        log.debug(`Fetched: ${from}→${to} = ${rate}`);
        fxOk = true;
        recordLoadRequest('fx', { tickers: 1, ms: loadTimingNow() - fxT0, ok: true });
        return rate;
    } catch (e) {
        if (!fxOk) recordLoadRequest('fx', { tickers: 1, ms: loadTimingNow() - fxT0, ok: false });
        log.error('fetchCurrentExchangeRate failed:', e);
        return DEFAULT_EXCHANGE_RATES[`${from}-${to}`] || 1;
    }
}

/**
 * 과거 날짜 환율 조회 (Cloud Run API 사용, 5분 캐싱)
 * @param date YYYY-MM-DD 형식
 */
export async function fetchHistoricalExchangeRate(date: string, from: Currency, to: Currency): Promise<number> {
    if (from === to) return 1;
    const cacheKey = `observed-hist-${date}-${from}-${to}`;
    const cached = getCachedExchangeRate(cacheKey);
    if (cached !== null) return cached;

    try {
        const response = await fetch(`${STOCK_API_URL}/exchange-rate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ from, to, date }),
        });

        if (!response.ok) throw new Error(`API Error: ${response.status}`);

        const data = await response.json();
        const rate: unknown = data.rate;
        const limit = to === Currency.KRW ? MAX_REASONABLE_EXCHANGE_RATES[from] : undefined;
        if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0 || (to === Currency.KRW && rate === 1) || (limit && rate > limit)) throw new Error('환율 미확인');
        setCachedExchangeRate(cacheKey, rate);
        log.debug(`Fetched historical: ${date} ${from}→${to} = ${rate}`);
        return rate;
    } catch (e) {
        log.warn('거래일 환율 조회 실패');
        throw new Error('거래일 환율을 확인하지 못해 저장을 보류했습니다.', { cause: e });
    }
}
