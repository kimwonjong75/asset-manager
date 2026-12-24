// hooks/useActionQueue.ts
// ---------------------------------------------------------------------------
// 실행 큐 오케스트레이션 훅 (Phase 2b-2).
//
// 설계 원칙 (Codex 리뷰 반영):
//   · **보이지 않는 쓰기 금지**: 마운트 자동 effect 없음. 큐 생성·저장은 명시적 `refreshActionQueue()` 호출로만.
//   · **최소 fetch**: 터틀 포지션 + 관심종목의 "터틀 후보"만, 55일 돈치안 + ATR20을 덮는 최소 기간(≈105일).
//   · 순수 계산(N·돈치안·생성·병합)은 utils에 위임 — 훅은 fetch + 배선만.
//   · 통화 규약(D6): 가격/N/돈치안 원통화, fxRate로 사이징·리스크만 KRW 환산.
//
// 사용자 행동(markDone/markSkipped/snooze)은 사용자가 명시적으로 일으키므로 저장이 "보이는 쓰기"다.

import { useCallback, useState } from 'react';
import { usePortfolio } from '../contexts/PortfolioContext';
import {
  isCryptoExchange,
  convertTickerForAPI,
} from '../services/historicalPriceService';
import {
  buildTurtleActions,
  diagnoseTurtleActions,
  reconcileActionQueue,
  isSnoozeExpired,
  TurtleCandidateRef,
} from '../utils/actionQueueGenerator';
import { loadTurtleMarketSnapshot, turtleCandidateItems } from './turtleMarketSnapshot';
import {
  computeDeployedBudgetKRW,
  turtleFxRate,
} from '../utils/turtleMarketData';
import { resolveTurtleUpdate, completeQueueItem, TurtleFill } from '../utils/turtleExecution';
import { computeCoreBands } from '../utils/rebalanceBands';
import { buildRebalanceActions, instrumentKey, findHeldCoreInstrument, RebalanceGenDiag } from '../utils/rebalanceActions';
import { fetchBatchAssetPrices, fetchAssetData } from '../services/priceService';
import { fetchUpbitPrice } from '../services/upbitService';
import { ActionItem, RefreshDiagnostics, TurtleActionDiagnostics } from '../types/actionQueue';
import { Currency, NewAssetForm, RebalanceInstrument } from '../types';
import { filterStrategyAssets, isStrategyManaged } from '../types/owner';
import { isTurtleOrderLocked, isActionExecutionLocked, TURTLE_LOCK_MESSAGE } from '../types/turtleLock';
import type { AddAssetResult } from '../types/assetActionResult';
import { allowsLegacyOrder } from '../utils/holdingPolicyOrders';
import { createLogger } from '../utils/logger';

const log = createLogger('ActionQueue');

function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

