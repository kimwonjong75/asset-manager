import type { SellRecord } from '../types';
import type { StatementComparison, TaxBook, TaxSale } from '../types/stockTax';
import { annualTax, compareSales, requireValue, sumAmounts } from './stockAmounts';
import { replayTax } from './stockLedger';
import { comparisonKey } from './taxBook';

function compareStatement(statement: StatementComparison, records: SellRecord[], sales: TaxSale[]) {
  const matched = statement.rows.map(line => {
    const candidates = records.filter(r => r.id === line.recordId);
    const r = candidates[0];
    requireValue(candidates.length === 1 && r.ticker === line.ticker && r.sellQuantity === line.quantity &&
      r.sellDate === line.sellDate && r.originalCurrency === line.currency, '비교할 매도와 명세가 다릅니다.');
    const { sellPriceOriginal, sellExchangeRate, originalPurchasePrice, originalPurchaseExchangeRate } = r;
    requireValue(sellPriceOriginal && sellExchangeRate && originalPurchasePrice && originalPurchaseExchangeRate,
      '매도 당시 가격 또는 환율이 없습니다.');
    const legacy = { soldUnit: sellPriceOriginal, soldFxPerUnit: sellExchangeRate,
      averageUnit: originalPurchasePrice, basisFxPerUnit: originalPurchaseExchangeRate };
    const trade = sales.find(s => s.trade.recordId === r.id && s.trade.ticker === r.ticker &&
      s.trade.currency === line.currency && s.trade.tradeDate === r.sellDate &&
      Number(s.trade.quantity) === r.sellQuantity && (!r.owner || r.owner === s.trade.owner) &&
      s.trade.settlementDate?.startsWith(statement.year + '-') && s.trade.settlementDate <= statement.asOf);
    return { quantity: r.sellQuantity, legacy, broker: line, trade };
  });
  const total = compareSales(matched);
  const rows = matched.map(m => ({ ticker: m.broker.ticker, ...compareSales([m]), ledger: m.trade?.netKRW }));
  const pending = matched.filter(m => !m.trade).length;
  const example = statement.example && annualTax(statement.example, statement.year, total.netKRW);
  return { total, rows, pending, example };
}

// A match explains a difference. It never creates events, assigns accounts, or covers a taxpayer.
export function reviewComparisons(book: TaxBook, records: SellRecord[], strict = false) {
  const sales = book.comparisons?.length ? replayTax(book.events).sales : [];
  const statements = [...(book.comparisons ?? [])].sort((a,b) => b.asOf.localeCompare(a.asOf) || b.version - a.version);
  return statements.map((statement, i) => {
    const archived = statements.slice(0, i).some(s => s.broker === statement.broker && s.year === statement.year);
    const base = { statement, key: comparisonKey(statement), archived, net: sumAmounts(statement.rows).netKRW };
    try { return { ...base, result: compareStatement(statement, records, sales) }; }
    catch (error) {
      if (strict) throw error;
      return { ...base, result: null };
    }
  });
}
