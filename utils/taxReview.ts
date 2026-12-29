import type { Asset, ExchangeRates, SellRecord } from '../types';
import type { OwnerId } from '../types/owner';
import type { AnnualPolicy, BrokerReport, Fraction, TaxAccount, TaxBook, TaxSale } from '../types/stockTax';
import { annualTax, decimal, openTotals, positive, product, simulateFIFO, subtract, sumAmounts } from './stockAmounts';
import { accountKey, activeEvents, isForeignStock, replayTax, securityKey, usesStockLedger, validAccount } from './stockLedger';
import { applicableReports, reportAmounts } from './taxBook';
import { computeSoldRecordPL } from './portfolioMetrics';

export function koreanYear(now: Date) {
  return new Date(now.getTime() + 9 * 3600000).getUTCFullYear();
}

function covers(scope: BrokerReport, a: TaxAccount) {
  return scope.owner === a.owner && scope.broker === a.broker && (scope.account === '*' || scope.account === a.account);
}

function investment(rows: SellRecord[], rates: ExchangeRates) {
  const values = rows.map(r => computeSoldRecordPL(r, undefined, rates, 'krw'));
  if (!values.length || values.some(v => !v.hasCostBasis)) return null;
  const proceeds = values.reduce((sum, r) => sum + r.sellAmountKRW, 0);
  const basis = values.reduce((sum, r) => sum + r.purchaseValueKRW, 0);
  return { proceeds, basis, net: proceeds - basis };
}

function compareReport(r: BrokerReport, sales: TaxSale[], records: SellRecord[], rates: ExchangeRates) {
  const total = reportAmounts(r);
  const scope = sales.filter(s => covers(r, s.trade) && (s.trade.settlementDate ?? '') <= r.asOf);
  const source = records.filter(row => r.comparedIds?.includes(row.id));
  const old = investment(source, rates);
  const rows = r.rows.map(line => {
    const trades = scope.filter(s => s.trade.ticker === line.ticker);
    const original = source.filter(s => s.ticker === line.ticker);
    const before = original.reduce((n, s) => n + s.sellQuantity, 0) === line.quantity ? investment(original, rates)?.net : undefined;
    const after = trades.reduce((n, s) => n + Number(s.trade.quantity), 0) === line.quantity ? sumAmounts(trades).netKRW : undefined;
    const net = sumAmounts([line]).netKRW;
    return { ticker: line.ticker, before, after, net, delta: before == null ? undefined : net - before };
  });
  const mismatch = rows.filter(row => row.after !== row.net).length;
  const full = old && source.length === r.comparedIds?.length && (!rows.length ||
    (source.every(s => rows.some(line => s.ticker === line.ticker)) && rows.every(line => line.before != null)));
  const effects = full ? { sale: total.proceedsKRW - old.proceeds, basis: old.basis - total.basisKRW,
    fee: -total.feeKRW, delta: total.netKRW - old.net } : null;
  return { report: r, total, rows, effects, mismatch,
    changed: scope.some(s => !r.comparedIds?.includes(s.trade.recordId ?? s.trade.id)) ||
      (scope.length > 0 && sumAmounts(scope).netKRW !== total.netKRW) };
}

