import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { encodePortfolio } from '../utils/portfolioCodec';
import { parsePortfolioPayload } from '../utils/parsePortfolioPayload';
import { reviewStockTax } from '../utils/taxReview';
import { useAssetActions } from '../hooks/useAssetActions';
import { StockTaxFields } from '../components/StockTaxFields';
import { Currency, type Asset } from '../types';
import { mergeSaveSnapshot, type PortfolioSaveSnapshot } from '../types/portfolioSave';
import { DEFAULT_CATEGORY_STORE } from '../types/category';
import { DEFAULT_TURTLE_SETTINGS } from '../types/turtle';
import { DEFAULT_VALUATION_SETTINGS } from '../types/valuation';
import { hasDifferentTurtleFillCurrency } from '../utils/holdingTradeCurrency';
import { applyUpbitHoldingQuote } from '../utils/applyMarketQuotes';
import { editedHoldingPolicyAssets } from '../utils/holdingPolicyEdit';

// 실제 거래 훅의 잔고/원장/감시 커밋을 인메모리에서 관측한다. KRW이면 네트워크 요청이 필요 없다.
const asset: Asset = { id: 'synth', name: '합성', ticker: 'SYNTH', categoryId: 1, exchange: 'KRX',
  currency: Currency.KRW, owner: 'WONJONG', quantity: 5, purchasePrice: 100, purchaseDate: '2026-10-01',
  currentPrice: 114, priceOriginal: 114, highestPrice: 130, holdingPolicy: { mode: 'exit-at-cost', sellCostPct: 0 } };
const family: Asset = { ...asset, id: 'family-synth', owner: 'YUSEON', holdingPolicy: { mode: 'hold' } };
let snapshot: PortfolioSaveSnapshot = { assets: [asset, family], sellHistory: [], buyHistory: [], taxBook: { schema: 1, events: [], reports: [], balances: [], policies: [] }, watchlist: [],
  portfolioHistory: [], exchangeRates: { USD: 1500, JPY: 10 }, allocationTargets: { weights: {} },
  sellAlertDropRate: 10, categoryStore: DEFAULT_CATEGORY_STORE, actionQueue: [], turtlePositions: [],
  knowledgeBase: { version: 2, sources: [], claims: [], rules: [], journal: [], lastUpdated: '2026-10-01' },
  turtleSettings: DEFAULT_TURTLE_SETTINGS, valuationSettings: DEFAULT_VALUATION_SETTINGS };
const savedFamily = editedHoldingPolicyAssets(
  { ...snapshot, assets: [asset, { ...family, holdingPolicy: undefined }] },
  { assetId: family.id, owner: 'YUSEON', expectedQuantity: 5, mode: 'hold' },
  new Date('2026-11-28T00:00:00Z'), 'family-cycle',
);
assert(Array.isArray(savedFamily));
assert.equal(savedFamily[0], asset);
assert.equal(savedFamily[1].holdingPolicy?.cycleId, 'family-cycle');
let actions!: ReturnType<typeof useAssetActions>;
let commits = 0;
function CaptureActions() {
  actions = useAssetActions({ assets: snapshot.assets, exchangeRates: snapshot.exchangeRates, isSignedIn: true,
    getSnapshot: () => snapshot, commitPortfolioPatch: patch => { snapshot = mergeSaveSnapshot(snapshot, patch); commits++; },
    setError: () => {}, setSuccessMessage: () => {} });
  return null;
}
renderToStaticMarkup(createElement(CaptureActions));
assert.equal(commits, 0, '화면을 열거나 아무 행동 없이 기다려도 매도 원장에 변화가 없다');
assert.equal(hasDifferentTurtleFillCurrency('Upbit', Currency.USD), true);
assert.equal(hasDifferentTurtleFillCurrency('Bithumb', undefined), true);
assert.equal(hasDifferentTurtleFillCurrency('Upbit', Currency.KRW), false);
assert.equal(hasDifferentTurtleFillCurrency('NASDAQ', Currency.USD), false);
const legacyCoin = { ...asset, exchange: 'Upbit', currency: Currency.USD, purchasePrice: 80, purchaseExchangeRate: 1300 };
const quotedCoin = applyUpbitHoldingQuote(legacyCoin, { market: 'KRW-SYN', trade_price: 110000, prev_closing_price: 109500,
  signed_change_price: 500, signed_change_rate: 500 / 109500 });
