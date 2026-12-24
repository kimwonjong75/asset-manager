import assert from 'node:assert/strict';
import { Currency, type Asset, type SellRecord } from '../types';
import type { AnnualPolicy, BrokerReport, CorporateAction, StockTrade, TaxEvent } from '../types/stockTax';
import { buildBuyMoreMutation } from '../utils/assetMutations';
import { amounts, annualTax, compareSales, decimal, simulateFIFO, won } from '../utils/stockAmounts';
import { replayTax } from '../utils/stockLedger';
import { applicableReports, emptyTaxBook, normalizeTaxBook } from '../utils/taxBook';
import { koreanYear, reviewStockTax } from '../utils/taxReview';
import { csvNumber, readTradeCsv, sellCsv } from '../utils/tradeCsv';
import { mergeSellRecords } from '../utils/sellRecords';
import { computeSoldRecordPL } from '../utils/portfolioMetrics';
import { fetchHistoricalExchangeRate } from '../services/priceService';

const sec = { owner: 'WONJONG', broker: 'Synthetic', account: 'primary', method: 'FIFO',
  market: 'SYN', ticker: 'XYZ', currency: 'USD' } as const;
const trade = (id: string, kind: 'buy' | 'sell', quantity: string, amountKRW: number, seq: number, extra: Partial<StockTrade> = {}): StockTrade =>
  ({ ...sec, id, kind, quantity, amountKRW, source: 'fixture', sourceRow: id, sequence: seq,
    tradeDate: '2024-01-03', settlementDate: '2024-01-05', feeKRW: 0, taxKRW: 0, costsIncluded: false, ...extra });
const rates = { USD: 1500, JPY: 10 };
const policy: AnnualPolicy = { year: 2024, ratePct: 22, annualDeductionKRW: 2500000, rounding: 'floor', condition: 'ordinary' };
const asset: Asset = { ...sec, taxAccount: sec, id: 'stock', categoryId: 2, currency: Currency.USD, name: 'Synthetic',
  exchange: sec.market, quantity: 1, purchasePrice: 100, purchaseExchangeRate: 1000, purchaseDate: '2023-12-01',
  priceOriginal: 100, currentPrice: 100, highestPrice: 102 };
const { updatedAsset: mixed } = buildBuyMoreMutation({ asset, assets: [asset], buyQuantity: 1, buyDate: '2024-01-01', buyPrice: 200, buyExchangeRate: 1500 });
assert.equal(mixed.purchasePrice * mixed.quantity * (mixed.purchaseExchangeRate ?? 0), 400000);
const row: SellRecord = { id: 'orphan', assetId: asset.id, name: 'X', ticker: sec.ticker, sellQuantity: 1,
  sellDate: '2024-01-06', sellPrice: 70000, categoryId: 2 };
assert.equal(computeSoldRecordPL(row, asset, rates, 'krw').hasCostBasis, false);
assert.deepEqual(computeSoldRecordPL(row, mixed, rates, 'krw'), computeSoldRecordPL(row, undefined, rates, 'krw'));
assert.equal(mergeSellRecords([row, row], [{ ...asset, sellTransactions: [row, { ...row, id: 'genuine' }] }]).length, 2);

const buy = trade('buy', 'buy', '3', 100, 1);
const sell = trade('sell', 'sell', '1', 100, 2);
const again = trade('again', 'buy', '3', 900, 5);
const other = trade('other', 'buy', '3', 401, 1, { owner: 'YUSEON' });
const events = [again, other, buy, sell, trade('s2', 'sell', '1', 101, 3), trade('s3', 'sell', '1', 102, 4)];
const done = replayTax(events);
assert.deepEqual(done.issues, []);
assert.deepEqual(done.sales.map(s => s.basisKRW), [33, 34, 33]);
assert.equal(done.lots.find(l => l.id === 'other')?.remainingKRW, 401);
assert.equal(done.lots.find(l => l.id === 'again')?.remainingKRW, 900);
assert.equal(done.lots.find(l => l.id === 'buy')?.remaining, '0');
assert.equal(replayTax([buy, { ...sell, account: 'other' }]).issues.length, 1);
const conflict = replayTax([buy, { ...sell, method: 'unverified' }]);
assert.equal(conflict.issues.length, 2, '계좌 계산 방식이 충돌하면 매수와 매도 양쪽 미결');
assert.equal(conflict.sales.length, 0);
assert.equal(replayTax([{ ...buy, method: 'unverified' }]).issues.length, 1);
assert.equal(replayTax([buy, { ...sell, sequence: undefined }]).sales.length, 0);
assert.equal(replayTax([buy, { ...sell, quantity: '4' }]).lots[0].remainingKRW, 100);
assert.throws(() => replayTax([buy, buy]));
assert.throws(() => replayTax([buy, { ...buy, id: 'different' }]));
assert.equal(replayTax([buy, { ...buy, sequence: 2, sourceRow: 'b2', id: 'b2' }]).lots.length, 2);
assert.equal(replayTax([{ ...buy, kind: 'transferIn', amountKRW: undefined }]).issues.length, 1);
const jpy = { ...buy, currency: 'JPY', amountKRW: undefined, foreignTotal: '500',
  fx: { date: '2024-01-05', source: 'statement', rate: '920', unit: 100 as const } };
