import { useCallback, useEffect, useRef, useState } from 'react';
import { googleDriveService } from '../services/googleDriveService';
import type { DriveLedger } from '../services/driveLedger';
import type { LedgerControls, LedgerNotice } from '../types/driveLedger';
import { createSaveQueue, type SaveQueue } from '../utils/saveQueue';
import { LedgerConflict } from '../utils/driveLedger';

const busy: LedgerNotice = { kind:'busy', message:'Drive 원장과 버전을 확인하고 있습니다.' };
const offline: LedgerNotice = { kind:'unavailable', message:'원장 확인 실패. 연결과 폴더 권한을 확인하고 다시 여세요. 파일을 생성하지 않았습니다.' };

export function useDriveLedger(progress: (message: string | null) => void) {
  const [storageNotice,setNotice] = useState<LedgerNotice | null>(busy);
  const [savePending,setSavePending] = useState(false);
  const active = useRef<DriveLedger | null>(null);
  const queue = useRef<SaveQueue | null>(null);
  const dirty = useRef<string | undefined>(undefined);
  const edit = useRef(0);
  const localOnly = useRef(false);
  const markLocal = useCallback(() => {
    edit.current++;
    localOnly.current = true;
  },[]);
  const readConfirmed = useCallback(async () => {
    const session = active.current, started = edit.current;
    if (!session) throw new LedgerConflict('원장 연결을 확인하고 다시 여세요.');
    return session.readConfirmed(() => {
      if (active.current !== session || !session.ready) {
        throw new LedgerConflict('원장 연결 또는 충돌을 확인하세요. 미저장 작업을 먼저 내려받고 최신본을 다시 여세요.');
      }
      if (localOnly.current) throw new LedgerConflict('저장하지 않은 편집이 있습니다. 내용을 검토한 뒤 즉시 저장을 요청하고 완료 후 다시 시도하세요.');
      if (dirty.current || queue.current?.getState() === 'saving' || started !== edit.current) {
        throw new LedgerConflict('저장 대기·전송 중이거나 확인 중 변경됐습니다. 저장 완료 후 다시 시도하세요.');
      }
    });
  },[]);
  const close = useCallback(() => {
    active.current?.close();
    active.current = null;
    localOnly.current = false;
    edit.current++;
    queue.current?.dispose();
    queue.current = null;
    dirty.current = undefined;
    setSavePending(false);
  }, []);
  const blockLoad = useCallback(() => {
    if (active.current && !dirty.current) {
      close();
      setNotice(offline);
    }
  },[close]);
  const open = useCallback(async () => {
    if (dirty.current) throw new LedgerConflict('저장 전인 작업을 먼저 내려받으세요.');
    close();
    setNotice(busy);
    const session = googleDriveService.createLedger();
    active.current = session;
    try {
      const text = await session.open();
      if (session !== active.current) throw new LedgerConflict();
      setNotice(session.notice && { ...session.notice, hasLocal: !!dirty.current });
      queue.current = createSaveQueue({
        debounceMs:2000,
        verifyDuplicates:true,
        save: async payload => {
          if (session !== active.current || !session.ready) throw new LedgerConflict();
          progress('저장 중...');
          try {
            await session.save(payload);
            if (session !== active.current) return;
            if (dirty.current === payload && !queue.current?.hasWaiting()) {
              dirty.current = undefined;
              setSavePending(false);
            }
            progress('Google Drive 저장 상태를 확인했습니다.');
          } catch (error) {
            if (session === active.current) {
              progress(null);
              setNotice({ ...(session.notice ?? offline), hasLocal: !!dirty.current });
            }
            throw error;
          }
        },
      });
      return text;
    } catch (e) {
      if (session === active.current) {
        close();
        setNotice(e instanceof LedgerConflict ? {kind:'unavailable',message:e.message} : offline);
      }
      throw e;
    }
  },[close,progress]);
  const request = useCallback((payload: string) => {
    edit.current++;
    if (!active.current?.ready || !queue.current) {
      localOnly.current = true;
      return;
    }
    localOnly.current = false;
    dirty.current = payload;
    setSavePending(true);
    queue.current.request(payload);
  },[]);
  const act = useCallback(async (action: 'start' | 'acknowledge' | 'retry') => {
    const session = active.current;
    if (!session) return;
    setNotice(busy);
    try {
      await session[action]();
      if (session !== active.current) return;
      setNotice(session.notice && { ...session.notice, hasLocal: !!dirty.current });
      if (dirty.current && session.ready) queue.current?.request(dirty.current);
    } catch {
      if (session === active.current) setNotice({ ...(session.notice ?? offline), hasLocal: !!dirty.current });
    }
  },[]);
  useEffect(() => {
    const check = async () => {
      const session = active.current;
      if (!session?.ready) return;
      await session.check();
      if (session === active.current && session.notice) setNotice({ ...session.notice, hasLocal: !!dirty.current });
    };
    const visible = () => { if (document.visibilityState === 'visible') void check(); };
    const leaving = (e: BeforeUnloadEvent) => {
      if (dirty.current || localOnly.current) { e.preventDefault(); e.returnValue = true; }
    };
    window.addEventListener('focus',check);
    window.addEventListener('online',check);
    window.addEventListener('beforeunload',leaving);
    document.addEventListener('visibilitychange',visible);
    return () => {
      window.removeEventListener('focus',check);
      window.removeEventListener('online',check);
      window.removeEventListener('beforeunload',leaving);
      document.removeEventListener('visibilitychange',visible);
      close();
    };
  },[close]);
  const controls: LedgerControls = {
    storageNotice, savePending,
    startLedger: () => act('start'),
    retryLedger: () => act('retry'),
    acknowledgeLegacy: () => act('acknowledge'),
    downloadLedger: which => {
      const content = which === 'local' ? dirty.current : which === 'legacy' ? active.current?.legacy : active.current?.remote;
      if (!content) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([content],{type:'application/json'}));
      a.download = 'am-review-' + which + '-' + crypto.randomUUID() + '.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href),10000);
    },
  };
  return { open, close, request, controls, blockLoad, readConfirmed, markLocal };
}