assert.deepEqual([quotedCoin.priceOriginal, quotedCoin.currency, quotedCoin.purchasePrice, quotedCoin.purchaseExchangeRate],
  [110000, Currency.USD, 80, 1300], '원화 시세 갱신은 달러 매입원가를 보존');

const date = '2026-11-15';
for (const invalid of ['2099-01-01', '2025-02-30']) {
  assert.deepEqual(await actions.handleConfirmSell(asset.id, 5, 114, invalid), { ok: false, reason: 'invalid-fill' });
  assert.equal(commits, 0);
}
const partial = await actions.handleConfirmSell(asset.id, 2, 109, date, Currency.KRW, true);
assert.equal(partial.ok, true);
assert.equal(commits, 1);
assert.equal(snapshot.assets.find(a => a.id === asset.id)?.quantity, 3);
assert.deepEqual(snapshot.sellHistory.map(r => [r.sellDate, r.sellQuantity, r.sellPriceOriginal]), [[date, 2, 109]]);
assert.equal(snapshot.watchlist.length, 0);

const full = await actions.handleConfirmSell(asset.id, 3, 110, date, Currency.KRW, true);
assert.equal(full.ok, true);
assert.equal(commits, 2, '전량 체결과 감시 변경이 한 번의 커밋');
assert.equal(snapshot.watchlist.length, 0, '구 체크박스가 켜져도 영구 정리');
assert.deepEqual(snapshot.assets, [family]);
assert.equal(snapshot.sellHistory[1].closedHolding?.policy?.mode, 'exit-at-cost');

const retry = await actions.handleConfirmSell(asset.id, 3, 110, date, Currency.KRW, true);
assert.equal(retry.ok, false);
assert.equal(commits, 2);

const active: Asset = { ...asset, holdingPolicy: { mode: 'turtle-after-cost', armedOn: '2026-11-13', sellCostPct: 0 } };
snapshot = { ...snapshot, assets: [family, active] };
const turtle = await actions.handleConfirmSell(active.id, 5, 103, date, Currency.KRW, false);
assert.equal(turtle.ok, true);
assert.equal(commits, 3);
assert.deepEqual(snapshot.watchlist.map(w => [w.owner, w.turtleWatch?.soldAt, w.turtleWatch?.soldPriceOriginal]), [['WONJONG', date, 103]]);
assert.equal(snapshot.sellHistory[2].sellQuantity, 5);

