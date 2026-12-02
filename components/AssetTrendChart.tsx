import React, { useMemo, useState, useCallback, useRef, useEffect } from 'react';
import { PortfolioSnapshot, Currency } from '../types';
import { isBaseType, getCategoryName, DEFAULT_CATEGORIES } from '../types/category';
import { createChart, IChartApi, ISeriesApi, LineSeries, CandlestickSeries, HistogramSeries, LineStyle, ColorType, CrosshairMode, TickMarkType } from 'lightweight-charts';
import { CircleAlert, Maximize2 } from 'lucide-react';
import { useHistoricalPriceData } from '../hooks/useHistoricalPriceData';
import { calculateSMA } from '../utils/maCalculations';
import { usePortfolio } from '../contexts/PortfolioContext';
import { getGlobalPeriodDays } from '../hooks/useGlobalPeriodDays';
import { CANDLE_UP_COLOR, CANDLE_DOWN_COLOR } from '../utils/chartFormat';

// 캔들 색상 — 한국식 (양봉=상승=빨강, 음봉=하락=파랑). 값은 utils/chartFormat 단일 소스(도형 전용).
const VOLUME_UP_COLOR = 'rgba(242, 54, 69, 0.45)';
const VOLUME_DOWN_COLOR = 'rgba(41, 98, 255, 0.45)';
const VOLUME_NEUTRAL_COLOR = 'rgba(74, 85, 104, 0.45)';

// 차트 표시 토글 영속 키 (모달/인라인 차트가 동일 설정을 마운트 시 공유)
const CHART_TYPE_KEY = 'asset-manager-chart-type';
const CHART_VOLUME_KEY = 'asset-manager-chart-show-volume';

type ChartType = 'line' | 'candle';

function loadChartType(): ChartType {
  try {
    return localStorage.getItem(CHART_TYPE_KEY) === 'candle' ? 'candle' : 'line';
  } catch { return 'line'; }
}
function saveChartType(t: ChartType): void {
  try { localStorage.setItem(CHART_TYPE_KEY, t); } catch { /* ignore */ }
}
function loadShowVolume(): boolean {
  try { return localStorage.getItem(CHART_VOLUME_KEY) !== 'false'; } catch { return true; }
}
function saveShowVolume(v: boolean): void {
  try { localStorage.setItem(CHART_VOLUME_KEY, String(v)); } catch { /* ignore */ }
}

export interface AssetTrendChartProps {
  history: PortfolioSnapshot[];
  assetId: string;
  assetName: string;
  currentQuantity: number;
  currentPrice: number;
  currency?: Currency;
  exchangeRate?: number;
  ticker?: string;
  exchange?: string;
  categoryId?: number;
  purchasePrice?: number;
  /** true면 부모 높이를 가득 채움(풀스크린 모달용). false면 고정 높이(인라인) */
  fillParent?: boolean;
  /** 전체화면 확대 콜백 — 전달 시 차트 헤더에 ⤢ 아이콘 노출 (fillParent=true면 미노출) */
  onExpand?: () => void;
}

/** 거래량 포맷 */
function formatVolume(vol: number): string {
  if (vol >= 1_0000_0000) return `${(vol / 1_0000_0000).toFixed(1)}억`;
  if (vol >= 1_0000) return `${(vol / 1_0000).toFixed(1)}만`;
  if (vol >= 1000) return `${(vol / 1000).toFixed(1)}K`;
  return vol.toLocaleString();
}

/** YYYY-MM-DD → lightweight-charts time format */
function toChartTime(dateStr: string): string {
  return dateStr; // lightweight-charts accepts YYYY-MM-DD strings
}

/** 통화 기호 */
function getCurrencySymbol(curr: string, showInKRW: boolean): string {
  if (showInKRW) return '₩';
  switch (curr) {
    case 'USD': return '$';
    case 'JPY': return '¥';
    case 'KRW': return '₩';
    default: return curr;
  }
}

