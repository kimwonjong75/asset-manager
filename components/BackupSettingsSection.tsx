import React, { useEffect } from 'react';
import { usePortfolio } from '../contexts/PortfolioContext';
import { RETENTION_OPTIONS } from '../types/backup';
import { useConfirm } from '../hooks/useConfirm';
import ConfirmDialog from './common/ConfirmDialog';
import Button from './common/Button';
import { RotateCcw, Trash2 } from 'lucide-react';

const BackupSettingsSection: React.FC = () => {
  const { derived, actions } = usePortfolio();
  const { backupList, backupSettings, isBackingUp, lastBackup, isExporting } = derived;
  const { confirm, confirmRequest } = useConfirm();

  // 설정 탭 진입 시 백업 목록 로드
  useEffect(() => {
    actions.loadBackupList();
  }, []);

  const handleToggle = () => {
    actions.updateBackupSettings({ ...backupSettings, enabled: !backupSettings.enabled });
  };

  const handleRetentionChange = (count: number) => {
    actions.updateBackupSettings({ ...backupSettings, retentionCount: count });
  };

  const handleManualBackup = async () => {
    await actions.performBackup();
  };

  const handleRestore = async (fileId: string, date: string) => {
    const ok = await confirm(`${date} 백업으로 복원하면 현재 데이터가 대체됩니다. 계속하시겠습니까?`, {
      title: '백업 복원', confirmLabel: '복원', tone: 'danger',
    });
    if (!ok) return;
    await actions.restoreBackup(fileId);
  };

  const handleDelete = async (fileId: string, date: string) => {
    const ok = await confirm(`${date} 백업을 삭제하시겠습니까?`, {
      title: '백업 삭제', confirmLabel: '삭제', tone: 'danger',
    });
    if (!ok) return;
    await actions.deleteBackup(fileId);
  };

  const displayTime = (iso: string) => new Date(iso).toLocaleString('ko-KR', { hour12:false });

  return (
    <div className="bg-gray-800 rounded-lg border border-border-subtle">
      {confirmRequest && <ConfirmDialog {...confirmRequest} />}
      {/* 헤더 */}
      <div className="px-6 py-5 border-b border-gray-700">
        <h2 className="text-xl font-bold text-white">데이터 백업 설정</h2>
        <p className="text-gray-400 text-sm mt-1">Drive 백업은 원장과 같은 폴더에 보관됩니다. 수동 백업은 자동 설정과 관계없이 새 사본을 만들며 자동 정리에서 제외됩니다.</p>
      </div>

      <div className="px-6 py-4 space-y-5">
        {/* 자동 백업 토글 */}
        <div className="flex flex-wrap gap-2 items-center justify-between bg-gray-900 rounded-lg p-4">
          <div>
            <span className="text-white font-medium text-sm">자동 백업 (1일 1회)</span>
            <p className="text-gray-400 text-xs mt-0.5">시세 준비가 끝나면 확인된 원장을 백업합니다</p>
          </div>
          <button
            onClick={handleToggle}
            className={`flex-shrink-0 w-12 h-6 rounded-full transition-colors relative ${
              backupSettings.enabled ? 'bg-primary' : 'bg-gray-600'
            }`}
          >
            <span
              className={`absolute top-0.5 w-5 h-5 bg-white rounded-full transition-transform ${
                backupSettings.enabled ? 'left-6' : 'left-0.5'
              }`}
            />
          </button>
        </div>

        {/* 보관 개수 + 마지막 백업 + 수동 백업 */}
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div className="flex items-center gap-3">
            <label className="text-sm text-gray-300">자동 백업 보관 개수</label>
            <select
              value={backupSettings.retentionCount}
              onChange={(e) => handleRetentionChange(Number(e.target.value))}
              className="bg-gray-700 border border-gray-600 rounded-md py-1.5 px-2 text-white text-sm"
            >
              {RETENTION_OPTIONS.map(n => (
                <option key={n} value={n}>최근 {n}개</option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-xs text-gray-400">
              이 기기에서 마지막으로 검증한 백업 · {lastBackup ? `${displayTime(lastBackup.at)} · ${lastBackup.manual ? '수동' : '자동'} · 저장 번호 ${lastBackup.generation}` : '기록 없음'}
            </span>
            <Button variant="primary" onClick={handleManualBackup} loading={isBackingUp}>
              {isBackingUp ? '백업 중...' : '수동 백업'}
            </Button>
          </div>
        </div>

        <div className="border-t border-gray-700 pt-4 space-y-2">
          <h3 className="text-sm font-semibold text-gray-200">독립 사본 · 세무도우미용</h3>
          <p className="text-xs text-gray-400">확인 시각 기준의 원장 JSON과 확인 기록을 ZIP으로 받습니다. 동기화 폴더 밖에 따로 보관하세요.
            일반 JSON으로 보유·거래·세무 자료를 읽을 수 있지만 과거 Drive 파일 연결은 복원되지 않습니다.</p>
          <p className="text-xs text-gray-400">독립 기록과 대조하지 않으면 마지막 본문과 확인 파일이 함께 사라진 경우를 놓칠 수 있습니다.</p>
          <Button variant="secondary" onClick={actions.exportConfirmed} loading={isExporting}>Drive 저장 확인본 내보내기</Button>
        </div>

        {/* 백업 목록 */}
        {backupList.length > 0 && (
          <div>
            <h3 className="text-sm font-semibold text-gray-300 mb-2">백업 목록</h3>
            <div className="space-y-1.5 max-h-48 overflow-y-auto">
              {backupList.map((b) => (
                <div
                  key={b.fileId}
                  className="flex flex-wrap gap-2 items-center justify-between bg-gray-900 rounded px-3 py-2"
                >
                  <span className="text-sm text-gray-200">{b.createdTime ? displayTime(b.createdTime) : b.date} · {b.manual ? '수동' : '자동'}
                    {b.generation && ` · 저장 번호 ${b.generation}`}</span>
                  <div className="flex items-center gap-2">
                    <Button variant="secondary" icon={<RotateCcw />} onClick={() => handleRestore(b.fileId, b.createdTime ? displayTime(b.createdTime) : b.date)}>
                      복원
                    </Button>
                    <Button variant="danger" icon={<Trash2 />} onClick={() => handleDelete(b.fileId, b.createdTime ? displayTime(b.createdTime) : b.date)}>
                      삭제
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {backupList.length === 0 && (
          <p className="text-gray-500 text-sm text-center py-4">저장된 백업이 없습니다.</p>
        )}
      </div>
    </div>
  );
};

export default BackupSettingsSection;
