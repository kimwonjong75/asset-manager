import type { Amounts, AnnualPolicy, Fraction, LegacyInput, OpenPosition } from '../types/stockTax';

export function requireValue(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

export function day(value: string): boolean {
  const ms = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

export function money(value: unknown): asserts value is number {
  requireValue(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0, '원화 총액·비용 확인 필요');
}

// Decimal strings at the boundary. Keep divisions exact until an allocation or display boundary.
export function decimal(value: string | number): Fraction {
  const s = String(value);
  requireValue(/^-?\d{1,18}(\.\d{1,18})?$/.test(s), '숫자 형식 또는 소수 자릿수 확인 필요');
  const [whole, fraction = ''] = s.split('.');
  return { n: BigInt(whole + fraction), d: 10n ** BigInt(fraction.length) };
}
export function positive(value?: string | number): Fraction {
  const v = decimal(value ?? '');
  requireValue(v.n > 0n, '0보다 큰 수량·단가·환율이 필요합니다.');
  return v;
}
export function add(a: Fraction, b: Fraction): Fraction {
  return { n: a.n * b.d + b.n * a.d, d: a.d * b.d };
}
export function subtract(a: Fraction, b: Fraction): Fraction {
  return add(a, { ...b, n: -b.n });
}
export function product(...items: Fraction[]): Fraction {
  return items.reduce((a, b) => ({ n: a.n * b.n, d: a.d * b.d }), decimal(1));
}
export function divide(a: Fraction, b: Fraction): Fraction {
  requireValue(b.n > 0n, '잘못된 분모');
  return { n: a.n * b.d, d: a.d * b.n };
}
export function decimalString({ n, d }: Fraction): string {
  requireValue(n >= 0n, '음수 잔고');
  const scale = 10n ** 18n;
  requireValue(n * scale % d === 0n, '소수 수량 배분 확인 필요');
  const s = String(n * scale / d).padStart(19, '0');
  return (s.slice(0, -18) + '.' + s.slice(-18)).replace(/\.?0+$/, '');
}
export function won({ n, d }: Fraction): number {
  const v = Number((n + (n < 0n ? -1n : 1n) * (d / 2n)) / d);
  requireValue(Number.isSafeInteger(v), '원화 금액 범위 초과');
  return v;
}

export function amounts(row: Amounts) {
  const { proceedsKRW, basisKRW, feeKRW } = row;
  [proceedsKRW, basisKRW, feeKRW].forEach(money);
  const netKRW = proceedsKRW - basisKRW - feeKRW;
  requireValue(Number.isSafeInteger(netKRW), '순손익 범위 초과');
  if ('netKRW' in row && row.netKRW !== undefined) requireValue(row.netKRW === netKRW, '명세의 순손익 불일치');
  return { proceedsKRW, basisKRW, feeKRW, netKRW };
}
export function sumAmounts(rows: Amounts[]) {
  const total = { proceedsKRW: 0, basisKRW: 0, feeKRW: 0 };
  for (const row of rows) {
    amounts(row);
    total.proceedsKRW += row.proceedsKRW;
    total.basisKRW += row.basisKRW;
    total.feeKRW += row.feeKRW;
  }
  return amounts(total);
}

export function legacyAmounts(qty: number, legacy: LegacyInput) {
  const q = positive(qty);
  const proceeds = product(q, positive(legacy.soldUnit), positive(legacy.soldFxPerUnit));
  const basis = product(q, positive(legacy.averageUnit), positive(legacy.basisFxPerUnit));
  return { proceeds, basis, net: subtract(proceeds, basis) };
}

export function compareSales(rows: { quantity: number; legacy: LegacyInput; broker: Amounts }[]) {
  const broker = sumAmounts(rows.map(r => r.broker));
  const old = rows.map(r => legacyAmounts(r.quantity, r.legacy));
  const proceeds = old.reduce((v, row) => add(v, row.proceeds), decimal(0));
  const basis = old.reduce((v, row) => add(v, row.basis), decimal(0));
  const net = subtract(proceeds, basis);
  const deltaKRW = won(subtract(decimal(broker.netKRW), net));
  const saleEffect = won(subtract(decimal(broker.proceedsKRW), proceeds));
  const basisEffect = won(subtract(basis, decimal(broker.basisKRW)));
  return { ...broker, legacyNetKRW: won(net), deltaKRW, saleEffect, basisEffect,
    rounding: deltaKRW - saleEffect - basisEffect + broker.feeKRW };
}

export function openTotals(p: OpenPosition) {
  requireValue(p.ticker?.trim() && p.currency?.trim() && p.fxUnit === (p.currency === 'JPY' ? 100 : 1), '통화 단위 확인 필요');
  let quantity = decimal(0), foreign = decimal(0), costKRW = 0;
  const ids = new Set<number>();
  for (const row of p.lots) {
    requireValue(day(row.date) && Number.isSafeInteger(row.line) && !ids.has(row.line), '잔고 행 중복 또는 날짜 오류');
    ids.add(row.line);
    quantity = add(quantity, positive(row.qty));
    foreign = add(foreign, positive(row.foreign));
    positive(row.shownFX);
    money(row.costKRW);
    requireValue(row.costKRW > 0, '잔고 원가 미확인');
    costKRW += row.costKRW;
  }
  money(costKRW);
  const gap = subtract(positive(p.totalForeign), foreign);
  requireValue(subtract(positive(p.quantity), quantity).n === 0n && (gap.n < 0n ? -gap.n : gap.n) * 1000n <= gap.d,
    '잔고 수량 또는 외화총액 불일치');
  return { quantity: Number(decimalString(quantity)), costKRW, lotCount: ids.size };
}

export function simulateFIFO(p: OpenPosition, quantity: number, ratePerUnit: number) {
  openTotals(p);
  let left = positive(quantity), basis = decimal(0);
  const lots = [...p.lots].sort((a, b) => a.date.localeCompare(b.date) || a.line - b.line);
  for (const lot of lots) {
    const q = positive(lot.qty);
    const take = subtract(left, q).n > 0n ? q : left;
    basis = add(basis, divide(product(decimal(lot.costKRW), take), q));
    left = subtract(left, take);
    if (!left.n) break;
  }
  requireValue(!left.n, '잔고 초과');
  const proceeds = product(positive(quantity), positive(p.price), positive(ratePerUnit));
  return { basis, net: subtract(proceeds, basis) };
}

export function annualTax(policy: AnnualPolicy, year: number, realized: number, changes: Fraction[] = []) {
  requireValue(policy.year === year && policy.condition === 'ordinary' && Number.isSafeInteger(realized), '연도·특례 확인 필요');
  money(policy.annualDeductionKRW);
  requireValue(policy.ratePct > 0 && policy.ratePct <= 100 && ['floor', 'round'].includes(policy.rounding), '세율·절사 정책 확인 필요');
  const changeKRW = won(changes.reduce(add, decimal(0)));
  const taxableKRW = Math.max(0, realized + changeKRW - policy.annualDeductionKRW);
  money(taxableKRW);
  const tax = divide(product(decimal(taxableKRW), decimal(policy.ratePct)), decimal(100));
  return { changeKRW, taxableKRW, taxKRW: policy.rounding === 'floor' ? Number(tax.n / tax.d) : won(tax) };
}