/** 가격 포맷 */
function formatPrice(value: number, curr: Currency, showInKRW: boolean): string {
  const symbol = getCurrencySymbol(curr, showInKRW);
  const displayCurrency = showInKRW ? Currency.KRW : curr;
  const formatted = displayCurrency === Currency.KRW
    ? value.toLocaleString('ko-KR')
    : value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${symbol} ${formatted}`;
}

interface TooltipData {
  price: number;
  volume?: number;
  maValues: { period: number; color: string; value: number }[];
  date: string;
}

interface CandlePoint {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

const AssetTrendChart: React.FC<AssetTrendChartProps> = ({
  history,
  assetId,
  assetName,
  currentQuantity,
  currentPrice,
  currency = Currency.KRW,
  exchangeRate = 1,
  ticker,
  exchange,
  categoryId,
  purchasePrice,
  fillParent = false,
  onExpand,
}) => {
  const [showInKRW, setShowInKRW] = useState<boolean>(false);
  const [showVolume, setShowVolume] = useState<boolean>(loadShowVolume);
  const [chartType, setChartType] = useState<ChartType>(loadChartType);
  const [tooltipData, setTooltipData] = useState<TooltipData | null>(null);
  const [tooltipPos, setTooltipPos] = useState<{ x: number; y: number } | null>(null);

  const chartContainerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const priceSeriesRef = useRef<ISeriesApi<'Line'> | ISeriesApi<'Candlestick'> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const maSeriesRefs = useRef<Map<number, ISeriesApi<'Line'>>>(new Map());
  const purchaseLineRef = useRef<ReturnType<ISeriesApi<'Line'>['createPriceLine']> | null>(null);
  const hasInitializedRangeRef = useRef<string | null>(null);

  const isCash = categoryId ? isBaseType(categoryId, 'CASH') : false;

  const { ui, actions, data } = usePortfolio();
  const quoteDate = data.assets.find(asset => asset.id === assetId)?.quoteDate
    ?? data.watchlist.find(item => item.id === assetId)?.quoteDate;
  const maConfigs = ui.chartMAConfigs;
  const enabledConfigs = maConfigs.filter(c => c.enabled);
  const enabledPeriods = enabledConfigs.map(c => c.period);
  const maxMAPeriod = enabledPeriods.length > 0 ? Math.max(...enabledPeriods) : 0;
  const hasMASupport = !!ticker && !!exchange && !!categoryId && !isCash;

  const displayDays = getGlobalPeriodDays(ui.globalPeriod);

  const categoryName = categoryId ? getCategoryName(categoryId, DEFAULT_CATEGORIES) : undefined;
  const {
    historicalPrices,
    historicalVolumes,
    historicalOpens,
    historicalHighs,
    historicalLows,
    isLoading: maLoading,
    error: maError,
    refresh,
  } = useHistoricalPriceData({
    ticker: ticker || '',
    exchange: exchange || '',
    category: categoryName,
    isExpanded: true,
    maxMAPeriod: hasMASupport ? maxMAPeriod : 0,
    displayDays,
  });

  const useHistoricalData = hasMASupport && !!historicalPrices && Object.keys(historicalPrices).length > 0;

  const lastHistoricalDate = useMemo(() => historicalPrices
    ? Object.keys(historicalPrices).reduce((last, date) => date > last ? date : last, '')
    : '', [historicalPrices]);

  const handleToggleMA = useCallback((id: string) => {
    actions.setChartMAConfigs(maConfigs.map(c => (c.id === id ? { ...c, enabled: !c.enabled } : c)));
  }, [actions, maConfigs]);

  const handleToggleVolume = useCallback(() => {
    setShowVolume(prev => { const next = !prev; saveShowVolume(next); return next; });
  }, []);

  const handleToggleChartType = useCallback(() => {
    setChartType(prev => { const next: ChartType = prev === 'line' ? 'candle' : 'line'; saveChartType(next); return next; });
  }, []);

  // 표시 통화 결정
  const displayCurrency = showInKRW ? Currency.KRW : currency;
  const applyKRW = showInKRW && currency !== Currency.KRW;
  const displayQuotePrice = applyKRW ? currentPrice * exchangeRate : currentPrice;
  const quotePriceText = Number.isFinite(displayQuotePrice) && displayQuotePrice > 0
    ? formatPrice(displayQuotePrice, displayCurrency, false)
    : '미확인';

  // --- 데이터 준비 ---

  // 과거 종가 기반 라인 데이터
  const priceData = useMemo(() => {
    if (useHistoricalData && historicalPrices) {
      const sortedDates = Object.keys(historicalPrices).sort();

      const points = sortedDates
        .map(date => ({
          time: toChartTime(date),
          value: applyKRW ? historicalPrices[date] * exchangeRate : historicalPrices[date],
        }));

      // 실제 시세 거래일이 마지막 종가와 같거나 더 최근일 때만 표시한다.
      const last = points[points.length - 1];
      if (currentPrice > 0 && quoteDate && last && quoteDate >= last.time) {
        if (last.time === quoteDate) last.value = displayQuotePrice;
        else points.push({ time: quoteDate, value: displayQuotePrice });
      }

      return points;
    }

    // PortfolioSnapshot 폴백
    const points = (history || [])
      .map(snapshot => {
        const assetSnapshot = snapshot.assets.find(a => a.id === assetId);
        let price = 0;
        if (assetSnapshot) {
          if (showInKRW || currency === Currency.KRW) {
            if (assetSnapshot.unitPrice !== undefined && assetSnapshot.unitPrice > 0) {
              price = assetSnapshot.unitPrice;
            } else if (assetSnapshot.unitPriceOriginal !== undefined && assetSnapshot.unitPriceOriginal > 0) {
              price = assetSnapshot.unitPriceOriginal * exchangeRate;
            } else if (currentQuantity > 0) {
              price = assetSnapshot.currentValue / currentQuantity;
            }
          } else {
            if (assetSnapshot.unitPriceOriginal !== undefined && assetSnapshot.unitPriceOriginal > 0) {
              price = assetSnapshot.unitPriceOriginal;
            } else if (assetSnapshot.unitPrice !== undefined && assetSnapshot.unitPrice > 0) {
              price = assetSnapshot.unitPrice / exchangeRate;
            } else if (currentQuantity > 0) {
              price = (assetSnapshot.currentValue / currentQuantity) / exchangeRate;
            }
          }
        }
        return { time: toChartTime(snapshot.date), value: price };
      })
      .filter(d => d.value > 0);

    if (currentPrice > 0) {
      const todayISO = new Date().toISOString().split('T')[0];
      const displayCurrentPrice = (showInKRW && currency !== Currency.KRW)
        ? currentPrice * exchangeRate
        : currentPrice;
      const last = points[points.length - 1];
      if (last && last.time === todayISO) {
        last.value = displayCurrentPrice;
      } else {
        points.push({ time: todayISO, value: displayCurrentPrice });
      }
    }

    return points;
  }, [useHistoricalData, historicalPrices, history, assetId, currentQuantity, currentPrice, currency, exchangeRate, showInKRW, applyKRW, quoteDate, displayQuotePrice]);

  // 캔들(OHLC) 데이터 — open/high/low 모두 수신된 경우에만 생성 (미수신 시 빈 배열 → 라인 폴백)
  const candleData = useMemo<CandlePoint[]>(() => {
    if (!useHistoricalData || !historicalPrices || !historicalOpens || !historicalHighs || !historicalLows) return [];
    const sortedDates = Object.keys(historicalPrices).sort();
    const mul = applyKRW ? exchangeRate : 1;
    const points: CandlePoint[] = [];
    for (const date of sortedDates) {
      const o = historicalOpens[date];
      const h = historicalHighs[date];
      const l = historicalLows[date];
      const c = historicalPrices[date];
      if (o === undefined || h === undefined || l === undefined || c === undefined) continue;
      points.push({ time: toChartTime(date), open: o * mul, high: h * mul, low: l * mul, close: c * mul });
    }
    return points;
  }, [useHistoricalData, historicalPrices, historicalOpens, historicalHighs, historicalLows, applyKRW, exchangeRate]);

  const canShowCandle = candleData.length > 0;
  const effectiveChartType: ChartType = chartType === 'candle' && canShowCandle ? 'candle' : 'line';
  const lastCandle = effectiveChartType === 'candle' ? candleData[candleData.length - 1] : undefined;
  const lastBarDate = lastCandle?.time ?? lastHistoricalDate;
  const lastHistoricalClose = historicalPrices?.[lastHistoricalDate];
  const lastBarClose = lastCandle?.close ?? (lastHistoricalClose === undefined
    ? undefined
    : applyKRW ? lastHistoricalClose * exchangeRate : lastHistoricalClose);
  const lastBarPriceText = lastBarClose === undefined ? '미확인' : formatPrice(lastBarClose, displayCurrency, false);

  // 거래량 데이터 (캔들 방향에 맞춘 색상 — OHLC 미수신 시 중립색)
  const volumeData = useMemo(() => {
    if (!useHistoricalData || !historicalVolumes) return [];
    const sortedDates = Object.keys(historicalVolumes).sort();
    const hasOHLC = !!(historicalOpens && historicalPrices);
    return sortedDates
      .filter(d => historicalVolumes[d] > 0)
      .map(date => {
        let color = VOLUME_NEUTRAL_COLOR;
        if (hasOHLC) {
          const o = historicalOpens![date];
          const c = historicalPrices![date];
          if (o !== undefined && c !== undefined) {
            color = c >= o ? VOLUME_UP_COLOR : VOLUME_DOWN_COLOR;
          }
        }
        return { time: toChartTime(date), value: historicalVolumes[date], color };
      });
  }, [useHistoricalData, historicalVolumes, historicalOpens, historicalPrices]);

  const hasVolumeData = volumeData.length > 0;

  // MA 데이터
  const maDataMap = useMemo(() => {
    if (!useHistoricalData || !historicalPrices) return new Map<number, { time: string; value: number }[]>();
    const sortedDates = Object.keys(historicalPrices).sort();
    const sortedPrices = sortedDates.map(date => ({
      date,
      price: applyKRW ? historicalPrices[date] * exchangeRate : historicalPrices[date],
    }));

    const result = new Map<number, { time: string; value: number }[]>();
    for (const period of enabledPeriods) {
      const sma = calculateSMA(sortedPrices, period);
      const points: { time: string; value: number }[] = [];
      for (let i = 0; i < sortedPrices.length; i++) {
        if (sma[i] !== null) {
          points.push({ time: toChartTime(sortedPrices[i].date), value: Math.round(sma[i]! * 100) / 100 });
        }
      }
      result.set(period, points);
    }
    return result;
  }, [useHistoricalData, historicalPrices, enabledPeriods, applyKRW, exchangeRate]);

  // 매수평균가
  const displayPurchasePrice = useMemo(() => {
    if (!purchasePrice || purchasePrice <= 0) return null;
    if (showInKRW && currency !== Currency.KRW) {
      return purchasePrice * exchangeRate;
    }
    return purchasePrice;
  }, [purchasePrice, showInKRW, currency, exchangeRate]);

  // 선택 기간에 해당하는 visible range (데이터 전체는 차트에 로드, 초기 뷰만 제한)
  const visibleRange = useMemo(() => {
    if (displayDays === null || priceData.length === 0) return null;
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - displayDays);
    const from = cutoff.toISOString().split('T')[0];
    const firstDate = priceData[0].time as string;
    const lastDate = priceData[priceData.length - 1].time as string;
    return { from: from > firstDate ? from : firstDate, to: lastDate };
  }, [displayDays, priceData]);

  // --- 차트 생성 및 업데이트 ---
  useEffect(() => {
    const container = chartContainerRef.current;
    if (!container) return;

    // 차트 재생성 시 range 초기화 플래그 리셋 (데이터 useEffect에서 재적용)
    hasInitializedRangeRef.current = null;

    // 차트 생성
    const chart = createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: '#1F2937' },
        textColor: '#E5E7EB',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: 'rgba(74, 85, 104, 0.3)' },
        horzLines: { color: 'rgba(74, 85, 104, 0.3)' },
      },
      crosshair: {
        mode: CrosshairMode.Magnet,
      },
      rightPriceScale: {
        borderColor: '#4A5568',
        scaleMargins: { top: 0.05, bottom: showVolume && hasVolumeData ? 0.25 : 0.05 },
      },
      timeScale: {
        borderColor: '#4A5568',
        timeVisible: false,
        fixLeftEdge: false,
        fixRightEdge: false,
        tickMarkFormatter: (time: any, tickMarkType: TickMarkType): string => {
          let year: number;
          let month: number;
          let day: number;
          if (typeof time === 'string') {
            const [y, m, d] = time.split('-');
            year = Number(y);
            month = Number(m);
            day = Number(d);
          } else if (time && typeof time === 'object' && 'year' in time) {
            year = time.year;
            month = time.month;
            day = time.day;
          } else if (typeof time === 'number') {
            const d = new Date(time * 1000);
            year = d.getUTCFullYear();
            month = d.getUTCMonth() + 1;
            day = d.getUTCDate();
          } else {
            return '';
          }
          if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return '';
          switch (tickMarkType) {
            case TickMarkType.Year: return `${year}년`;
            case TickMarkType.Month: return `${month}월`;
            case TickMarkType.DayOfMonth: return `${day}`;
            default: return `${day}`;
          }
        },
      },
      handleScroll: {
        mouseWheel: false,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: false,
      },
      handleScale: {
        mouseWheel: true,
        pinch: true,
        axisPressedMouseMove: true,
        axisDoubleClickReset: true,
      },
    });
    chartRef.current = chart;

    const priceFormat = {
      type: 'price' as const,
      precision: displayCurrency === Currency.KRW ? 0 : 2,
      minMove: displayCurrency === Currency.KRW ? 1 : 0.01,
    };

    // 가격 시리즈 (라인 또는 캔들)
    let priceSeries: ISeriesApi<'Line'> | ISeriesApi<'Candlestick'>;
    if (effectiveChartType === 'candle') {
      priceSeries = chart.addSeries(CandlestickSeries, {
        upColor: CANDLE_UP_COLOR,
        downColor: CANDLE_DOWN_COLOR,
        borderUpColor: CANDLE_UP_COLOR,
        borderDownColor: CANDLE_DOWN_COLOR,
        wickUpColor: CANDLE_UP_COLOR,
        wickDownColor: CANDLE_DOWN_COLOR,
        priceFormat,
      });
    } else {
      priceSeries = chart.addSeries(LineSeries, {
        color: '#818CF8',
        lineWidth: 2,
        crosshairMarkerRadius: 5,
        priceFormat,
      });
    }
    priceSeriesRef.current = priceSeries;

    // 거래량 시리즈
    if (showVolume && hasVolumeData) {
      const volSeries = chart.addSeries(HistogramSeries, {
        priceFormat: { type: 'volume' },
        priceScaleId: 'volume',
      });
      volSeries.priceScale().applyOptions({
        scaleMargins: { top: 0.8, bottom: 0 },
      });
      volumeSeriesRef.current = volSeries;
    }

    // MA 시리즈
    const newMaSeriesMap = new Map<number, ISeriesApi<'Line'>>();
    for (const config of enabledConfigs) {
      const maSeries = chart.addSeries(LineSeries, {
        color: config.color,
        lineWidth: 1,
        crosshairMarkerVisible: false,
        priceLineVisible: false,
        lastValueVisible: false,
        // 가격과 축을 공유하되 보이는 주가의 자동 범위에는 영향을 주지 않는다.
        autoscaleInfoProvider: () => null,
      });
      newMaSeriesMap.set(config.period, maSeries);
    }
    maSeriesRefs.current = newMaSeriesMap;

    // 크로스헤어 이벤트 (커스텀 툴팁)
    chart.subscribeCrosshairMove(param => {
      if (!param.time || !param.point || param.point.x < 0 || param.point.y < 0) {
        setTooltipData(null);
        setTooltipPos(null);
        return;
      }

      const pd = param.seriesData.get(priceSeries);
      let priceValue: number | undefined;
      if (pd) {
        if ('value' in pd && pd.value !== undefined) priceValue = pd.value as number;
        else if ('close' in pd && (pd as { close?: number }).close !== undefined) priceValue = (pd as { close: number }).close;
      }
      if (priceValue === undefined) {
        setTooltipData(null);
        setTooltipPos(null);
        return;
      }

      const maValues: { period: number; color: string; value: number }[] = [];
      for (const config of enabledConfigs) {
        const series = newMaSeriesMap.get(config.period);
        if (series) {
          const v = param.seriesData.get(series);
          if (v && 'value' in v && v.value !== undefined) {
            maValues.push({ period: config.period, color: config.color, value: v.value as number });
          }
        }
      }

      let vol: number | undefined;
      if (volumeSeriesRef.current) {
        const vData = param.seriesData.get(volumeSeriesRef.current);
        if (vData && 'value' in vData) vol = vData.value as number;
      }

      setTooltipData({
        price: priceValue,
        volume: vol,
        maValues,
        date: String(param.time),
      });
      setTooltipPos({ x: param.point.x, y: param.point.y });
    });

    // 리사이즈 옵저버
    const resizeObserver = new ResizeObserver(entries => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        chart.applyOptions({ width, height });
      }
    });
    resizeObserver.observe(container);

    // 모바일: 수평 터치는 차트가 처리, 수직 터치만 브라우저 스크롤
    container.style.touchAction = 'pan-y';

    // PC: 차트 영역 wheel 시 페이지 스크롤 방지
    const handleContainerWheel = (e: WheelEvent) => {
      e.preventDefault();
    };
    container.addEventListener('wheel', handleContainerWheel, { passive: false });

    return () => {
      container.removeEventListener('wheel', handleContainerWheel);
      resizeObserver.disconnect();
      chart.remove();
      chartRef.current = null;
      priceSeriesRef.current = null;
      volumeSeriesRef.current = null;
      maSeriesRefs.current = new Map();
      purchaseLineRef.current = null;
    };
    // 차트 인스턴스는 showVolume, MA 페어, 통화, 차트 타입 변경 시 재생성
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showVolume, hasVolumeData, enabledConfigs.map(c => `${c.id}:${c.period}`).join(','), displayCurrency, effectiveChartType]);

  // --- 데이터 업데이트 (차트 인스턴스 재생성 없이) ---
  useEffect(() => {
    if (!priceSeriesRef.current || priceData.length === 0) return;

    // 가격 데이터 (라인/캔들 분기)
    if (effectiveChartType === 'candle') {
      (priceSeriesRef.current as ISeriesApi<'Candlestick'>).setData(candleData);
    } else {
      (priceSeriesRef.current as ISeriesApi<'Line'>).setData(priceData as { time: string; value: number }[]);
    }

    // 거래량 데이터
    if (volumeSeriesRef.current && volumeData.length > 0) {
      volumeSeriesRef.current.setData(volumeData as { time: string; value: number; color: string }[]);
    }

    // MA 데이터
    for (const [period, series] of maSeriesRefs.current) {
      const data = maDataMap.get(period);
      if (data) {
        series.setData(data as { time: string; value: number }[]);
      }
    }

    // 매수평균선
    if (purchaseLineRef.current) {
      try { priceSeriesRef.current.removePriceLine(purchaseLineRef.current); } catch { /* ignore */ }
      purchaseLineRef.current = null;
    }
    if (displayPurchasePrice != null) {
      purchaseLineRef.current = priceSeriesRef.current.createPriceLine({
        price: displayPurchasePrice,
        color: '#FFD700',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: false,
      });
    }

    // 선택 기간에 맞게 시간축 조정 (종목+기간 조합당 한 번만 적용)
    const rangeKey = `${assetId}-${displayDays}`;
    if (hasInitializedRangeRef.current !== rangeKey) {
      hasInitializedRangeRef.current = rangeKey;
      if (visibleRange) {
        chartRef.current?.timeScale().setVisibleRange({
          from: visibleRange.from,
          to: visibleRange.to,
        });
      } else {
        chartRef.current?.timeScale().fitContent();
      }
    }
  }, [priceData, candleData, effectiveChartType, volumeData, maDataMap, displayPurchasePrice, visibleRange, assetId, displayDays]);

  const hasMAToggle = hasMASupport;

  return (
    <div className={`bg-gray-800 rounded-lg relative ${fillParent ? 'flex flex-col h-full' : ''}`}>
      <div className="flex justify-between items-center px-3 pt-3 pb-1">
        <h3 className="text-md font-bold text-white text-center flex-1">
          {`"${assetName}" 가격 추이 (${displayCurrency})`}
        </h3>

        <div className="flex items-center gap-1">
          {/* 통화 전환 토글 */}
          {currency !== Currency.KRW && (
            <button
              onClick={() => setShowInKRW(!showInKRW)}
              className="text-xs bg-gray-700 hover:bg-gray-600 text-gray-200 px-2 py-1 rounded border border-gray-600 transition-colors"
              title={showInKRW ? "외화로 보기" : "원화로 보기"}
            >
              {showInKRW ? `원화(${Currency.KRW})` : `외화(${currency})`}
            </button>
          )}

          {/* 전체화면 확대 (인라인 차트에서만 노출) */}
          {!fillParent && onExpand && (
            <button
              onClick={onExpand}
              className="p-1 rounded text-gray-300 hover:text-white hover:bg-gray-700 border border-gray-600 transition-colors"
              title="전체화면으로 보기"
              aria-label="전체화면으로 보기"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {hasMASupport && (
        <div className="flex flex-wrap items-center gap-2 px-3 pb-1 text-xs text-gray-400">
          <span>표 현재가 {quotePriceText}{quoteDate ? ` (${quoteDate})` : ' (거래일 미확인)'}</span>
          <span>마지막 일봉 종가 {lastBarPriceText}{lastBarDate && ` (${lastBarDate})`}</span>
          {quoteDate && lastBarDate && quoteDate !== lastBarDate && <span className="text-warning">거래일 다름</span>}
          <button type="button" disabled={maLoading} onClick={refresh} className="focus-ring rounded px-2 py-1 text-primary-light">
            {maLoading ? '차트 조회 중' : '차트 다시 조회'}
          </button>
        </div>
      )}
      {/* MA 토글 칩 + 범례 */}
      {hasMAToggle && (
        <div className="flex items-center gap-1.5 px-3 pb-1 flex-wrap">
          <span className="text-xs text-gray-500 mr-0.5">MA</span>
          {maConfigs.map(config => (
            <button
              key={config.id}
              onClick={() => handleToggleMA(config.id)}
              className={`text-xs px-1.5 py-0.5 rounded-full border transition-colors ${
                config.enabled
                  ? 'text-white border-transparent'
                  : 'text-gray-400 border-gray-600 bg-transparent hover:border-gray-500'
              }`}
              style={config.enabled ? { backgroundColor: config.color, borderColor: config.color } : undefined}
            >
              {config.period}
            </button>
          ))}
          {/* 라인/캔들 토글 */}
          <button
            onClick={handleToggleChartType}
            className={`text-xs px-1.5 py-0.5 rounded-full border transition-colors ml-1 ${
              chartType === 'candle'
                ? 'text-white bg-gray-600 border-gray-500'
                : 'text-gray-400 border-gray-600 bg-transparent hover:border-gray-500'
            }`}
            title="라인/캔들 전환"
          >
            {chartType === 'candle' ? '캔들' : '라인'}
          </button>
          {/* VOL 토글 */}
          {hasVolumeData && (
            <button
              onClick={handleToggleVolume}
              className={`text-xs px-1.5 py-0.5 rounded-full border transition-colors ${
                showVolume
                  ? 'text-white bg-gray-600 border-gray-500'
                  : 'text-gray-400 border-gray-600 bg-transparent hover:border-gray-500'
              }`}
            >
              VOL
            </button>
          )}
          {chartType === 'candle' && !canShowCandle && !maLoading && (
            <span className="text-xs text-warning ml-1">캔들 데이터 없음(라인 표시)</span>
          )}
          {maLoading && <span className="text-xs text-gray-500 ml-1">불러오는 중...</span>}
          {maError && !maLoading && <span className="text-xs text-danger ml-1 inline-flex items-center gap-1"><CircleAlert className="h-3 w-3" aria-hidden="true" />{maError}</span>}
          {/* 범례 */}
          <div className="flex items-center flex-wrap gap-2 ml-auto">
            <span className="flex items-center gap-1 text-xs text-gray-300">
              <span className="inline-block w-3 h-0.5 rounded" style={{ backgroundColor: '#818CF8' }} />주가
            </span>
            {enabledConfigs.map(config => (
              <span key={config.id} className="flex items-center gap-1 text-xs text-gray-300">
                <span className="inline-block w-3 h-0.5 rounded" style={{ backgroundColor: config.color }} />MA{config.period}
              </span>
            ))}
            {displayPurchasePrice != null && (
              <span className="flex items-center gap-1 text-xs text-gray-300">
                <span className="inline-block w-3 h-0.5 rounded border-t border-dashed" style={{ borderColor: '#FFD700' }} />
                매수평균 {formatPrice(displayPurchasePrice, displayCurrency, false)}
              </span>
            )}
          </div>
        </div>
      )}

      {/* 차트 컨테이너 */}
      {priceData.length > 0 ? (
        <div
          className={`relative ${fillParent ? 'flex-1 min-h-0' : ''}`}
          style={fillParent ? undefined : { height: hasMAToggle ? '280px' : '220px' }}
        >
          <div ref={chartContainerRef} className="w-full h-full" />

          {/* 커스텀 툴팁 */}
          {tooltipData && tooltipPos && (
            <div
              className="absolute pointer-events-none z-10 bg-gray-800/95 border border-gray-600 rounded-lg px-2.5 py-1.5 text-xs"
              style={{
                left: Math.min(tooltipPos.x + 12, (chartContainerRef.current?.clientWidth ?? 300) - 160),
                top: Math.max(tooltipPos.y - 60, 4),
              }}
            >
              <div className="text-gray-400 mb-0.5">{tooltipData.date}</div>
              <div className="text-white font-bold">
                {effectiveChartType === 'candle' ? '종가' : '현재가'}: {formatPrice(tooltipData.price, currency, showInKRW)}
              </div>
              {tooltipData.maValues.map(ma => (
                <div key={ma.period} style={{ color: ma.color }}>
                  MA{ma.period}: {formatPrice(ma.value, currency, showInKRW)}
                </div>
              ))}
              {tooltipData.volume !== undefined && tooltipData.volume > 0 && (
                <div className="text-gray-400">거래량: {formatVolume(tooltipData.volume)}</div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className={`flex items-center justify-center ${fillParent ? 'flex-1' : ''}`} style={fillParent ? undefined : { height: '220px' }}>
          <p className="text-gray-500 text-sm">추이 데이터가 부족합니다.</p>
        </div>
      )}
    </div>
  );
};

export default AssetTrendChart;
