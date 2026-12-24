import { parsePortfolioPayload } from './parsePortfolioPayload';
import { decodePortfolio, encodePortfolio } from './portfolioCodec';
import { mergeSellRecords } from './sellRecords';
import { replayTax } from './stockLedger';
import { openTotals, requireValue } from './stockAmounts';
import { reviewComparisons } from './statementComparison';
import { comparisonKey, emptyTaxBook, evidenceKey, normalizeTaxBook, reportAmounts } from './taxBook';
import type { SellRecord } from '../types';
import type { TaxBook } from '../types/stockTax';

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return JSON.stringify(Object.entries(value)
    .sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonical(v)]));
  return JSON.stringify(value);
}
function append<T>(previous: T[], changes: T[], key: (v: T) => string): T[] {
  const map = new Map(previous.map(v => [key(v), v]));
  for (const item of changes) {
    const id = key(item);
    const old = map.get(id);
    requireValue(!old || canonical(old) === canonical(item), '같은 ID의 내용이 다릅니다. 새 버전 또는 정정 행이 필요합니다.');
    if (!old) map.set(id, item);
  }
  return [...map.values()];
}
export function mergeEvidence(base: TaxBook, add: TaxBook) {
  const comparisons = append(base.comparisons ?? [], add.comparisons ?? [], comparisonKey);
  return normalizeTaxBook({
    ...base, ...(comparisons.length ? { comparisons } : {}),
    events: append(base.events, add.events, e => e.id),
    reports: append(base.reports, add.reports, evidenceKey),
    balances: append(base.balances, add.balances, evidenceKey),
    policies: append(base.policies, add.policies, p => String(p.year)),
  });
}

export function recoveryChoices(evidence: TaxBook) {
  const choices = [
    ...evidence.events.map(e => ({ key: 'event/' + e.id, item: e })),
    ...evidence.reports.map(r => ({ key: 'report/' + evidenceKey(r), item: r })),
    ...evidence.balances.map(b => ({ key: 'balance/' + evidenceKey(b), item: b })),
    ...evidence.policies.map(p => ({ key: 'policy/' + p.year, item: p })),
    ...(evidence.comparisons ?? []).map(c => ({ key: 'comparison/' + comparisonKey(c), item: c })),
  ];
  requireValue(new Set(choices.map(c => c.key)).size === choices.length, '선택 목록 중복');
  return choices;
}
export function selectEvidence(evidence: TaxBook, indices: number[]): TaxBook {
  const choices = recoveryChoices(evidence);
  const selected = new Set(indices.map(i => {
    requireValue(Number.isInteger(i) && i >= 1 && choices[i - 1], '선택 번호 확인 필요');
    return choices[i - 1].item;
  }));
  return {
    schema: 1, events: evidence.events.filter(item => selected.has(item)),
    reports: evidence.reports.filter(item => selected.has(item)),
    balances: evidence.balances.filter(item => selected.has(item)),
    policies: evidence.policies.filter(item => selected.has(item)),
    comparisons: evidence.comparisons?.filter(item => selected.has(item)),
  };
}
export function readEvidence(raw: string): TaxBook {
  const data = JSON.parse(raw.replace(/^\uFEFF/, ''));
  requireValue(data?.schema === 1, '버전 1 세무 증빙 파일이 필요합니다.');
  const evidence: TaxBook = { ...emptyTaxBook(), ...data };
  recoveryChoices(evidence);
  return evidence;
}

/** A review queue only. Currency alone never determines taxable income or the taxpayer. */
export function unmatchedCurrencySales(sales: SellRecord[], book: TaxBook) {
  const calculated = new Set(book.calculated?.sales.map(s => s.trade.recordId).filter(Boolean));
  return sales.filter(s => {
    const currency = s.originalCurrency ?? s.settlementCurrency;
    return currency && currency !== 'KRW' && !calculated.has(s.id);
  }).length;
}

export function previewComparisons(snapshot: Pick<import('../types/portfolioSave').PortfolioSaveSnapshot,
  'assets' | 'sellHistory' | 'buyHistory' | 'taxBook'>, additions: TaxBook) {
  requireValue(additions.comparisons?.length && !additions.events.length && !additions.reports.length &&
    !additions.balances.length && !additions.policies.length, '비교 명세만 선택하세요.');
  const { assets, sellHistory, buyHistory, taxBook } = snapshot;
  return previewRecovery(JSON.stringify({ assets, sellHistory, buyHistory, taxBook }), additions);
}