export function useActionQueue() {
  const { data, actions, derived } = usePortfolio();
  const { assets, watchlist, sellHistory, exchangeRates, turtlePositions, turtleSettings, actionQueue, allocationTargets, categoryStore } = data;
  const { updateActionQueue, addAsset, confirmSell, confirmBuyMore, commitPortfolioPatch } = actions;

  const allowsOrder = useCallback((item: ActionItem) => allowsLegacyOrder(item, {
    assets, watchlist, sellHistory, turtlePositions, allocationTargets,
  }), [assets, watchlist, sellHistory, turtlePositions, allocationTargets]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [isGeneratingRebalance, setIsGeneratingRebalance] = useState(false);

  /**
   * 터틀 규칙을 평가해 실행 큐를 갱신한다 (명시적 호출 전용 — 자동 실행 아님).
   * 오픈 포지션의 손절/청산/피라미딩 + 터틀 후보의 진입을 생성하고, 만료 스누즈를 되살려 저장한다.
   *
   * **안전잠금(types/turtleLock)**: 잠금 상태에서는 터틀 주문을 **한 건도 생성하지 않는다**.
   * 조용히 빈 배열만 돌려주지 않고 `refreshError` 로 사유를 노출한다. 만료 스누즈 부활은
   * 기존 큐 보존 동작이므로 그대로 두고, 큐 기록은 삭제·완료 처리하지 않는다.
   */
  const refreshActionQueue = useCallback(async (): Promise<{ generated: number; diagnostics: RefreshDiagnostics }> => {
    setIsRefreshing(true);
    setRefreshError(null);
    const today = todayISO();

    if (isTurtleOrderLocked()) {
      const openPositions = turtlePositions.filter(p => p.status === 'open');
      const turtleCandidates = watchlist.filter(w => w.isTurtleCandidate);
      setRefreshError(TURTLE_LOCK_MESSAGE);
      setIsRefreshing(false);
      return {
        generated: 0,
        diagnostics: {
          budgetKRW: turtleSettings.satelliteBudgetKRW,
          budgetMissing: !(turtleSettings.satelliteBudgetKRW > 0),
          turtleCandidateCount: turtleCandidates.length,
          stalePriceTickers: [],
          openPositionCount: openPositions.length,
          actions: { positions: [], candidates: [], generatedCount: 0 },
        },
      };
    }

    const openPositions = turtlePositions.filter(p => p.status === 'open');
    // 훅 레벨 진단 사실(생성기에 도달하기 전에 알 수 있는 것) — 예산·후보·시세 미갱신
    const turtleCandidates = watchlist.filter(w => w.isTurtleCandidate);
    const stalePriceTickers = turtleCandidates.filter(w => !((w.priceOriginal ?? 0) > 0)).map(w => w.ticker);
    const emptyActionsDiag: TurtleActionDiagnostics = { positions: [], candidates: [], generatedCount: 0 };
    const makeDiag = (actions: TurtleActionDiagnostics): RefreshDiagnostics => ({
      budgetKRW: turtleSettings.satelliteBudgetKRW,
      budgetMissing: !(turtleSettings.satelliteBudgetKRW > 0),
      turtleCandidateCount: turtleCandidates.length,
      stalePriceTickers,
      openPositionCount: openPositions.length,
      actions,
    });

    try {
      // ── 시장 스냅샷 (fetch→조립) — 자동 검토(useTurtleActionReview)와 **동일 경로 공유** ──
      const snapshot = await loadTurtleMarketSnapshot({
        assets, watchlist, turtlePositions, turtleSettings, exchangeRates, today,
      });
      if (snapshot.targetCount === 0) {
        // 대상 없음 — 만료 스누즈만 되살릴 수 있으면 저장, 아니면 무저장(보이지 않는 쓰기 방지)
        const hasRevival = actionQueue.some(it => isSnoozeExpired(it, today));
        if (hasRevival) updateActionQueue(reconcileActionQueue(actionQueue, [], today));
        return { generated: 0, diagnostics: makeDiag(emptyActionsDiag) };
      }
      const marketByTicker = snapshot.marketByTicker;

      const candidates: TurtleCandidateRef[] = turtleCandidateItems(watchlist).map(w => ({ ticker: w.ticker, name: w.name }));
      const remainingBudgetKRW = Math.max(0, turtleSettings.satelliteBudgetKRW - computeDeployedBudgetKRW(openPositions));

      // 생성기와 진단이 **동일 입력**을 받도록 공유 (진단이 생성 결과와 어긋나지 않음)
      const genInput = {
        positions: turtlePositions,
        candidates,
        marketByTicker,
        settings: turtleSettings,
        existingQueue: actionQueue,
        remainingBudgetKRW,
        today,
      };
      const generated = buildTurtleActions({ ...genInput, makeId: (seq) => `aq-${today}-${Date.now().toString(36)}-${seq}` });
      const actionsDiag = diagnoseTurtleActions(genInput);

      const hasRevival = actionQueue.some(it => isSnoozeExpired(it, today));
      if (generated.length > 0 || hasRevival) {
        updateActionQueue(reconcileActionQueue(actionQueue, generated, today));
      }
      return { generated: generated.length, diagnostics: makeDiag(actionsDiag) };
    } catch (e) {
      log.error('실행 큐 새로고침 실패:', e);
      setRefreshError('대기 주문을 갱신하지 못했습니다.');
      return { generated: 0, diagnostics: makeDiag(emptyActionsDiag) };
    } finally {
      setIsRefreshing(false);
    }
  }, [assets, watchlist, exchangeRates, turtlePositions, turtleSettings, actionQueue, updateActionQueue]);

  // ── 사용자 행동 (보이는 쓰기) ──
  const markDone = useCallback((id: string, linkedSellRecordId?: string) => {
    updateActionQueue(actionQueue.map(it =>
      it.id === id ? { ...it, status: 'done' as const, resolvedDate: todayISO(), linkedSellRecordId: linkedSellRecordId ?? it.linkedSellRecordId } : it
    ));
  }, [actionQueue, updateActionQueue]);

  const markSkipped = useCallback((id: string, reason: string) => {
    const trimmed = reason.trim();
    if (!trimmed) return; // 사유 필수
    updateActionQueue(actionQueue.map(it =>
      it.id === id ? { ...it, status: 'skipped' as const, resolvedDate: todayISO(), skipReason: trimmed } : it
    ));
  }, [actionQueue, updateActionQueue]);

  const snoozeAction = useCallback((id: string, days: number = 1) => {
    const until = new Date(Date.now() + Math.max(1, days) * 86_400_000).toISOString().slice(0, 10);
    updateActionQueue(actionQueue.map(it =>
      it.id === id ? { ...it, status: 'snoozed' as const, snoozedUntil: until, snoozeCount: (it.snoozeCount ?? 0) + 1 } : it
    ));
  }, [actionQueue, updateActionQueue]);

  /**
   * 터틀 주문 실행 (Phase 2b-4b-2d) — TurtleExecuteModal이 실제 체결값(fill)으로 호출.
   * 기존 머니 액션(addAsset/confirmBuyMore/confirmSell) 그대로 호출 → **저장 성공(res.ok) 시에만**
   * resolveTurtleUpdate로 positions/queue를 계산해 커밋한다. 이미 저장된 잔고·거래 원장은 다시 쓰지 않는다.
   * 실패/취소({ok:false})면 커밋 없음 → action pending·position 무변경. 가격/N/stop 원통화(D6).
   */
  const executeTurtleAction = useCallback(async (action: ActionItem, fill: TurtleFill): Promise<{ ok: boolean; reason?: string }> => {
    if (!allowsOrder(action)) return { ok: false, reason: 'policy-blocked' };
    const today = todayISO();
    const settings = turtleSettings;
    // **안전잠금(types/turtleLock)** — 화면 버튼과 무관하게 내부 경계에서 fail-closed.
    // 기존 큐 항목은 삭제·완료 처리하지 않고 실행만 막는다(사유를 호출자에게 반환).
    if (isActionExecutionLocked(action.kind)) return { ok: false, reason: 'turtle-locked' };
    try {
      if (action.kind === 'TURTLE_ENTRY') {
        const matches = watchlist.filter(x => x.ticker === action.ticker);
        const w = matches.length === 1 ? matches[0] : undefined;
        if (!w) return { ok: false, reason: 'candidate-missing' };
        const currency = w.currency ?? Currency.USD;
        const form = {
          ticker: w.ticker, exchange: w.exchange, currency, categoryId: w.categoryId,
          owner: w.owner ?? fill.taxAccount?.owner, taxAccount: fill.taxAccount, evidence: fill.evidence,
          quantity: fill.quantity, purchasePrice: fill.fillPrice, purchaseDate: fill.fillDate,
          bucket: 'SATELLITE' as const, name: w.name,
        } as unknown as NewAssetForm;
        const res = await (addAsset as unknown as (d: NewAssetForm) => Promise<AddAssetResult>)(form);
        if (!res.ok) return res;
        const fxRate = action.ruleSnapshot.fxRate ?? turtleFxRate(currency, exchangeRates);
        const upd = resolveTurtleUpdate({ action, fill, settings, turtlePositions, actionQueue, today, assetId: res.asset.id, fxRate, newPositionId: `tp-${Date.now().toString(36)}` });
        if (!upd) return { ok: false, reason: 'resolve-failed' };
        commitPortfolioPatch({ turtlePositions: upd.turtlePositions, actionQueue: upd.actionQueue });
        return { ok: true };
      }

      if (action.kind === 'TURTLE_PYRAMID') {
        const pos = turtlePositions.find(p => p.id === action.positionId && p.status === 'open');
        if (!pos || !pos.assetId) return { ok: false, reason: 'position-missing' };
        const res = await confirmBuyMore(pos.assetId, fill.fillDate, fill.fillPrice, fill.quantity, fill.evidence);
        if (!res.ok) return res;
        const asset = assets.find(a => a.id === pos.assetId);
        const fxRate = action.ruleSnapshot.fxRate ?? turtleFxRate(asset?.currency, exchangeRates);
        const upd = resolveTurtleUpdate({ action, fill, settings, turtlePositions, actionQueue, today, fxRate });
        if (!upd) return { ok: false, reason: 'resolve-failed' };
        commitPortfolioPatch({ turtlePositions: upd.turtlePositions, actionQueue: upd.actionQueue });
        return { ok: true };
      }

      if (action.kind === 'TURTLE_STOP' || action.kind === 'TURTLE_EXIT') {
        const pos = turtlePositions.find(p => p.id === action.positionId && p.status === 'open');
        if (!pos || !pos.assetId) return { ok: false, reason: 'position-missing' };
        const asset = assets.find(a => a.id === pos.assetId);
        const res = await confirmSell(pos.assetId, fill.fillDate, fill.fillPrice, fill.quantity, asset?.currency ?? Currency.KRW, fill.evidence);
        if (!res.ok) return res;
        const upd = resolveTurtleUpdate({ action, fill, settings, turtlePositions, actionQueue, today, sellRecordId: res.sellRecordId });
        if (!upd) return { ok: false, reason: 'resolve-failed' };
        commitPortfolioPatch({ turtlePositions: upd.turtlePositions, actionQueue: upd.actionQueue });
        return { ok: true };
      }

      return { ok: false, reason: 'unsupported-kind' };
    } catch (e) {
      log.error('터틀 실행 실패:', e);
      return { ok: false, reason: 'exception' };
    }
  }, [allowsOrder, assets, watchlist, exchangeRates, turtlePositions, turtleSettings, actionQueue, addAsset, confirmSell, confirmBuyMore, commitPortfolioPatch]);

  /**
   * 대청소 청산 실행 (Phase 3d) — CLEANUP_SELL 전용. CleanupExecuteModal이 실제 체결값(fill)으로 호출.
   * 포지션 개념 없음(TurtlePosition 무접촉). 공용 `confirmSell` 저장 성공 시에만 큐 done + 단일 commit.
   *   · 수량은 **실행 시점의 asset.quantity(전량)** — action.quantity(생성 시점 스냅샷) 신뢰 안 함(그 사이 변동 가능).
   *   · confirmSell 인자 순서 = (id, sellDate, sellPrice, sellQuantity, currency). 통화=asset.currency.
   *   · 성공 시 linkedSellRecordId = res.sellRecordId. 실패/취소면 커밋 없음(pending 유지).
   */
  const executeCleanupAction = useCallback(async (action: ActionItem, fill: TurtleFill): Promise<{ ok: boolean; reason?: string }> => {
    const today = todayISO();
    if (!allowsOrder(action)) return { ok: false, reason: 'policy-blocked' };
    if (action.kind !== 'CLEANUP_SELL') return { ok: false, reason: 'unsupported-kind' };
    if (!action.assetId) return { ok: false, reason: 'asset-missing' };
    const asset = assets.find(a => a.id === action.assetId);
    if (!asset || !(asset.quantity > 0)) return { ok: false, reason: 'asset-missing' };
    if (!(fill.fillPrice > 0)) return { ok: false, reason: 'invalid-price' };
    const sellQty = asset.quantity; // 실행 시점 전량(action.quantity 아님)
    try {
      const res = await confirmSell(asset.id, fill.fillDate, fill.fillPrice, sellQty, asset.currency, fill.evidence);
      if (!res.ok) return res;
      const queue = completeQueueItem(actionQueue, action.id, { resolvedDate: today, linkedSellRecordId: res.sellRecordId });
      commitPortfolioPatch({ actionQueue: queue });
      return { ok: true };
    } catch (e) {
      log.error('대청소 청산 실행 실패:', e);
      return { ok: false, reason: 'exception' };
    }
  }, [allowsOrder, assets, actionQueue, confirmSell, commitPortfolioPatch]);

  /**
   * 코어 리밸런싱 주문 생성 (Phase 4b-3b) — RebalancingTable "리밸런싱 주문 생성" 버튼이 명시적 호출.
   * **저장본 `allocationTargets` 기준**(편집 state 미사용) → 밴드 계산(computeCoreBands) → 미보유 BUY 대표종목만
   * 현재가 fetch(services) → `marketByInstrument` 주입 → `buildRebalanceActions` → **`updateActionQueue` append**
   * (reconcileActionQueue 안 씀=터틀 스누즈 부활 방지, commitPortfolioPatch 안 씀=actionQueue만 변경).
   * 자동 실행 없음(실행 연결은 4c). generated=0이어도 diagnostics 반환.
   * 반환 컨텍스트(4b-3c): bandCount=밴드 이탈 수(0=전부 밴드 안), targetsConfigured=목표 총액·CORE% 설정 여부
   *   — 0건일 때 "왜 없는지"(미설정 vs 밴드 안 vs 스킵)를 UI가 구분 표시.
   */
  const refreshRebalanceActions = useCallback(async (): Promise<{ generated: number; diagnostics: RebalanceGenDiag[]; bandCount: number; targetsConfigured: boolean }> => {
    setIsGeneratingRebalance(true);
    const at = allocationTargets;
    const targetsConfigured = (at.targetTotalAmount ?? 0) > 0 && (at.bucketWeights?.CORE ?? 0) > 0;
    try {
      const today = todayISO();
      // 유선(가족) 자산 상시 제외 — 밴드 계산·보유 판정·주문 생성 전부 전략 대상(원종)만 (useRebalancing과 동일 정책)
      const strategyAssets = filterStrategyAssets(assets);
      const bands = computeCoreBands({
        assets: strategyAssets, rates: exchangeRates, categories: categoryStore.categories,
        weights: at.weights ?? {}, bucketWeights: at.bucketWeights ?? {}, targetTotalAmount: at.targetTotalAmount ?? 0,
      });
      const instruments = at.categoryInstruments ?? {};

      // 미보유 BUY 대표종목만 fetch 대상 (ticker+거래소 dedup). 보유 판정은 생성기와 동일 헬퍼(drift 방지).
      const fetchTargets = new Map<string, RebalanceInstrument>();
      for (const b of bands) {
        if (b.direction !== 'BUY') continue;
        const inst = instruments[b.key];
        if (!inst) continue;
        const held = findHeldCoreInstrument(strategyAssets, { ticker: inst.ticker, exchange: inst.exchange, categoryId: Number(b.key) });
        if (!held) fetchTargets.set(instrumentKey(inst.ticker, inst.exchange), inst);
      }

      // 현재가 fetch (주식=priceService 배치 / 코인=upbit). 실패·mock은 채우지 않음 → 생성기 no-price 스킵.
      const marketByInstrument: Record<string, { price: number; currency: Currency }> = {};
      const targets = [...fetchTargets.entries()];
      const stockTargets = targets.filter(([, i]) => !isCryptoExchange(i.exchange));
      const cryptoTargets = targets.filter(([, i]) => isCryptoExchange(i.exchange));
      if (stockTargets.length > 0) {
        const priceMap = await fetchBatchAssetPrices(stockTargets.map(([k, i]) => ({ ticker: i.ticker, exchange: i.exchange, id: k })));
        for (const [k] of stockTargets) {
          const r = priceMap.get(k);
          if (r && !r.isMocked && r.priceOriginal > 0) marketByInstrument[k] = { price: r.priceOriginal, currency: r.currency };
        }
      }
      for (const [k, i] of cryptoTargets) {
        try {
          const t = await fetchUpbitPrice(convertTickerForAPI(i.ticker, i.exchange));
          if (t && t.trade_price > 0) marketByInstrument[k] = { price: t.trade_price, currency: Currency.KRW };
        } catch { /* skip → no-price */ }
      }

      const result = buildRebalanceActions({
        bandDeviations: bands, categoryInstruments: instruments, assets: strategyAssets, rates: exchangeRates,
        existingQueue: actionQueue, today, makeId: (seq) => `rb-${today}-${Date.now().toString(36)}-${seq}`,
        marketByInstrument,
      });
      const allowed = result.actions.filter(allowsOrder);
      if (allowed.length > 0) {
        updateActionQueue([...actionQueue, ...allowed]); // append (dedup은 생성기가 categoryId로 완료)
      }
      return { generated: allowed.length, diagnostics: result.diagnostics, bandCount: bands.length, targetsConfigured };
    } catch (e) {
      log.error('리밸런싱 주문 생성 실패:', e);
      return { generated: 0, diagnostics: [], bandCount: 0, targetsConfigured };
    } finally {
      setIsGeneratingRebalance(false);
    }
  }, [allowsOrder, assets, exchangeRates, categoryStore, allocationTargets, actionQueue, updateActionQueue]);

  /**
   * 리밸런싱 주문 실행 (Phase 4c-1) — RebalanceExecuteModal(4c-2)이 실제 체결값(fill)으로 호출.
   * kind·assetId로 분기:
   *   · REBALANCE_SELL(assetId 필수) → `confirmSell`(부분매도, **보유수량 초과 차단**) + linkedSellRecordId.
   *   · REBALANCE_BUY + assetId(보유 코어) → `confirmBuyMore`(추가매수).
   *   · REBALANCE_BUY + assetId 없음(미보유) → **저장본 매핑 재조회**(exchange/currency 확보, currency 없으면 fetch→그래도 없으면 차단)
   *     → `addAsset`(bucket CORE). 임의 기본값 금지.
   * 저장 성공 시에만 `completeQueueItem` + 단일 `commitPortfolioPatch`. 실패/취소 pending. 포지션 무접촉.
   */
  const executeRebalanceAction = useCallback(async (action: ActionItem, fill: TurtleFill): Promise<{ ok: boolean; reason?: string }> => {
    const today = todayISO();
    if (!allowsOrder(action)) return { ok: false, reason: 'policy-blocked' };
    if (action.kind !== 'REBALANCE_BUY' && action.kind !== 'REBALANCE_SELL') return { ok: false, reason: 'unsupported-kind' };
    if (!(fill.fillPrice > 0)) return { ok: false, reason: 'invalid-price' };
    if (!(fill.quantity > 0)) return { ok: false, reason: 'invalid-qty' };
    try {
      if (action.kind === 'REBALANCE_SELL') {
        if (!action.assetId) return { ok: false, reason: 'asset-missing' };
        const asset = assets.find(a => a.id === action.assetId);
        if (!asset || !(asset.quantity > 0)) return { ok: false, reason: 'asset-missing' };
        if (!isStrategyManaged(asset)) return { ok: false, reason: 'family-asset' }; // 유선 자산 실행 차단(옛 큐 잔존 방어)
        if (fill.quantity > asset.quantity) return { ok: false, reason: 'over-sell' }; // 과매도 방지
        const res = await confirmSell(asset.id, fill.fillDate, fill.fillPrice, fill.quantity, asset.currency, fill.evidence);
        if (!res.ok) return res;
        const queue = completeQueueItem(actionQueue, action.id, { resolvedDate: today, linkedSellRecordId: res.sellRecordId });
        commitPortfolioPatch({ actionQueue: queue });
        return { ok: true };
      }

      // REBALANCE_BUY
      if (action.assetId) {
        const asset = assets.find(a => a.id === action.assetId);
        if (!asset) return { ok: false, reason: 'asset-missing' };
        if (!isStrategyManaged(asset)) return { ok: false, reason: 'family-asset' }; // 유선 자산 실행 차단(옛 큐 잔존 방어)
        const res = await confirmBuyMore(asset.id, fill.fillDate, fill.fillPrice, fill.quantity, fill.evidence);
        if (!res.ok) return res;
        const queue = completeQueueItem(actionQueue, action.id, { resolvedDate: today });
        commitPortfolioPatch({ actionQueue: queue });
        return { ok: true };
      }

      // 미보유 신규 매수 — 저장본 매핑 재조회(ActionItem 스키마 미확장)
      const categoryId = action.ruleSnapshot.categoryId;
      const inst = typeof categoryId === 'number' ? allocationTargets.categoryInstruments?.[String(categoryId)] : undefined;
      if (!inst || !inst.exchange || !Number.isFinite(inst.categoryId)) return { ok: false, reason: 'instrument-missing' };
      let currency = inst.currency;
      if (!currency) {
        try {
          const d = await fetchAssetData({ ticker: inst.ticker, exchange: inst.exchange });
          if (d && !d.isMocked && d.currency) currency = d.currency;
        } catch { /* fetch 실패 → 아래 차단 */ }
      }
      if (!currency) return { ok: false, reason: 'no-currency' }; // 임의 기본값 금지
      const form = {
        ticker: inst.ticker, exchange: inst.exchange, categoryId: inst.categoryId, currency,
        owner: fill.taxAccount?.owner, taxAccount: fill.taxAccount, evidence: fill.evidence,
        quantity: fill.quantity, purchasePrice: fill.fillPrice, purchaseDate: fill.fillDate,
        bucket: 'CORE' as const, name: inst.name,
      } as unknown as NewAssetForm & { name?: string };
      const res = await addAsset(form as unknown as Parameters<typeof addAsset>[0]);
      if (!res.ok) return res;
      const queue = completeQueueItem(actionQueue, action.id, { resolvedDate: today });
      commitPortfolioPatch({ actionQueue: queue });
      return { ok: true };
    } catch (e) {
      log.error('리밸런싱 실행 실패:', e);
      return { ok: false, reason: 'exception' };
    }
  }, [allowsOrder, assets, allocationTargets, actionQueue, addAsset, confirmBuyMore, confirmSell, commitPortfolioPatch]);

  return { actionQueue: derived.visibleActionQueue, refreshActionQueue, refreshRebalanceActions, markDone, markSkipped, snoozeAction, executeTurtleAction, executeCleanupAction, executeRebalanceAction, isRefreshing, isGeneratingRebalance, refreshError };
}
