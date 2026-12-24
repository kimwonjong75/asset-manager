import assert from 'node:assert/strict';
import { Currency, type SellRecord } from '../types';
import { DEFAULT_CATEGORY_STORE } from '../types/category';
import { DEFAULT_TURTLE_SETTINGS } from '../types/turtle';
import { DEFAULT_VALUATION_SETTINGS } from '../types/valuation';
import { mergeSaveSnapshot, type PortfolioSaveSnapshot } from '../types/portfolioSave';
import type { StatementComparison } from '../types/stockTax';
import { emptyTaxBook } from '../utils/taxBook';
import { localPortfolioPatch } from '../utils/localPortfolio';
import { portfolioFile, parsePortfolioPayload } from '../utils/parsePortfolioPayload';
import { decodePortfolio, encodePortfolio } from '../utils/portfolioCodec';
import { reviewComparisons } from '../utils/statementComparison';
import { isForeignStock } from '../utils/stockLedger';
import { previewRecovery, readEvidence, selectEvidence } from '../utils/taxRecovery';
import { reviewStockTax } from '../utils/taxReview';

const record: SellRecord = { id: 'r', assetId: 'old', name: 'Demo', ticker: 'DEMO', categoryId: 7,
  sellDate: '2025-05-01', sellQuantity: 3, sellPrice: 30000, sellPriceOriginal: 30, sellExchangeRate: 1000,
  originalPurchasePrice: 20, originalPurchaseExchangeRate: 900, originalCurrency: Currency.USD };
const statement: StatementComparison = { broker: 'Demo', source: 'test', year: 2025, status: 'provisional',
  scope: 'all', version: 1, asOf: '2025-05-10', rows: [{ ticker: record.ticker, currency: 'USD', quantity: 3,
    sellDate: record.sellDate, recordId: record.id, proceedsKRW: 93000, basisKRW: 43000, feeKRW: 3 }],
  example: { year: 2025, annualDeductionKRW: 0, ratePct: 10, rounding: 'floor', condition: 'ordinary' } };
const evidence = (s = statement) => readEvidence(JSON.stringify({ schema: 1, comparisons: [s] }));
const other = { ...record, id: 'other', owner: 'YUSEON' as const };
const original = { assets: [], sellHistory: [record, other], custom: { values: [1, false, null] },
  tableLayout: { columns: [], future: 42 }, portfolioHistory: [{ date: '2024-12-31' }] };
const raw = encodePortfolio(JSON.stringify(original));
assert.equal(previewRecovery(raw, emptyTaxBook()).content, raw);
assert.equal(previewRecovery(raw, selectEvidence(evidence(), [])).changed, false);
const first = previewRecovery(raw, selectEvidence(evidence(), [1]));
assert.equal(first.changed, true);
assert.equal(first.before.unmatchedCurrencySales, 2);
assert.equal(first.after.unmatchedCurrencySales, 2);
const { taxBook, ...rest } = JSON.parse(decodePortfolio(first.content));
assert.deepEqual(rest, original);
assert.deepEqual(taxBook, { ...emptyTaxBook(), comparisons: [statement] });
assert.equal(previewRecovery(first.content, evidence()).content, first.content);
assert.equal(previewRecovery(first.content, evidence()).changed, false);
const summary = first.after.comparisons[0];
assert.deepEqual([summary.pending, summary.net, summary.legacy, summary.example], [1, 49997, 36000, 4999]);
assert.equal(reviewComparisons(first.taxBook, [])[0].result, null);
for (const owner of ['WONJONG','YUSEON'] as const) {
  const r = reviewStockTax(first.taxBook, original.sellHistory, owner, 2025, { USD: 1500, JPY: 10 });
  assert.equal(r.taxable, null);
  assert.equal(r.total, null);
  assert.equal(r.unresolved, 1);
}
const latest = previewRecovery(first.content, evidence({ ...statement, version: 2 }));
assert.deepEqual(latest.after.comparisons.map(c => c.archived), [false, true]);
assert.throws(() => previewRecovery(first.content, evidence({ ...statement, source: 'clash' })));
for (const wrong of [{ recordId: other.id }, { ticker: 'OTHER' }, { sellDate: '2025-05-02' },
  { quantity: 4 }, { netKRW: 1 }, { currency: 'JPY' }, { owner: 'WONJONG' }]) {
  assert.throws(() => previewRecovery(raw, evidence({ ...statement, rows: [{ ...statement.rows[0], ...wrong }] })));
}
assert.throws(() => previewRecovery(JSON.stringify({ assets: [], sellHistory: [record, record] }), evidence()));
assert.throws(() => previewRecovery(JSON.stringify({ assets: [], sellHistory: [{ ...record, originalPurchasePrice: null }] }), evidence()));
assert.equal(isForeignStock(7, 'NYSE Arca'), true);
assert.equal(isForeignStock(6, 'NASDAQ'), true);
assert.equal(isForeignStock(7, 'COMEX'), false);
assert.equal(isForeignStock(6, '미국 국채'), false);
assert.equal(isForeignStock(7, 'KRX 금시장'), false);

const current: PortfolioSaveSnapshot = {
  assets: [], sellHistory: [], buyHistory: [], portfolioHistory: [], watchlist: [], taxBook: emptyTaxBook(),
  actionQueue: [], turtlePositions: [], categoryStore: DEFAULT_CATEGORY_STORE, exchangeRates: { USD: 1, JPY: 1 },
  knowledgeBase: { rules: [] } as unknown as PortfolioSaveSnapshot['knowledgeBase'],
  allocationTargets: { weights: {} }, sellAlertDropRate: 15, turtleSettings: DEFAULT_TURTLE_SETTINGS,
  valuationSettings: DEFAULT_VALUATION_SETTINGS,
};
const imported = mergeSaveSnapshot(current, localPortfolioPatch(first.content, current));
const changed = mergeSaveSnapshot(imported, { sellAlertDropRate: 0 });
const out = JSON.parse(JSON.stringify(portfolioFile(changed)));
assert.deepEqual(out.custom, original.custom);
assert.deepEqual(out.tableLayout, original.tableLayout);
assert.equal(out.sellAlertDropRate, 0);
assert.deepEqual(out.sellHistory, original.sellHistory);
assert.deepEqual(parsePortfolioPayload(JSON.stringify(out)).taxBook, first.taxBook);
assert.throws(() => localPortfolioPatch(raw, imported));
assert.throws(() => localPortfolioPatch(JSON.stringify({ ...out, sellHistory: [] }), imported));
const prior = { ...current, sellHistory: [other] };
assert.deepEqual(localPortfolioPatch('[]', prior).sellHistory, [other]);
assert.throws(() => localPortfolioPatch('{"assets":[],"sellHistory":false}', current));
const ext = { ...original, taxBook: { ...emptyTaxBook(), extra: { forward: true } } };
const preserved = previewRecovery(JSON.stringify(ext), evidence());
assert.deepEqual(JSON.parse(preserved.content).taxBook.extra, ext.taxBook.extra);
process.stdout.write('PASS isolated statement, no duplicate, independent taxpayer, full local JSON round trip\n');