assert.equal(replayTax([jpy]).lots[0].basisKRW, 4600);
assert.equal(replayTax([{ ...jpy, amountKRW: 4599 }]).lots[0].basisKRW, 4599);
assert.equal(replayTax([{ ...jpy, fx: undefined }]).lots.length, 0);
assert.equal(replayTax([{ ...jpy, fx: { ...jpy.fx, date: buy.tradeDate } }]).lots.length, 0);
const costly = replayTax([{ ...buy, feeKRW: 5, costsIncluded: true }, { ...sell, quantity: '3', amountKRW: 300, taxKRW: 2, feeKRW: 3 }]);
assert.equal(costly.sales[0].netKRW, 195);
assert.equal(replayTax([{ ...buy, feeKRW: 5 }, { ...sell, quantity: '3', feeKRW: 5, costsIncluded: true }]).sales[0].netKRW, -5);
const correction = trade('c', 'buy', '3', 210, 1, { replaces: 'buy', tradeDate: '2024-01-01' });
assert.equal(replayTax([buy, sell, correction]).sales[0].basisKRW, 70);
const action = (id: string, kind: CorporateAction['kind'], extra: Partial<CorporateAction>): CorporateAction =>
  ({ ...sec, id, source: 'notice', sourceRow: id, kind, sequence: 2, tradeDate: buy.tradeDate, ...extra });
assert.equal(replayTax([buy, sell, action('void', 'cancel', { replaces: 'sell' })]).lots[0].remaining, '3');
const split = action('split', 'split', { ratio: '10' });
const transfer = action('transfer', 'transfer', { sequence: 3, destination: { ...sec, account: 'second' }, quantity: '6', lotId: buy.id });
assert.deepEqual(replayTax([buy, split, transfer]).lots.map(l => [l.remaining, l.remainingKRW]), [['24',80],['6',20]]);
const spin = action('spin', 'spinoff', { destination: { ...sec, ticker: 'XYZ2' }, lotId: buy.id, quantity: '1', movedBasisKRW: 40 });
assert.deepEqual(replayTax([buy, spin]).lots.map(l => l.remainingKRW), [60,40]);
assert.equal(replayTax([buy, action('rename','rename',{ destination: { ...sec, ticker: 'NEW' } })]).lots[0].ticker, 'NEW');

const report = (broker: string, account: string, proceedsKRW: number): BrokerReport => ({
  owner: sec.owner, broker, account, year: 2024, asOf: '2024-11-01', version: 1, status: 'provisional', rows: [],
  totals: { proceedsKRW, feeKRW: 0, basisKRW: 0 },
});
const root = report(sec.broker, '*', 4000000);
const notices: BrokerReport[] = [report(sec.broker,'primary',5000000), { ...root, version: 2 },
  { ...root, status: 'final' }, report('two','a',600000), report('two','b',400003), { ...root, owner: 'YUSEON' }];
assert.deepEqual(applicableReports(notices).map(r => r.status), ['final','provisional','provisional','provisional']);
const book = normalizeTaxBook({ ...emptyTaxBook(), events, reports: notices, policies: [policy] });
const compared = reviewStockTax({ ...emptyTaxBook(), reports: [{ ...root, comparedIds: [row.id] }] },
  [{ ...row, originalPurchasePrice: 100, originalPurchaseExchangeRate: 500, originalCurrency: Currency.USD }],
  sec.owner, 2024, rates);
