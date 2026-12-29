import type { Asset, BuyRecord, SellRecord } from '../types';
import { ALL_OWNERS } from '../types/owner';
import { isBaseType } from '../types/category';
import type { Allocation, FillEvidence, Security, StockTrade, TaxAccount, TaxBook, TaxEvent, TaxLot, TaxReplay } from '../types/stockTax';
import { amounts, day, decimal, decimalString, divide, money, positive, product, requireValue, subtract, won } from './stockAmounts';

export function isForeignStock(categoryId: number, exchange?: string) {
  // A US-listed security may sit in the bond or commodity allocation bucket.
  if ((isBaseType(categoryId, 'US_BOND') || isBaseType(categoryId, 'PHYSICAL_ASSET')) &&
      /^(NASDAQ|NYSE|NYSE Arca|AMEX|NYSE American|NYSE MKT)$/i.test(exchange?.trim() ?? '')) return true;
  return isBaseType(categoryId, 'US_STOCK') || isBaseType(categoryId, 'FOREIGN_STOCK') || isBaseType(categoryId, 'OTHER_FOREIGN_STOCK');
}

// 자산 배분용 분류를 바꿔도 이미 계좌를 지정한 종목의 거래는 같은 원장에 이어 쓴다.
export function usesStockLedger(asset: Pick<Asset, 'categoryId' | 'exchange' | 'taxAccount'>): boolean {
  return !!asset.taxAccount || isForeignStock(asset.categoryId, asset.exchange);
}

export function validAccount(a?: TaxAccount): a is TaxAccount {
  return !!a && ALL_OWNERS.includes(a.owner) && !!a.broker?.trim() && !!a.account?.trim() && a.account !== '*' &&
    a.broker.trim() === a.broker && a.account.trim() === a.account && ['FIFO', 'unverified'].includes(a.method);
}
export function accountKey(a: Pick<TaxAccount, 'owner' | 'broker' | 'account'>) {
  return JSON.stringify([a.owner, a.broker, a.account]);
}
export function securityKey(s: Security) {
  return JSON.stringify([accountKey(s), s.market, s.ticker, s.currency]);
}
function security(s: Security): Security {
  const { owner, broker, account, method, market, ticker, currency } = s;
  requireValue(validAccount(s) && market?.trim() && ticker?.trim() && currency?.trim(), '명의·증권사·계좌·종목 확인 필요');
  return { owner, broker, account, method, market, ticker, currency };
}

export function readTaxFields(form: FormData) {
  const get = (key: string) => String(form.get(key) ?? '').trim();
  const owner = ALL_OWNERS.find(o => o === get('taxOwner'));
  const broker = get('taxBroker');
  const taxAccount: TaxAccount | undefined = owner ? { owner, broker, account: get('taxAccount'),
    method: broker === '키움증권' || get('taxMethod') === 'FIFO' ? 'FIFO' : 'unverified' } : undefined;
  const evidence: FillEvidence = {};
  if (get('sourceRow')) evidence.sourceRow = get('sourceRow');
  if (get('executedAt')) evidence.executedAt = get('executedAt');
  if (get('sequence')) evidence.sequence = Number(get('sequence'));
  if (get('settled')) evidence.settlementDate = get('settled');
  if (get('gross')) evidence.amountKRW = Number(get('gross'));
  if (get('fee')) evidence.feeKRW = Number(get('fee'));
  if (get('tax')) evidence.taxKRW = Number(get('tax'));
  if (get('included')) evidence.costsIncluded = get('included') === 'yes';
  if (get('fx') && evidence.settlementDate) evidence.fx = { rate: get('fx'), date: evidence.settlementDate,
    unit: get('unit') === '100' ? 100 : 1, source: '증권사 결제 명세' };
  return { taxAccount, evidence };
}

export function recordTrade(book: TaxBook, asset: Asset, record: BuyRecord | SellRecord, evidence: FillEvidence = {}): TaxBook {
  const account = asset.taxAccount;
  // 계좌를 지정하지 않은 체결은 일반 매매 내역에만 남긴다.
  if (!account) return book;
  requireValue(asset.ticker?.trim() && asset.exchange?.trim(), '시장·종목 확인 필요');
  requireValue(validAccount(account) && account.owner === asset.owner, '해외주식 거래 계좌를 확인해 주세요.');
  const buy = 'buyDate' in record;
  const unitPrice = String(buy ? record.buyPrice : record.sellPriceSettlement);
  const quantity = String(buy ? record.buyQuantity : record.sellQuantity);
  const event: StockTrade = {
    ...evidence, ...account, kind: buy ? 'buy' : 'sell', id: record.id, recordId: record.id,
    source: 'app', sourceRow: evidence.sourceRow || record.id,
    ticker: asset.ticker, market: asset.exchange, currency: asset.currency,
    tradeDate: buy ? record.buyDate : record.sellDate, quantity, unitPrice,
    foreignTotal: decimalString(product(positive(unitPrice), positive(quantity))),
  };
  requireValue(!book.events.some(e => e.id === event.id || (accountKey(e) === accountKey(event) &&
    e.source === event.source && e.sourceRow === event.sourceRow)), '이미 기록한 체결입니다.');
  const events = [...book.events, event];
  return { ...book, events, calculated: replayTax(events) };
}

