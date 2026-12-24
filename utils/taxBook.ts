import type { BrokerReport, ReportScope, StatementComparison, TaxBook, TaxEvent } from '../types/stockTax';
import { ALL_OWNERS } from '../types/owner';
import { amounts, annualTax, day, openTotals, positive, requireValue, sumAmounts } from './stockAmounts';
import { accountKey, activeEvents, replayTax, validAccount } from './stockLedger';

export const emptyTaxBook = (): TaxBook => ({ schema: 1, events: [], reports: [], balances: [], policies: [] });

export function reportAmounts(r: Pick<BrokerReport, 'rows' | 'totals'>) {
  requireValue(Array.isArray(r.rows) && (r.rows.length || r.totals), '빈 명세');
  const symbols = new Set<string>();
  for (const row of r.rows) {
    requireValue(row.ticker?.trim() && !symbols.has(row.ticker), '누계 종목 중복');
    symbols.add(row.ticker);
    positive(row.quantity);
  }
  const total = r.totals ? amounts(r.totals) : sumAmounts(r.rows);
  if (r.rows.length) requireValue(JSON.stringify(total) === JSON.stringify(sumAmounts(r.rows)), '증권사 합계 불일치');
  return total;
}
export function evidenceKey(item: ReportScope) {
  return JSON.stringify([item.owner, item.broker, item.account, 'year' in item ? item.year : null,
    'status' in item ? item.status : null, item.asOf, item.version]);
}
export function comparisonKey(r: StatementComparison) {
  return JSON.stringify([r.broker, r.scope, r.year, r.asOf, r.version]);
}
function validateComparison(r: StatementComparison) {
  requireValue(r.status === 'provisional' && r.scope === 'all' && !('owner' in r) && !('account' in r) &&
    r.broker?.trim() && r.broker.trim() === r.broker && r.source?.trim() && day(r.asOf) &&
    Number.isSafeInteger(r.version) && r.version > 0 && Number.isInteger(r.year) &&
    r.year > 0 && r.year <= Number(r.asOf.slice(0,4)) && Array.isArray(r.rows) && r.rows.length,
    '미확인 비교 명세 형식 오류');
  const ids = new Set<string>();
  for (const row of r.rows) {
    requireValue(row.recordId?.trim() && !ids.has(row.recordId) && day(row.sellDate) && row.sellDate <= r.asOf &&
      row.currency?.trim() && row.currency !== 'KRW' && typeof row.quantity === 'number' &&
      !('owner' in row) && !('account' in row), '비교 매도 키·날짜·통화 오류');
    ids.add(row.recordId);
  }
  const total = reportAmounts(r);
  if (r.example) annualTax(r.example, r.year, total.netKRW);
}
function validateScope(r: ReportScope) {
  requireValue(ALL_OWNERS.includes(r.owner) && r.broker?.trim() && r.broker.trim() === r.broker && r.account?.trim() &&
    r.account.trim() === r.account && day(r.asOf) && Number.isSafeInteger(r.version) && r.version > 0, '명의·범위·기준일·버전 확인 필요');
}
function validateEvent(e: TaxEvent) {
  requireValue(validAccount(e) && e.market?.trim() && e.ticker?.trim() && e.currency?.trim() &&
    ['buy','sell','transferIn','split','rename','transfer','spinoff','cancel'].includes(e.kind), '원장 범위 또는 유형 확인 필요');
  if (e.kind === 'buy' || e.kind === 'sell' || e.kind === 'transferIn') positive(e.quantity);
}
export function normalizeTaxBook(raw: unknown): TaxBook {
  if (raw === undefined) return emptyTaxBook();
  const book = raw as TaxBook;
  requireValue(book?.schema === 1 && [book.events, book.balances, book.reports, book.policies].every(Array.isArray), '세무 자료 버전·구조 오류');
  requireValue(book.comparisons === undefined || Array.isArray(book.comparisons), '비교 명세 구조 오류');
  const versions = new Set<string>();
  for (const statement of book.comparisons ?? []) {
    validateComparison(statement);
    const key = comparisonKey(statement);
    requireValue(!versions.has(key), '비교 명세 버전 중복');
    versions.add(key);
  }
  book.events.forEach(validateEvent);
  const linked = new Set<string>();
  for (const e of activeEvents(book.events)) {
    if (!e.recordId) continue;
    requireValue(!linked.has(e.recordId), '중복 거래 연결');
    linked.add(e.recordId);
  }
  const ids = new Set<string>();
  for (const item of [...book.reports, ...book.balances]) {
    validateScope(item);
    const key = evidenceKey(item);
    requireValue(!ids.has(key), '같은 버전의 증빙 중복');
    ids.add(key);
  }
  for (const report of book.reports) {
    requireValue(['final', 'provisional'].includes(report.status) && Number.isInteger(report.year) &&
      report.year <= Number(report.asOf.slice(0, 4)) && report.year > 0 &&
      (!report.comparedIds || (Array.isArray(report.comparedIds) && report.comparedIds.every(id => typeof id === 'string') &&
        new Set(report.comparedIds).size === report.comparedIds.length)), '명세 연도·유형·비교 범위 오류');
    reportAmounts(report);
  }
  const compared = new Set<string>();
  for (const report of applicableReports(book.reports)) {
    for (const id of report.comparedIds ?? []) {
      requireValue(!compared.has(id), '한 매도를 여러 누계에 연결할 수 없습니다.');
      compared.add(id);
    }
  }
  for (const sheet of book.balances) {
    requireValue(Array.isArray(sheet.positions), '잔고 목록 누락');
    const tickers = new Set<string>();
    for (const p of sheet.positions) {
      requireValue(!tickers.has(p.ticker) && p.lots.every(row => row.date <= sheet.asOf), '중복 잔고 또는 기준일 이후 매수');
      tickers.add(p.ticker);
      openTotals(p);
    }
  }
  const years = new Set<number>();
  for (const policy of book.policies) {
    requireValue(Number.isInteger(policy.year) && !years.has(policy.year) && ['ordinary', 'review'].includes(policy.condition), '연도 정책 중복 또는 조건 오류');
    years.add(policy.year);
    if (policy.condition === 'ordinary') annualTax(policy, policy.year, 0);
  }
  const normalized: TaxBook = { ...book };
  delete normalized.calculated;
  if (book.events.length) normalized.calculated = replayTax(book.events);
  return normalized;
}

// Retain prior versions. A whole-broker report covers every individual account in that brokerage.
export function applicableReports(reports: BrokerReport[]) {
  const latest = new Map<string, BrokerReport>();
  for (const r of reports) {
    const key = JSON.stringify([accountKey(r), r.year]);
    const prev = latest.get(key);
    if (!prev || (r.status !== prev.status ? r.status === 'final' :
      r.asOf > prev.asOf || (r.asOf === prev.asOf && r.version > prev.version))) latest.set(key, r);
  }
  const rows = [...latest.values()];
  return rows.filter(r => r.account === '*' || !rows.some(p => p.owner === r.owner && p.broker === r.broker &&
    p.year === r.year && p.account === '*'));
}
