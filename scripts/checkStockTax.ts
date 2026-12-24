// Local-only comparison. Source data and the scenario order list stay outside the repository.
import { readFileSync, writeFileSync } from 'node:fs';
import type { AnnualPolicy, TaxExample } from '../types/stockTax';
import { annualTax, amounts, compareSales, openTotals, requireValue, simulateFIFO } from '../utils/stockAmounts';

const [, , input, ordersFile, output] = process.argv;
const read = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
const data = read(input) as TaxExample;
const orders = read(ordersFile) as Record<string, Record<string, number>>;
const { sales, positions, simulation, taxYear } = data;
const policy: AnnualPolicy = { year: taxYear, condition: 'ordinary', rounding: 'floor',
  ratePct: simulation.ratePct, annualDeductionKRW: simulation.annualDeductionKRW };
const open = new Map(positions.map(p => [p.ticker, p]));
const lines = positions.flatMap(p => p.lots.map(l => l.line));
requireValue(open.size === positions.length && new Set(lines).size === lines.length, '잔고 중복');
requireValue(new Set(sales.map(s => s.ticker)).size === sales.length, '요약 중복');
const byPosition = Object.fromEntries(positions.map(p => [p.ticker, openTotals(p)]));
const openBasisKRW = Object.values(byPosition).reduce((sum, p) => sum + p.costKRW, 0);
const bySale = Object.fromEntries(sales.map(s => {
  const { legacyNetKRW, deltaKRW } = compareSales([s]);
  return [s.ticker, { quantity: s.quantity, ...amounts(s.broker), legacyNetKRW, deltaKRW }];
}));
const total = compareSales(sales);
const totals = { ...amounts(total), legacyNetKRW: total.legacyNetKRW, deltaKRW: total.deltaKRW, openBasisKRW };
const scenarios = Object.fromEntries(Object.entries(orders).map(([name, order]) => {
  const changes = Object.entries(order).map(([ticker, q]) => {
    const position = open.get(ticker);
    requireValue(position, '잔고 누락');
    return simulateFIFO(position, q, simulation.ratePerUnit[position.currency]).net;
  });
  return [name, annualTax(policy, taxYear, total.netKRW, changes)];
}));
writeFileSync(output, JSON.stringify({ sales: bySale, positions: byPosition, scenarios, totals }, null, 2), { flag: 'wx' });
