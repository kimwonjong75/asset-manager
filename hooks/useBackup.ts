import { useState, useCallback, useRef } from 'react';
import { googleDriveService } from '../services/googleDriveService';
import { type BackupDependencies, type BackupResult, type BackupInfo, type BackupSettings, DEFAULT_BACKUP_SETTINGS } from '../types/backup';
import { COPY_PREFIX, MANUAL_PREFIX, LedgerConflict } from '../utils/driveLedger';
import { confirmedArchive } from '../utils/confirmedArchive';
import { createLogger } from '../utils/logger';
import { localDateString } from '../utils/localDate';

const log = createLogger('Backup');

const LS_KEY_SETTINGS = 'asset-manager-backup-settings';
const LAST_VERIFIED = 'asset-manager-v2-last-verified-backup';
function lastVerified(): BackupResult | null {
  try {
    const result = JSON.parse(localStorage.getItem(LAST_VERIFIED) ?? 'null');
    return result?.fileId && Number.isSafeInteger(result.generation) && Number.isFinite(Date.parse(result.at)) ? result : null;
  } catch { return null; }
}
const LS_KEY_LAST_DATE = 'asset-manager-v2-last-backup-date';

function loadSettings(): BackupSettings {
  try {
    const stored = localStorage.getItem(LS_KEY_SETTINGS);
    if (stored) return JSON.parse(stored);
  } catch { /* ignore */ }
  return DEFAULT_BACKUP_SETTINGS;
}

function saveSettings(s: BackupSettings) {
  localStorage.setItem(LS_KEY_SETTINGS, JSON.stringify(s));
}

function extractDateFromFileName(name: string): string {
  const match = name.slice(name.startsWith(MANUAL_PREFIX) ? MANUAL_PREFIX.length : COPY_PREFIX.length).match(/^(\d{4}-\d{2}-\d{2})-/);
  return match ? match[1] : '';
}