export function previewRecovery(original: string, additions: TaxBook) {
  const json = decodePortfolio(original);
  const raw = JSON.parse(json);
  requireValue(Array.isArray(raw?.assets) && ['buyHistory', 'sellHistory', 'portfolioHistory'].every(k =>
    raw[k] === undefined || Array.isArray(raw[k])), '포트폴리오 구조 오류');
  const parsed = parsePortfolioPayload(json);
  const records = mergeSellRecords(parsed.sellHistory, parsed.assets);
  requireValue(new Set(parsed.assets.map(a => a.id)).size === parsed.assets.length, '자산 ID 중복');
  const taxBook = mergeEvidence(parsed.taxBook, additions);
  if (additions.comparisons?.length) {
    const ids = new Set(additions.comparisons.flatMap(c => c.rows.map(r => r.recordId)));
    const selected = parsed.sellHistory.filter(r => ids.has(r.id));
    requireValue(selected.every(r => !r.owner && !r.taxAccount) && selected.length === ids.size && new Set(selected.map(r => r.id)).size === ids.size,
      '미분류 매도 내역 누락·중복 또는 명의 지정됨');
    reviewComparisons({ ...taxBook, comparisons: additions.comparisons }, selected, true);
  }
  for (const report of taxBook.reports) {
    for (const id of report.comparedIds ?? []) {
      const row = records.find(x => x.id === id);
      requireValue(row && (!row.owner || row.owner === report.owner) && (!row.taxAccount ||
        (row.taxAccount.broker === report.broker && (report.account === '*' || report.account === row.taxAccount.account))),
        '매도 비교 범위 확인 필요');
    }
  }
  for (const e of taxBook.events) {
    if (!e.recordId || e.kind === 'cancel') continue;
    const row = e.kind === 'sell' ? records.find(x => x.id === e.recordId) : parsed.buyHistory.find(x => x.id === e.recordId);
    requireValue(row && row.ticker === e.ticker && (!row.owner || row.owner === e.owner) &&
      (!row.taxAccount || (row.taxAccount.broker === e.broker && row.taxAccount.account === e.account)), '원천 거래 연결 오류');
  }
  const describe = (book: TaxBook) => {
    const replay = replayTax(book.events);
    return {
      unmatchedCurrencySales: unmatchedCurrencySales(parsed.sellHistory, book),
      events: book.events.length, reports: book.reports.length, balances: book.balances.length, policies: book.policies.length,
      comparisons: reviewComparisons(book, records).map(c => ({ key: c.key, archived: c.archived,
        net: c.net, pending: c.result?.pending, legacy: c.result?.total.legacyNetKRW, example: c.result?.example?.taxKRW })),
      open: replay.lots.filter(l => l.remaining !== '0'), sales: replay.sales, issues: replay.issues,
      reportsByVersion: book.reports.map(r => ({ scope: evidenceKey(r), ...reportAmounts(r) })),
      holdingsByVersion: book.balances.map(b => ({ scope: evidenceKey(b),
        positions: b.positions.map(p => ({ ticker: p.ticker, ...openTotals(p) })) })),
    };
  };
  const changed = canonical(parsed.taxBook) !== canonical(taxBook);
  if (!changed) return { content: original, before: describe(parsed.taxBook), after: describe(taxBook), changed, taxBook };
  // Keep every existing JSON token, including unknown fields and large numbers, on first import.
  const end = json.lastIndexOf('}');
  const output = raw.taxBook === undefined
    ? json.slice(0, end) + ',"taxBook":' + JSON.stringify(taxBook) + json.slice(end)
    : JSON.stringify({ ...raw, taxBook });
  const content = encodePortfolio(output, json !== original.replace(/^\uFEFF/, ''));
  requireValue(decodePortfolio(content) === output && canonical(parsePortfolioPayload(content).taxBook) === canonical(taxBook), '변환 검증 실패');
  return { content, before: describe(parsed.taxBook), after: describe(taxBook),
    changed, taxBook };
}
