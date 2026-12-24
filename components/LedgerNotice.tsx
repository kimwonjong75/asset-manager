import { useState } from 'react';
import type { LedgerDialogProps } from '../types/driveLedger';

const secondary = 'rounded-md border border-gray-600 px-3 py-2 text-gray-200 hover:bg-gray-700';
const primary = 'rounded-md bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-500 disabled:opacity-40';

export default function LedgerNotice({ notice, controls }: LedgerDialogProps) {
  const [confirmed, setConfirmed] = useState(false);
  const first = notice.kind === 'start';
  const conflict = notice.kind === 'legacy';
  const busy = notice.kind === 'busy';
  return <main className="flex-1 overflow-y-auto p-5">
    <section role={busy ? 'status' : 'alert'} className="mx-auto mt-10 max-w-xl space-y-4 rounded-xl border border-gray-700 bg-gray-800 p-5 text-sm text-gray-200">
      <h2 className="text-lg font-semibold text-white">{busy ? '원장 확인 중' : first ? '새 저장소로 전환' : '저장 중단 · 원장 확인 필요'}</h2>
      <p>{notice.message}</p>
      {notice.changes?.map(change => <p key={change} className="font-mono text-xs">{change}</p>)}
      {first && <p>기존 portfolio.json은 유지됩니다. 최신 원본을 새 저장소에 복사한 뒤 이 버전의 거래만 새 저장소에 저장합니다. 여러 PC 중 한 곳에서만 시작하세요.</p>}
      {conflict && <p>이전 PC의 입력을 멈추고 계좌별 거래와 수량을 대조하세요. 계속하면 구버전 변경분은 별도 보관됩니다. 신버전에 누락된 거래는 증빙을 확인해 한 번만 입력하세요.</p>}
      {notice.hasLocal && <p className="text-warning">전송되지 않은 작업이 있습니다. 이 탭을 닫거나 새로고침하기 전에 작업 사본을 내려받으세요.</p>}
      {!busy && <div className="flex flex-wrap gap-2">
        {notice.hasLocal && <button className={secondary} onClick={() => controls.downloadLedger('local')}>미저장 작업 다운로드</button>}
        {(first || conflict) && <button className={secondary} onClick={() => controls.downloadLedger('legacy')}>구버전 원본 다운로드</button>}
        {conflict && <button className={secondary} onClick={() => controls.downloadLedger('remote')}>신버전 기준본 다운로드</button>}
      </div>}
      {(first || conflict) && <>
        <label className="block"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)}/> {first ? '최신 원본을 백업하고 확인했습니다.' : '두 사본의 차이를 확인했습니다. 거래를 자동 합산하지 않습니다.'}</label>
        <button className={primary} disabled={!confirmed} onClick={first ? controls.startLedger : controls.acknowledgeLegacy}>
          {first ? '원본을 유지하고 분리 저장 시작' : '구버전 변경본 보관 후 신버전 계속'}
        </button>
      </>}
      {notice.kind === 'retry' && <button className={primary} onClick={controls.retryLedger}>원격 버전 확인 후 재시도</button>}
      {!first && !busy && <button className={secondary} onClick={() => window.location.reload()}>최신본 다시 열기</button>}
    </section>
  </main>;
}
