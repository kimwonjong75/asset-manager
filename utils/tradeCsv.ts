import type { SellRecord } from '../types';

export function sellCsv(rows: (SellRecord & { hasCostBasis: boolean; sellTotalKRW: number; purchaseKRW: number; realized: number; returnPct: number })[]) {
  const header = ['sellDate','name','ticker','sellQuantity','sellPriceKRW','purchaseKRW','realized','returnPct','recordId','costStatus'];
  const fields = rows.map(r => [r.sellDate, r.name, r.ticker, r.sellQuantity, Math.round(r.sellTotalKRW),
    r.hasCostBasis ? Math.round(r.purchaseKRW) : '', r.hasCostBasis ? Math.round(r.realized) : '',
    r.hasCostBasis ? r.returnPct.toFixed(2) : '', r.id, r.hasCostBasis ? '투자성과' : '원가 미확인']);
  const quote = (value: string | number) => typeof value === 'number' ? String(value) :
    '"' + String(value ?? '').replace(/"/g, '""') + '"';
  return [header.join(','), ...fields.map(row => row.map(quote).join(','))].join('\r\n');
}

// Preserve empty columns, escaped quotes and embedded line breaks before interpreting numbers.
export function readTradeCsv(raw: string): string[][] {
  const text = raw.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let cells: string[] = [], field = '', quoted = false, closed = false;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i] ?? '\n';
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (c === ',' || c === '\r' || c === '\n') {
      cells.push(field);
      field = '';
      closed = false;
      if (c !== ',') {
        if (cells.some(v => v.trim())) rows.push(cells);
        cells = [];
        if (c === '\r' && text[i + 1] === '\n') i++;
      }
    } else if (c === '"' && !field && !closed) quoted = true;
    else if (closed || c === '"') throw new Error('CSV 인용부호 확인 필요');
    else field += c;
  }
  if (quoted) throw new Error('닫히지 않은 인용부호');
  return rows;
}
export function csvNumber(input: string, currency?: string): number {
  const match = /^([+-]?)(?:([$¥₩]|[A-Z]{3})\s*)?([+-]?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?:\s*([A-Z]{3}|원|엔|달러))?$/.exec(input.trim());
  if (!match || (match[1] && match[3])) return NaN;
  const units: Record<string, string> = { '$': 'USD', '¥': 'JPY', '₩': 'KRW', 원: 'KRW', 엔: 'JPY', 달러: 'USD' };
  if ([match[2], match[6]].some(u => u && (units[u] ?? u) !== currency)) return NaN;
  return Number((match[1] || match[3]) + match[4].replace(/,/g, '') + (match[5] ?? ''));
}