assert.deepEqual(compared.covered[0].effects, { sale: 3930000, basis: 50000, fee: -0, delta: 3980000 });
const review = reviewStockTax(book, [], sec.owner, 2024, rates);
assert.equal(review.total?.netKRW, 5000003);
assert.equal(reviewStockTax({ ...book, reports: [] }, [], sec.owner, 2024, rates, [], undefined, 1).taxable, null);
assert.throws(() => normalizeTaxBook({ ...emptyTaxBook(), reports: [
  { ...root, comparedIds: ['same'] }, { ...root, broker: 'second', comparedIds: ['same'] },
] }));
assert.equal(review.taxable?.taxKRW, 550000);
assert.equal(reviewStockTax(book, [], 'YUSEON', 2024, rates).taxable?.taxKRW, 330000);
assert.equal(reviewStockTax(emptyTaxBook(), [row], sec.owner, 2024, rates, [], policy).taxable, null);
assert.equal(reviewStockTax({ ...book, events: [...events, trade('late','sell','1',300,6,{tradeDate:'2024-12-03',settlementDate:'2024-12-05'})] },
  [], sec.owner, 2024, rates).stale, true);
const dec: TaxEvent[] = [buy, { ...sell, tradeDate: '2024-12-31', settlementDate: '2025-01-03' }];
assert.equal(reviewStockTax({ ...emptyTaxBook(), events: dec }, [], sec.owner, 2024, rates).ledger, null);
assert.equal(reviewStockTax({ ...emptyTaxBook(), events: dec }, [], sec.owner, 2025, rates).ledger?.netKRW, 67);
assert.equal(koreanYear(new Date('2024-12-31T15:00:00Z')), 2025);
assert.equal(annualTax(policy, 2024, 2500100, [decimal('-0.4'),decimal('-0.4')]).changeKRW, -1);
assert.throws(() => annualTax(policy, 2025, 100));
assert.equal(won(decimal('-0.5')), -1);
const p = { ticker: 'S', currency: 'USD', quantity: 3, fxUnit: 1, price: 1, totalForeign: 9.001, displayKRW: 10,
  lots: [1,2,3].map(line => ({ line, qty: 1, date: '2024-01-02', foreign: 3, shownFX: 1000, costKRW: line === 3 ? 9000 : 3000 })) };
assert.equal(won(simulateFIFO(p, 2, 1000).net), -4000);
assert.equal(won(simulateFIFO(p, 3, 1000).basis), 15000);
assert.throws(() => simulateFIFO(p, 4, 1000));
const comparison = { quantity: 1, legacy: { soldUnit: 2.3, soldFxPerUnit: 1, averageUnit: 1, basisFxPerUnit: 1 },
  broker: { proceedsKRW: 4, basisKRW: 2, feeKRW: 1 } };
assert.equal(compareSales([comparison, comparison]).legacyNetKRW, 3);
assert.throws(() => amounts({ ...comparison.broker, ...{ netKRW: 2 } }));
assert.deepEqual(readTradeCsv('\uFEFFa,b,c,d\r\n"1,000","+20 USD",,"a""b"'), [['a','b','c','d'],['1,000','+20 USD','','a"b']]);
assert.equal(csvNumber('-1,234.05 USD','USD'), -1234.05);
assert.ok(Number.isNaN(csvNumber('9 USD','JPY')));
assert.throws(() => readTradeCsv('"broken'));
const csv = sellCsv([{ ...row, name: 'A,"B"', hasCostBasis: false, sellTotalKRW: 30, purchaseKRW: 30, realized: 0, returnPct: 0 }]);
assert.deepEqual(readTradeCsv(csv)[1].slice(5), ['', '', '', 'orphan', '원가 미확인']);
const originalFetch = globalThis.fetch;
try {
  globalThis.fetch = async () => { throw new Error('offline'); };
  await assert.rejects(fetchHistoricalExchangeRate('2024-01-06', Currency.USD, Currency.KRW));
  globalThis.fetch = async () => new Response(JSON.stringify({ rate: 1 }));
  await assert.rejects(fetchHistoricalExchangeRate('2024-01-06', Currency.USD, Currency.KRW));
  globalThis.fetch = async () => new Response(JSON.stringify({ rate: 1345 }));
  assert.equal(await fetchHistoricalExchangeRate('2024-01-06', Currency.USD, Currency.KRW), 1345);
} finally { globalThis.fetch = originalFetch; }
process.stdout.write('PASS stock ledger, allocation, settlement, corrections, reports, FX and CSV\n');