const buy = await actions.handleConfirmBuyMore(family.id, 1, 112, date, () => ({ ok: false, reason: 'policy-blocked' }));
assert.deepEqual(buy, { ok: false, reason: 'policy-blocked' });
assert.equal(commits, 3, '불타기 검증 실패 시 매수 원장 쓰기 없음');
assert.equal(snapshot.buyHistory.length, 0);
assert.deepEqual(snapshot.assets, [family]);
const before = globalThis.fetch;
try {
  const custodian = { owner: 'WONJONG', broker: 'synthetic', account: 'one', method: 'FIFO' } as const;
  const overseas: Asset = { ...asset, currency: Currency.USD, exchange: 'NASDAQ', categoryId: 2,
    id: 'foreign', taxAccount: custodian, holdingPolicy: undefined };
  snapshot = { ...snapshot, assets: [overseas, { ...overseas, id: 'unknown', taxAccount: undefined }] };
  const unassigned = await actions.handleConfirmSell('unknown', 1, 150, '2024-01-02');
  assert.equal(unassigned.ok, false);
  const other = { ...custodian, owner: 'YUSEON' as const, account: 'two' };
  const evidence = { settlementDate: '2024-01-08', amountKRW: 120000, feeKRW: 0, taxKRW: 0, costsIncluded: false };
  globalThis.fetch = async () => new Response(JSON.stringify({ rate: 1200 }));
  const initial = await actions.handleAddAsset({ categoryId: 2, currency: Currency.USD, ticker: overseas.ticker, exchange: 'NASDAQ',
    owner: 'YUSEON', taxAccount: other, quantity: 1, purchasePrice: 100, purchaseDate: '2024-01-04', evidence }, overseas.id);
  assert(initial.ok);
  renderToStaticMarkup(createElement(CaptureActions));
  const beforeEdit = snapshot;
  await actions.handleUpdateAsset({ ...initial.asset, categoryId: 5 });
  const reclassified = snapshot.assets.find(a => a.id === initial.asset.id);
  assert(reclassified);
  assert.deepEqual(reclassified, { ...initial.asset, categoryId: 5, holdingPolicy: initial.asset.holdingPolicy });
  assert.equal(snapshot.taxBook, beforeEdit.taxBook);
  assert.equal(snapshot.buyHistory, beforeEdit.buyHistory);
  assert.equal(snapshot.sellHistory, beforeEdit.sellHistory);
  assert.equal(reviewStockTax(snapshot.taxBook, [], 'YUSEON', 2024, snapshot.exchangeRates, [reclassified]).planned, 1);
  assert.match(renderToStaticMarkup(createElement(StockTaxFields, { ...reclassified, bound: other, mode: 'fill' })), /name="settled"/);
  for (const change of [{ quantity: 2 }, { owner: 'WONJONG' as const }, { taxAccount: undefined }, { taxAccount: { ...other, account: 'three' } }]) {
    await actions.handleUpdateAsset({ ...reclassified, ...change });
  }
  assert.equal(commits, 5, '자산 구분만 저장하고 거래 원장의 수량·명의·계좌 변경은 차단');
  const extra = await actions.handleConfirmBuyMore(initial.asset.id, 1, 200, '2024-01-05', undefined,
    { ...evidence, amountKRW: 300000, settlementDate: '2024-01-09' });
  assert(extra.ok);
  const sold = await actions.handleConfirmSell(initial.asset.id, 1, 180, '2024-01-08', Currency.USD, false,
    { ...evidence, amountKRW: 250000, feeKRW: 50, settlementDate: '2024-01-10' });
  assert(sold.ok);
  const reloaded = parsePortfolioPayload(encodePortfolio(JSON.stringify(snapshot)));
  assert.equal(reloaded.buyHistory.length, 2);
  assert.equal(reloaded.taxBook.events.length, 3);
  assert.equal(reloaded.taxBook.calculated?.sales[0].netKRW, 129950);
  assert.equal(reloaded.taxBook.calculated?.lots[1].remainingKRW, 300000);
  assert.equal(reloaded.assets.find(a => a.id === overseas.id)?.quantity, 5);
  assert.equal(reviewStockTax(reloaded.taxBook, reloaded.sellHistory, 'WONJONG', 2024, snapshot.exchangeRates).ledger, null);
  assert.equal(reviewStockTax(reloaded.taxBook, reloaded.sellHistory, 'YUSEON', 2024, snapshot.exchangeRates).ledger?.netKRW, 129950);
  assert.equal(commits, 7);

  const etf: Asset = { ...asset, ticker: '570A', exchange: 'TSE (도쿄)', currency: Currency.JPY, categoryId: 4, quantity: 5360 };
  for (const taxAccount of [undefined, custodian, { ...custodian, broker: '' }]) {
    const holding = { ...etf, taxAccount };
    snapshot = { ...snapshot, assets: [holding] };
    renderToStaticMarkup(createElement(CaptureActions));
    const fields = renderToStaticMarkup(createElement(StockTaxFields, { ...holding, bound: taxAccount, mode: 'edit' }));
    assert.doesNotMatch(fields, /name="tax(Broker|Account|Owner)"/);
    if (!taxAccount) {
      await actions.handleUpdateAsset({ ...holding, taxAccount: { ...custodian, broker: '' } });
      assert.equal(snapshot.assets[0], holding, '새로 지정한 불완전한 계좌는 저장하지 않는다');
    }
    await actions.handleUpdateAsset({ ...holding, categoryId: 6 });
    assert.deepEqual(snapshot.assets, [{ ...holding, categoryId: 6 }], '계좌 정보가 없거나 불완전해도 570A 자산 구분만 변경');
  }
  assert.equal(commits, 10);
} finally {
  globalThis.fetch = before;
}
process.stdout.write('실제 체결 훅의 미체결·부분·전량·재시도·계정·감시·불타기 원자성 통과\n');