// Corrections are append-only. Replay starts with the latest version of each original row.
export function activeEvents(events: TaxEvent[]) {
  const active = new Map<string, TaxEvent>(), ids = new Set<string>(), sources = new Set<string>();
  for (const e of events) {
    requireValue(e.id?.trim() && e.source?.trim() && e.sourceRow?.trim() && day(e.tradeDate), '체결 ID·근거·날짜 확인 필요');
    const source = JSON.stringify([accountKey(e), e.source, e.sourceRow]);
    requireValue(!ids.has(e.id) && !sources.has(source), '중복 체결 또는 원천 행');
    ids.add(e.id);
    sources.add(source);
    if (e.replaces) {
      const old = active.get(e.replaces);
      requireValue(old && securityKey(old) === securityKey(e) && (e.kind === 'cancel' || e.kind === old.kind) &&
        old.recordId === e.recordId, '정정 대상 또는 계좌 불일치');
      active.delete(e.replaces);
    }
    if (e.kind !== 'cancel') active.set(e.id, e);
    else requireValue(e.replaces, '취소할 체결 없음');
  }
  return [...active.values()];
}
function settlement(t: StockTrade) {
  requireValue(t.settlementDate && day(t.settlementDate) && t.settlementDate >= t.tradeDate, '국내 결제일 미확인');
  money(t.feeKRW);
  money(t.taxKRW);
  requireValue(typeof t.costsIncluded === 'boolean', '비용 포함 여부 미확인');
  requireValue(!t.costsIncluded || t.amountKRW !== undefined, '비용 포함 원화 총액 미확인');
  const cost = t.costsIncluded ? 0 : t.feeKRW + t.taxKRW;
  money(cost);
  let value = t.amountKRW;
  if (value === undefined) {
    const fx = t.fx;
    requireValue(fx?.date === t.settlementDate && fx.source?.trim() && (fx.unit === 1 || (t.currency === 'JPY' && fx.unit === 100)),
      '결제일 환율·단위·출처 미확인');
    const total = t.foreignTotal === undefined ? product(positive(t.unitPrice), positive(t.quantity)) : positive(t.foreignTotal);
    value = won(divide(product(total, positive(fx.rate)), decimal(fx.unit)));
  }
  money(value);
  requireValue(value > 0, '원화 총액 미확인');
  return { value, cost };
}
function consume(lot: TaxLot, quantity: string): Allocation {
  const left = positive(lot.remaining), take = positive(quantity);
  const remainder = subtract(left, take);
  requireValue(remainder.n >= 0n, '초과 출고');
  const basisKRW = remainder.n ? won(divide(product(decimal(lot.remainingKRW), take), left)) : lot.remainingKRW;
  lot.remaining = decimalString(remainder);
  lot.remainingKRW -= basisKRW;
  return { lotId: lot.id, quantity, basisKRW };
}
function applyEvent(e: TaxEvent, lots: TaxLot[], sales: TaxReplay['sales']) {
  const key = securityKey(e);
  const instrument = security(e);
  requireValue(e.method === 'FIFO', '계좌 계산 정책 미확인');
  const open = lots.filter(l => l.remaining !== '0' && securityKey(l) === key);
  if (e.kind === 'buy' || e.kind === 'transferIn') {
    const { value, cost } = settlement(e);
    const acquiredOn = e.kind === 'buy' ? e.tradeDate : e.acquiredOn;
    requireValue(acquiredOn && day(acquiredOn) && acquiredOn <= e.tradeDate, '대체 원취득일 확인 필요');
    const quantity = decimalString(positive(e.quantity));
    const basisKRW = value + cost;
    money(basisKRW);
    lots.push({ ...instrument, id: e.id, acquiredOn, quantity, remaining: quantity, basisKRW, remainingKRW: basisKRW, links: [e.id] });
  } else if (e.kind === 'sell') {
    const { value, cost } = settlement(e);
    let left = positive(e.quantity);
    const allocations: Allocation[] = [];
    for (const lot of open.sort((a, b) => a.acquiredOn.localeCompare(b.acquiredOn))) {
      const q = positive(lot.remaining);
      const take = subtract(left, q).n > 0n ? q : left;
      allocations.push(consume(lot, decimalString(take)));
      left = subtract(left, take);
      if (!left.n) break;
    }
    requireValue(!left.n, '초과 매도 또는 매수 원가 누락');
    const basisKRW = allocations.reduce((sum, a) => sum + a.basisKRW, 0);
    sales.push({ trade: e, allocations, ...amounts({ proceedsKRW: value, basisKRW, feeKRW: cost }) });
  } else if (e.kind === 'split' || e.kind === 'rename') {
    requireValue(open.length, '기업행사 대상 없음');
    for (const lot of open) {
      if (e.kind === 'split') lot.remaining = decimalString(product(positive(lot.remaining), positive(e.ratio)));
      else {
        requireValue(e.destination && accountKey(e) === accountKey(e.destination) && e.currency === e.destination.currency, '종목 변경 근거 확인 필요');
        Object.assign(lot, security(e.destination));
      }
      lot.links.push(e.id);
    }
  } else if (e.kind === 'transfer' || e.kind === 'spinoff') {
    const lot = open.find(l => l.id === e.lotId);
    const to = e.destination;
    requireValue(lot && to && e.owner === to.owner && to.method === 'FIFO' && key !== securityKey(to), '대체·분사 대상 확인 필요');
    const quantity = decimalString(positive(e.quantity));
    let basisKRW: number;
    if (e.kind === 'transfer') {
      requireValue(e.currency === to.currency && e.ticker === to.ticker && e.market === to.market, '대체 종목 불일치');
      basisKRW = consume(lot, quantity).basisKRW;
    } else {
      money(e.movedBasisKRW);
      requireValue(accountKey(e) === accountKey(to) && e.movedBasisKRW <= lot.remainingKRW, '분사 원가 확인 필요');
      basisKRW = e.movedBasisKRW;
      lot.remainingKRW -= basisKRW;
    }
    lot.links.push(e.id);
    lots.push({ ...security(to), id: e.id, acquiredOn: lot.acquiredOn, quantity, remaining: quantity,
      basisKRW, remainingKRW: basisKRW, links: [...lot.links] });
  } else throw new Error('미지원 원장 이벤트');
}
function order(e: TaxEvent) {
  if (e.sequence !== undefined) return Number.isSafeInteger(e.sequence) ? e.sequence : NaN;
  return e.executedAt && /(?:Z|[+-]\d\d:\d\d)$/.test(e.executedAt) ? Date.parse(e.executedAt) : NaN;
}
export function replayTax(events: TaxEvent[]): TaxReplay {
  const active = activeEvents(events);
  const issues: TaxReplay['issues'] = [], sales: TaxReplay['sales'] = [];
  const blocked = new Set<string>(), ambiguous = new Set<string>();
  const days = new Map<string, TaxEvent[]>();
  for (const e of active) {
    const keys = [securityKey(e)];
    if ('destination' in e && e.destination) keys.push(securityKey(e.destination));
    for (const key of keys) {
      const k = key + e.tradeDate;
      const list = days.get(k) ?? [];
      if (list.some(p => (p.sequence === undefined) !== (e.sequence === undefined) ||
          !Number.isFinite(order(p)) || !Number.isFinite(order(e)) || order(e) === order(p))) ambiguous.add(k);
      list.push(e);
      days.set(k, list);
    }
  }
  const accountMethods = new Map<string, Set<string>>();
  for (const item of active) {
    const key = accountKey(item);
    const set = accountMethods.get(key) ?? new Set<string>();
    set.add(item.method);
    accountMethods.set(key, set);
  }
  let lots: TaxLot[] = [];
  for (const event of active.sort((a, b) => a.tradeDate.localeCompare(b.tradeDate) ||
      Number(a.sequence === undefined) - Number(b.sequence === undefined) || (order(a) || 0) - (order(b) || 0))) {
    const keys = [securityKey(event)];
    if ('destination' in event && event.destination) keys.push(securityKey(event.destination));
    try {
      if (event.executedAt !== undefined) requireValue(/T\d\d:\d\d.*(?:Z|[+-]\d\d:\d\d)$/.test(event.executedAt) &&
        Number.isFinite(Date.parse(event.executedAt)), '체결시각·시간대 확인 필요');
      if (event.sequence !== undefined) requireValue(Number.isSafeInteger(event.sequence) && event.sequence >= 0, '체결 순번 확인 필요');
      requireValue(keys.every(k => !blocked.has(k)), '이전 거래 미결');
      requireValue(accountMethods.get(accountKey(event))?.size === 1, '계좌 계산 방식 불일치');
      requireValue(keys.every(k => !ambiguous.has(k + event.tradeDate)), '동일일 체결 순서 미확인');
      // Only source lots can be consumed. Keep closed positions and unrelated accounts immutable.
      const next = lots.map(l => l.remaining !== '0' && securityKey(l) === keys[0] ? { ...l, links: [...l.links] } : l);
      applyEvent(event, next, sales);
      lots = next;
    } catch (err) {
      keys.forEach(k => blocked.add(k));
      issues.push({ event, reason: err instanceof Error ? err.message : '증빙 확인 필요' });
    }
  }
  return { sales, lots, issues };
}
