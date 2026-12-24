import { ALL_OWNERS, OWNER_LABELS } from '../types/owner';
import { useTaxReview } from '../hooks/useTaxReview';
import { reportAmounts } from '../utils/taxBook';

const money = (value?: number | null) => value == null ? '미결' : value.toLocaleString('ko-KR', { maximumFractionDigits: 0 }) + '원';
const scope = (value: string) => value === '*' ? '전계좌' : value;
const field = 'bg-gray-800 rounded-md border border-gray-600 px-2 py-1.5 text-gray-100';

export function TaxReview({ planned = [] }: { planned?: string[] }) {
  const t = useTaxReview(planned);
  const r = t.review;
  return <details className="mb-4 rounded-lg border border-gray-700 bg-gray-800/60 p-4 text-sm text-gray-300">
    <summary className="cursor-pointer font-medium text-white">해외주식 양도세 통산 · 증빙 대조</summary>
    <div className="mt-4 space-y-3">
      <div className="flex flex-wrap gap-2 items-center">
        <select aria-label="납세자" className={field} value={t.owner} onChange={e => t.choose(ALL_OWNERS.find(o => o === e.target.value) ?? '')}>
          <option value="">납세자 선택</option>
          {ALL_OWNERS.map(o => <option key={o} value={o}>{OWNER_LABELS[o]}</option>)}
        </select>
        <label>국내 결제연도 <input className={field + ' w-24'} type="number" min="1900" max="9999"
          value={t.year || ''} onChange={e => t.changeYear(Number(e.target.value))} /></label>
        <span className="text-xs text-warning">{t.local ? '로컬 사본 미리보기' : '현재 포트폴리오'}</span>
      </div>
      <p className="text-xs">일반계좌 주식 기준입니다. 다른 명의·이자·배당·가상자산은 합산하지 않습니다. 타사와 국내 과세대상 주식 및 특례는 별도로 확인하세요.</p>
      <details className="rounded-md bg-gray-900/50 p-3 text-xs space-y-3">
        <summary className="cursor-pointer text-primary">기존 데이터 복구 · 원본과 증빙 파일 검토</summary>
        <p>기본 검토는 로컬 사본만 만듭니다. 아래 선택을 켜면 신버전 원장에 비교 명세만 추가할 수 있습니다. 모드를 바꾸면 파일 선택이 초기화됩니다.</p>
        <label className="block"><input type="checkbox" checked={t.live} onChange={e => t.switchMode(e.target.checked)} /> 신버전 원장에 비교 명세만 추가</label>
        {!t.live && <label className="block">원본 포트폴리오<input type="file" className="mt-1 block w-full" onChange={e => { void t.read(e.target.files?.[0], 'source'); e.target.value = ''; }} /></label>}
        <label className="block">세무 증빙 JSON v1<input type="file" className="mt-1 block w-full" onChange={e => { void t.read(e.target.files?.[0], 'evidence'); e.target.value = ''; }} /></label>
        {t.unmatched != null && <p>전역 매도 이력 중 원가 배분 미확인 외화 매도 {t.unmatched}건 · 전체 연도와 다른 명의 포함</p>}
        {t.choices.map((c, i) => <details key={c.key} className="break-all"><summary className="cursor-pointer">{i + 1}. {'scope' in c.item ? c.item.broker + ' 전계좌 · 가계산 비교 전용 · ' + c.item.asOf + ' v' + c.item.version : c.key}</summary>
          <pre className="whitespace-pre-wrap">{JSON.stringify(c.item, null, 2)}</pre>
          <label><input type="checkbox" checked={t.indices.includes(i + 1)} onChange={() => t.toggle(i + 1)} /> 이 증빙 선택</label>
        </details>)}
        {t.error && <p role="alert" className="text-warning">{t.error}</p>}
        {t.plan && <div className="space-y-2">
          <p>원장 {t.plan.before.events} → {t.plan.after.events}건 · 누계 {t.plan.before.reports} → {t.plan.after.reports}건 · 원장 오류 {t.plan.before.issues.length} → {t.plan.after.issues.length}건 · 비교 명세 {t.plan.before.comparisons.length} → {t.plan.after.comparisons.length}개</p>
          {!!t.indices.length && !t.plan.changed && <p role="status">이미 반영된 자료입니다. 변경 사항이 없습니다.</p>}
          <details><summary>배분 및 잔고 변경 내역</summary><pre className="whitespace-pre-wrap break-all">{JSON.stringify({ before: t.plan.before, after: t.plan.after }, null, 2)}</pre></details>
          <label className="block"><input type="checkbox" checked={t.approved} onChange={e => t.approve(e.target.checked)} /> 선택한 근거와 범위, 변경 내용을 확인했습니다.</label>
          <button type="button" className={field + ' disabled:opacity-50'} disabled={!t.approved || !t.indices.length || !t.plan.changed} onClick={t.save}>{t.live ? '현재 신버전 원장에 비교 명세만 저장' : '새 사본 다운로드'}</button>
        </div>}
        <button type="button" className={field} onClick={t.reset}>검토 종료</button>
      </details>
      {t.comparisons.map(({ statement: s, key, result, net, archived }) => <details key={key} open={!archived}
        className="rounded-md bg-gray-900/60 p-3 space-y-2 text-xs tabular-nums">
        <summary className="cursor-pointer text-white">{archived ? '이전 비교' : '비교 전용'} · {s.broker} 전계좌 · {s.year}년 가계산</summary>
        <p>{s.source} · 조회 {s.asOf} v{s.version} · {s.rows.length}종목</p>
        <p className="text-warning">명의·계좌 범위 미확인 · 개인별 통산과 현재 잔고에 반영하지 않습니다.</p>
        <p>증권사 가계산 <strong>{money(net)}</strong></p>
        {result ? <>
          {result.example && s.example && <p>검산 예시 세액 <strong>{money(result.example.taxKRW)}</strong> · 추가 손익·특례 없이 공제 {money(s.example.annualDeductionKRW)}, 세율 {s.example.ratePct}%, {s.example.rounding === 'floor' ? '원 미만 버림' : '원 단위 반올림'}</p>}
          <p>기존 방식 {money(result.total.legacyNetKRW)} · 차이 {money(result.total.deltaKRW)} (가산 제외)</p>
          <p>내부 원장 미결 {result.pending}건 · 매도별 원가 배분 기준</p>
          <details><summary className="cursor-pointer">금액과 종목별 대조</summary>
            <p>양도가액 {money(result.total.proceedsKRW)} · 취득가액 {money(result.total.basisKRW)} · 제비용 {money(result.total.feeKRW)}</p>
            <p>양도가액 효과 {money(result.total.saleEffect)} · 원가 효과 {money(result.total.basisEffect)} · 비용 {money(-result.total.feeKRW)} · 반올림 {money(result.total.rounding)}</p>
            {result.rows.map(row => <p key={row.ticker}>{row.ticker} · 기존 {money(row.legacyNetKRW)} · 증권사 {money(row.netKRW)} · 원장 {money(row.ledger)}</p>)}
          </details>
        </> : <p className="text-warning">대조 대상이 변경되었거나 가격·환율이 부족합니다. 매도 내역을 다시 확인하세요.</p>}
      </details>)}
      {r && <>
        <p className="text-xs">적용 자료 · {r.sources.join(' · ') || '미확인'} / 미결 {r.unresolved}건</p>
        {r.stale && <p role="status" className="text-warning">신규 거래 또는 미대조 내역이 있습니다. 기준일 이후 명세를 다시 확인하세요.</p>}
        {r.concurrent && <p className="text-warning">같은 증권사의 개별 계좌는 전계좌 누계와 겹쳐 제외했습니다.</p>}
        <div className="grid grid-cols-2 gap-3 text-xs tabular-nums">
          <p>구 앱 성과 · 연결 매도<br/><strong>{money(r.legacy)}</strong></p>
          <p>원장 재계산 · 확인분<br/><strong>{money(r.ledger?.netKRW)}</strong></p>
          <p>양도가액<br/>{money(r.total?.proceedsKRW)}</p><p>취득가액<br/>{money(r.total?.basisKRW)}</p>
          <p>별도 제비용<br/>{money(r.total?.feeKRW)}</p><p>적용 순손익<br/>{money(r.total?.netKRW)}</p>
        </div>
        {r.covered.map(({ report: b, total, effects, rows, later }) => <div className="space-y-2 text-xs" key={JSON.stringify([b.broker,b.account])}>
          <p className="font-medium text-white">{b.broker} · {scope(b.account)} · {b.status === 'final' ? '신고 확정' : '가계산'} {money(total.netKRW)}</p>
          <p>{b.asOf} 기준 · v{b.version} · 이후 거래 {later ? '있음' : '확인된 건 없음'}</p>
          {effects && <p>양도가액 효과 {money(effects.sale)} · 원가 효과 {money(effects.basis)} · 비용 {money(effects.fee)} · 차이 {money(effects.delta)}</p>}
          {!!rows.length && <div className="overflow-x-auto"><table className="w-full text-right whitespace-nowrap tabular-nums">
            <thead><tr>{['종목','구 앱','원장','증권사','증권사−구 앱'].map(h => <th key={h} className="p-2">{h}</th>)}</tr></thead>
            <tbody>{rows.map(row => <tr key={row.ticker} className="border-t border-gray-700">
              <th className="p-2">{row.ticker}</th>{[row.before, row.after, row.net, row.delta].map((value,i) => <td className="p-2" key={i}>{money(value)}</td>)}
            </tr>)}</tbody></table></div>}
        </div>)}
        {!!r.sales.length && <details><summary>원장 매도별 배분 · {r.sales.length}건</summary>
          {r.sales.map(s => <div key={s.trade.id} className="mt-2 break-all text-xs">
            <p>{s.trade.ticker} · {s.trade.broker} {s.trade.account} · 결제 {s.trade.settlementDate} · {money(s.netKRW)}</p>
            {s.allocations.map(a => <p key={a.lotId}>매수 {a.lotId} · {a.quantity}주 · {money(a.basisKRW)}</p>)}
          </div>)}
        </details>}
        {!!r.allReports.length && <details><summary>누계 이력 · 동일 범위는 확정, 가계산, 원장 순</summary>
          {r.allReports.map((b,i) => <p key={i}>{b.broker} {scope(b.account)} · {b.asOf} v{b.version} · {b.status === 'final' ? '신고 확정' : '가계산'} {money(reportAmounts(b).netKRW)}</p>)}
        </details>}
        {(!r.policy || t.example) && <label className="block text-xs"><input type="checkbox" checked={t.example} onChange={e => t.setExample(e.target.checked)} /> 검산 예시 적용 · 추가 손익과 특례 없이 공제 250만원, 세율 22%, 원 미만 버림</label>}
        {r.policy && <p className="text-xs">연간 공제 {money(r.policy.annualDeductionKRW)} · 세율 {r.policy.ratePct}% · {r.policy.condition === 'review' ? '특례 확인 필요' : r.policy.rounding === 'floor' ? '원 미만 버림' : '원 단위 반올림'}</p>}
        <p className="rounded-md bg-gray-900 p-3 text-white">{r.taxable ? <>과세표준 {money(r.taxable.taxableKRW)} · {r.stale ? '대조 자료 범위' : '기준일'} 예상 세액 <strong>{money(r.taxable.taxKRW)}</strong></> : '세액 미결 · 적용 연도와 증빙을 확인하세요.'}</p>
        {!!r.planned && <p>청산 예정 {r.planned}건 포함 시 예상 세액 {money(r.projection?.taxKRW)} · 새 비용 제외</p>}
        {!!r.warnings.length && <details><summary className="text-warning">미해결 내역</summary>{r.warnings.map((w,i) => <p key={i}>{w}</p>)}</details>}
        {r.balances.map(({sheet,rows},i) => <details key={i}><summary>{sheet.broker} {scope(sheet.account)} · {sheet.asOf} 미매도 잔고</summary>
          {rows.map(p => <p key={p.ticker}>{p.ticker} · {p.quantity}주 · {p.lotCount}행 · {money(p.costKRW)}</p>)}</details>)}
        <p className="text-xs text-gray-400">가계산은 잠정치입니다. 합계만 확인된 경우에도 개별 매수·매도 복원은 미결입니다.</p>
      </>}
    </div>
  </details>;
}