export function reviewStockTax(book: TaxBook, records: SellRecord[], owner: OwnerId, year: number,
  rates: ExchangeRates, planned: Asset[] = [], example?: AnnualPolicy, duplicateCount = 0) {
  const sameYear = (s?: string) => s?.slice(0, 4) === String(year);
  const replay = replayTax(book.events);
  const events = activeEvents(book.events);
  const allReports = book.reports.filter(r => r.owner === owner && r.year === year);
  const reports = applicableReports(allReports);
  const sales = replay.sales.filter(s => s.trade.owner === owner && sameYear(s.trade.settlementDate));
  const ledger = sales.filter(s => !reports.some(r => covers(r, s.trade)));
  const comparisons = new Set(reports.flatMap(r => r.comparedIds ?? []));
  const pending = replay.issues.filter(({ event: e }) => e.owner === owner && (e.kind !== 'sell' ||
    sameYear(e.settlementDate ?? e.tradeDate) || (!e.settlementDate && Number(e.tradeDate.slice(0, 4)) === year - 1)));
  const incomplete = pending.filter(({event}) => event.kind === 'sell' && !reports.some(r => covers(r, event)));
  const references = new Set(book.comparisons?.filter(s => s.year === year).flatMap(s => s.rows.map(row => row.recordId)));
  const unknown = records.filter(r => (isForeignStock(r.categoryId, r.exchange ?? r.closedHolding?.exchange) || !!r.taxAccount || references.has(r.id)) && !comparisons.has(r.id) &&
    !book.events.some(e => e.recordId === r.id) && (!r.owner || r.owner === owner) &&
    (sameYear(r.sellDate) || r.sellDate?.startsWith(String(year - 1) + '-12')));
  const warnings = [...pending.map(i => i.event.ticker + ' · ' + i.reason),
    ...unknown.map(r => r.ticker + ' · 결제일 또는 명의·계좌·원장 연결 미확인')];
  const covered = reports.map(r => {
    const result = compareReport(r, sales, records, rates);
    const later = events.some(e => covers(r, e) && (e.settlementDate ?? e.tradeDate) > r.asOf);
    if (!result.effects) warnings.push(r.broker + ' · 구 매도 대조 범위 미확인');
    if (result.mismatch || !result.rows.length) warnings.push(r.broker + ' · 원장 대조 미완료 ' + (result.mismatch || '합계만 제공'));
    const stale = later || result.changed || pending.some(i => covers(r, i.event)) ||
      book.events.some(e => e.replaces && covers(r, e) && sameYear(e.settlementDate ?? e.tradeDate) && !r.comparedIds?.includes(e.id));
    return { ...result, later, stale };
  });
  const selected = [...covered.map(c => c.total), ...ledger];
  const total = selected.length ? sumAmounts(selected) : null;
  const missingIds = records.filter(r => !r.id && (isForeignStock(r.categoryId, r.exchange ?? r.closedHolding?.exchange) || !!r.taxAccount) && (!r.owner || r.owner === owner));
  const invalidIds = duplicateCount + missingIds.length;
  if (invalidIds) warnings.push('매도 원거래 ID 누락·중복 ' + invalidIds + '건');
  const policy = book.policies.find(p => p.year === year) ?? example;
  const missing = incomplete.length || unknown.length || invalidIds;
  const stale = !!missing || covered.some(c => c.stale);
  if (incomplete.length && reports.length) warnings.push('명세 외 미결 매도는 기준일 예산에서 제외했습니다.');
  const taxable = total && policy?.condition === 'ordinary' && (!missing || reports.length) ?
    annualTax(policy, year, total.netKRW) : null;
  const sheets = book.balances.filter(b => b.owner === owner).sort((a,b) => b.asOf.localeCompare(a.asOf) || b.version - a.version);
  const changes: Fraction[] = [];
  const future = planned.filter(a => usesStockLedger(a) && (!a.owner || a.owner === owner));
  let canPlan = !stale && !!future.length;
  for (const asset of future) {
    const account = asset.taxAccount;
    if (!validAccount(account) || account.owner !== owner) { canPlan = false; continue; }
    const key = securityKey({ ...account, market: asset.exchange, ticker: asset.ticker, currency: asset.currency });
    const open = replay.lots.filter(l => securityKey(l) === key && l.remaining !== '0');
    const amount = open.reduce((n, l) => n + Number(l.remaining), 0);
    const fx = rates[asset.currency];
    if (!fx || fx <= 0 || !(asset.priceOriginal > 0) || account.method !== 'FIFO') { canPlan = false; continue; }
    const sheet = sheets.find(b => accountKey(b) === accountKey(account));
    const balance = sheet?.positions.find(p => p.ticker === asset.ticker && p.currency === asset.currency);
    if (sheet && balance && balance.quantity === asset.quantity &&
        !events.some(e => securityKey(e) === key && e.tradeDate > sheet.asOf)) {
      changes.push(simulateFIFO({ ...balance, price: asset.priceOriginal }, asset.quantity, fx).net);
      continue;
    }
    if (amount !== asset.quantity || pending.some(i => securityKey(i.event) === key)) {
      canPlan = false;
      continue;
    }
    changes.push(subtract(product(positive(asset.quantity), positive(asset.priceOriginal), positive(fx)),
      decimal(open.reduce((n, l) => n + l.remainingKRW, 0))));
  }
  const projection = canPlan && taxable && total && policy ? annualTax(policy, year, total.netKRW, changes) : null;
  const balances = sheets.filter((s, i) => sheets.findIndex(b => accountKey(b) === accountKey(s)) === i)
    .filter(s => s.account === '*' || !sheets.some(b => b.broker === s.broker && b.account === '*'))
    .map(s => ({ sheet: s, rows: s.positions.map(p => ({ ticker: p.ticker, ...openTotals(p) })) }));
  const tagged = records.filter(r => comparisons.has(r.id) || sales.some(s => s.trade.recordId === r.id));
  const old = investment(tagged, rates);
  return { year, owner, covered, allReports, balances, policy, warnings, stale, taxable, projection,
    legacy: old?.net, ledger: sales.length ? sumAmounts(sales) : null,
    total, sources: [...new Set([...reports, ...ledger.map(s => s.trade)].map(s => s.broker))],
    planned: future.length, sales, unresolved: pending.length + unknown.length + invalidIds +
      covered.reduce((n,c) => n + (c.mismatch || Number(!c.rows.length)) + Number(!c.effects), 0),
    concurrent: reports.some(r => r.account === '*' && allReports.some(q => q.broker === r.broker && q.account !== '*')) };
}
