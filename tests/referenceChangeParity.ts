import assert from 'node:assert/strict';
import { Currency, type Asset } from '../types';
import type { ReferenceChange } from '../types/referenceChange';
import { computeAssetMetrics } from '../utils/portfolioMetrics';
import { buildPortfolioOwnerGroups } from '../utils/portfolioOwnerGroups';
import { calculateReferenceChange, compareReferenceChanges, findReferenceClose, referenceDateFromDays } from '../utils/referenceChange';

const seoulMidnight = new Date('2026-12-02T15:00:00Z');
assert.equal(referenceDateFromDays('7', seoulMidnight), '2026-11-26');
assert.equal(referenceDateFromDays(' 01 ', seoulMidnight), '2026-12-02');
assert.equal(referenceDateFromDays('1', new Date('2026-12-02T14:59:59Z')), '2026-12-01');
assert.equal(referenceDateFromDays('1', new Date('2024-03-01T00:00:00Z')), '2024-02-29');
for (const input of ['', '0', '-7', '1.5', '1e2', '2026-12-03', '9999999999999999']) {
  assert.equal(referenceDateFromDays(input, seoulMidnight), null, input);
}

const now = new Date('2026-12-03T07:30:00Z');
const closes = {
  '2026-12-02': 100,
  '2026-12-03': 106,
  '2026-11-27': 94,
  '2026-11-28': Number.NaN,
  '2026-11-29': 0,
};
const priorClose = { date: '2026-12-02', price: 100 };
assert.deepEqual(findReferenceClose(closes, '2026-11-29', 'KR', now), { date: '2026-11-27', price: 94 });
assert.deepEqual(findReferenceClose(closes, '2026-12-03', 'KR', now), { date: '2026-12-03', price: 106 });
assert.deepEqual(findReferenceClose(closes, '2026-12-03', 'US', now), priorClose);
assert.deepEqual(findReferenceClose(closes, '2026-12-03', 'CRYPTO', now), priorClose);
assert.equal(findReferenceClose(closes, '2026-11-26', 'KR', now), undefined);

const gained = calculateReferenceChange(priorClose, 108);
const lost = calculateReferenceChange(priorClose, 96);
const unchanged = calculateReferenceChange(priorClose, 100);
assert.deepEqual(gained, { date: '2026-12-02', percent: 8 });
assert.deepEqual(lost, { date: '2026-12-02', percent: -4 });
assert.deepEqual(unchanged, { date: '2026-12-02', percent: 0 });
assert.equal(calculateReferenceChange(priorClose, 108, '2026-12-01'), undefined);
assert.equal(calculateReferenceChange(priorClose, 0), undefined);
assert.equal(calculateReferenceChange(priorClose, Number.POSITIVE_INFINITY), undefined);

const base: Asset = {
  id: 'one', name: 'Example', ticker: 'ETF', exchange: 'AMEX', owner: 'WONJONG',
  categoryId: 2, currency: Currency.USD, quantity: 1, currentPrice: 108, priceOriginal: 108,
  purchasePrice: 90, highestPrice: 108, purchaseExchangeRate: 1300, purchaseDate: '2026-11-10',
};
const holding = (asset: Asset, referenceChange?: ReferenceChange) => ({
  ...computeAssetMetrics(asset, { USD: 1400, JPY: 9 }, 200000, { plBasis: 'krw' }),
  referenceChange,
});
const first = holding(base, gained);
const second = holding({ ...base, id: 'two', owner: 'YUSEON' }, gained);
const lower = holding({ ...base, id: 'lower', ticker: 'LOW' }, lost);
const flat = holding({ ...base, id: 'flat', ticker: 'FLAT' }, unchanged);
const missing = holding({ ...base, id: 'missing', ticker: 'MISSING' });
const holdings = [missing, lower, second, flat, first];
for (const direction of ['ascending', 'descending'] as const) {
  const sorted = [...holdings].sort((a, b) => compareReferenceChanges(a.referenceChange, b.referenceChange, direction));
  const expected = direction === 'ascending' ? ['LOW', 'FLAT', 'ETF', 'MISSING'] : ['ETF', 'FLAT', 'LOW', 'MISSING'];
  assert.deepEqual(buildPortfolioOwnerGroups(sorted, 'ALL', { key: 'referenceChange', direction })
    .map(group => group.holdings[0].ticker), expected);
  assert.deepEqual(buildPortfolioOwnerGroups(sorted.filter(a => a.owner === 'WONJONG'), 'WONJONG', { key: 'referenceChange', direction })
    .map(group => group.holdings[0].ticker), expected);
}
const differentQuote = holding({ ...base, id: 'two', owner: 'YUSEON' }, lost);
const groups = buildPortfolioOwnerGroups([first, differentQuote, lower], 'ALL', { key: 'referenceChange', direction: 'descending' });
assert.deepEqual(groups.map(group => group.holdings[0].ticker), ['LOW', 'ETF']);
assert.equal(groups[1].referenceChange, undefined);