export function useBackup({ isSignedIn, readConfirmed, onError, onProgress }: BackupDependencies) {
  const [lastBackup,setLastBackup] = useState(lastVerified);
  const [isExporting,setExporting] = useState(false);
  const exporting = useRef(false);
  const listing = useRef(0);
  const [backupSettings, setBackupSettings] = useState<BackupSettings>(loadSettings);
  const [backupList, setBackupList] = useState<BackupInfo[]>([]);
  const [isBackingUp, setIsBackingUp] = useState(false);
  const [isLoadingList, setIsLoadingList] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const isRunningRef = useRef(false);

  const updateSettings = useCallback((s: BackupSettings) => {
    setBackupSettings(s);
    saveSettings(s);
  }, []);

  const cleanupOldBackups = useCallback(async (retentionCount: number) => {
    try {
      const files = await googleDriveService.listBackups();
      const backups = files
        .filter(f => f.name.startsWith(COPY_PREFIX))
        .map(f => ({ ...f, date: extractDateFromFileName(f.name) }))
        .filter(f => f.date)
        .sort((a,b)=>(b.createdTime ?? b.date).localeCompare(a.createdTime ?? a.date)); // 최신순

      if (backups.length > retentionCount) {
        const toDelete = backups.slice(retentionCount);
        for (const file of toDelete) {
          await googleDriveService.deleteBackup(file.id);
          log.info(`오래된 백업 삭제: ${file.name}`);
        }
      }
    } catch (err) {
      log.error('백업 정리 실패',err instanceof Error ? err.name : 'cleanup');
    }
  },[]);

  // 백업 목록 조회
  const loadBackupList = useCallback(async () => {
    if (!isSignedIn) return;
    const ticket = ++listing.current;
    setIsLoadingList(true);
    try {
      const files = await googleDriveService.listBackups();
      const list: BackupInfo[] = files
        .map(f => ({
          fileId: f.id,
          fileName: f.name,
          date: extractDateFromFileName(f.name),
          createdTime: f.createdTime,
          generation: Number(f.appProperties?.generation) || undefined,
          manual: f.name.startsWith(MANUAL_PREFIX),
        }))
        .filter(f => f.date)
        .sort((a,b)=>(b.createdTime ?? b.date).localeCompare(a.createdTime ?? a.date));
      if (ticket === listing.current) setBackupList(list);
    } catch (err) {
      log.error('백업 목록 조회 실패',err instanceof Error ? err.name : 'list');
    } finally {
      if (ticket === listing.current) setIsLoadingList(false);
    }
  }, [isSignedIn]);

  const performBackup = useCallback(async (manual = false) => {
    if (!isSignedIn || isRunningRef.current) return;
    const settings = loadSettings();
    const today = localDateString();
    if (!manual && (!settings.enabled || localStorage.getItem(LS_KEY_LAST_DATE) === today)) return;
    isRunningRef.current = true;
    setIsBackingUp(true);
    if (manual) onError(null);
    try {
      const copy = await readConfirmed();
      const result = await googleDriveService.createBackup(today,copy,manual);
      setLastBackup(result);
      try {
        localStorage.setItem(LAST_VERIFIED, JSON.stringify(result));
        if (!manual) localStorage.setItem(LS_KEY_LAST_DATE,today);
      } catch { log.warn('백업 시각 로컬 기록 실패'); }
      if (manual) onProgress('Drive 수동 백업을 다시 읽어 저장 번호 ' + result.generation + '과 내용을 확인했습니다.');
      else await cleanupOldBackups(settings.retentionCount);
      await loadBackupList();
    } catch (err) {
      if (manual) onError(err instanceof LedgerConflict ? err.message :
        '수동 백업을 확인하지 못했습니다. 연결과 백업 목록을 확인한 후 다시 시도하세요. 이전 백업은 유지됩니다.');
      log.error('백업 실패',err instanceof Error ? err.name : 'backup');
    } finally {
      isRunningRef.current = false;
      setIsBackingUp(false);
    }
  },[isSignedIn,readConfirmed,cleanupOldBackups,loadBackupList,onError,onProgress]);

  const exportConfirmed = useCallback(async () => {
    if (exporting.current) return;
    if (!isSignedIn) { onError('Drive 로그인과 저장 상태를 확인하세요.'); return; }
    exporting.current = true;
    setExporting(true);
    onError(null);
    try {
      const copy = await readConfirmed();
      const archive = await confirmedArchive(copy);
      copy.assertLocal();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(archive.blob);
      link.download = archive.fileName;
      try { link.click(); }
      finally { setTimeout(()=>URL.revokeObjectURL(link.href),10000); }
      onProgress('저장 번호 ' + copy.generation + ' 확인본과 기록의 다운로드를 요청했습니다. ZIP을 동기화 폴더 밖에 보관하세요.');
    } catch (err) {
      onError(err instanceof LedgerConflict ? err.message :
        'Drive 확인본을 발급하지 못했습니다. 연결·원장 상태를 확인한 뒤 다시 시도하세요.');
    } finally {
      exporting.current = false;
      setExporting(false);
    }
  },[isSignedIn,readConfirmed,onError,onProgress]);

  // 호출부가 restoreFromPayload에서 검증 후 적용한다.
  const restoreBackup = useCallback(async (fileId: string): Promise<string | null> => {
    if (!isSignedIn) return null;
    setIsRestoring(true);
    try {
      const content = await googleDriveService.readBackup(fileId);
      return content;
    } catch (err) {
      log.error('복원 실패', err instanceof Error ? err.name : 'restore');
      return null;
    } finally {
      setIsRestoring(false);
    }
  }, [isSignedIn]);

  // 단일 백업 삭제
  const deleteBackup = useCallback(async (fileId: string) => {
    if (!isSignedIn) return;
    try {
      await googleDriveService.deleteBackup(fileId);
      setBackupList(prev => prev.filter(b => b.fileId !== fileId));
    } catch (err) {
      log.error(' 삭제 실패:', err);
    }
  }, [isSignedIn]);

  return {
    lastBackup, isExporting, exportConfirmed,
    backupSettings,
    updateSettings,
    backupList,
    isBackingUp,
    isLoadingList,
    isRestoring,
    performBackup,
    loadBackupList,
    restoreBackup,
    deleteBackup,
  };
}
