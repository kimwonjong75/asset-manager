import { useState } from 'react';
import { ALL_OWNERS, OWNER_LABELS } from '../types/owner';
import type { TaxFieldsProps } from '../types/stockTax';
import { usesStockLedger } from '../utils/stockLedger';

const field = 'block w-full rounded-md border border-gray-600 bg-gray-800 px-2 py-2 text-sm text-white mt-1';
export function StockTaxFields({ categoryId, exchange, owner, bound, mode }: TaxFieldsProps) {
  const [link, setLink] = useState(false);
  if (!bound && mode === 'fill') return null;
  if (!usesStockLedger({ categoryId, exchange: exchange ?? '', taxAccount: bound })) return null;
  return <fieldset className="rounded-lg border border-gray-700 bg-gray-900/40 p-3 text-xs text-gray-300 space-y-3">
    <legend className="px-1 font-medium text-white">해외주식 세무 원장</legend>
    {mode === 'edit' && bound && <p className="text-gray-400">자산 구분을 바꿔도 기존 계좌 정보와 거래 기록은 유지됩니다.</p>}
    {bound ? <p>{OWNER_LABELS[bound.owner]} · {bound.broker} · {bound.account}</p> :
      <>
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={link} onChange={e => setLink(e.target.checked)} />
          계좌 정보 입력 (선택)
        </label>
        {link && mode === 'sell' && <p>일부만 매도하면 남은 수량에도 이 계좌가 연결됩니다.</p>}
        {link && <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <label>실제 명의<select className={field} name="taxOwner" required defaultValue="">
            <option value="">선택</option>
            {ALL_OWNERS.filter(o => !owner || owner === o).map(o => <option key={o} value={o}>{OWNER_LABELS[o]}</option>)}
          </select></label>
          <label>증권사<input className={field} name="taxBroker" required placeholder="예) 키움증권" /></label>
          <label>계좌별 고유 별칭<input className={field} name="taxAccount" required placeholder="예) 일반01" /></label>
          <label>계산 방식<select className={field} name="taxMethod"><option value="">키움 외 미확인</option>
            <option value="FIFO">선입선출 확인</option></select></label>
          <p className="sm:col-span-2">키움증권은 선입선출입니다. 계좌번호 대신 같은 별칭을 계속 사용하세요. 과거 거래는 별도 대조합니다.</p>
        </div>}
      </>}
    {mode !== 'edit' && (bound || link) && <details>
      <summary className="cursor-pointer text-primary">체결·결제 명세 입력 (증빙이 부족하면 세무 미결)</summary>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-3">
        <label>원천 체결 ID<input name="sourceRow" className={field} /></label>
        <label>당일 체결 순번<input name="sequence" type="number" min="0" className={field} /></label>
        <label>체결시각과 시차<input name="executedAt" placeholder="YYYY-MM-DDThh:mm:ss+09:00" className={field} /></label>
        <label>국내 결제일<input name="settled" type="date" className={field} /></label>
        <label>증권사 원화 총액<input name="gross" min="1" type="number" className={field} /></label>
        <label>결제일 기준환율<input name="fx" min="0" type="number" step="any" className={field} /></label>
        <label>환율 단위<select className={field} name="unit"><option value="1">1단위당</option><option value="100">100엔당</option></select></label>
        <label>비용 반영<select className={field} name="included"><option value="">미확인</option><option value="no">비용 별도</option><option value="yes">원화 총액에 포함</option></select></label>
        <label>수수료(원)<input name="fee" min="0" type="number" className={field} /></label>
        <label>세금(원)<input name="tax" min="0" type="number" className={field} /></label>
      </div>
    </details>}
  </fieldset>;
}
