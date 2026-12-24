import { useCallback, useEffect, useRef, useState } from 'react';
import { googleDriveService, GoogleUser } from '../services/googleDriveService';
import { useDriveLedger } from './useDriveLedger';
import { parsePortfolioPayload, type ParsedPortfolioPayload, portfolioFile } from '../utils/parsePortfolioPayload';
import { applyRestoredAlertSettings, readStoredAlertSettings } from '../utils/alertSettingsStorage';
import { type PortfolioSaveSnapshot } from '../types/portfolioSave';
import { localDateString } from '../utils/localDate';
import { createLogger } from '../utils/logger';

const log = createLogger('DriveSync');

interface UseGoogleDriveSyncOptions {
  onError?: (msg: string) => void;
  onSuccessMessage?: (msg: string | null) => void;
}

export function useGoogleDriveSync(options: UseGoogleDriveSyncOptions = {}) {
  const [isSignedIn, setIsSignedIn] = useState<boolean>(false);
  const [googleUser, setGoogleUser] = useState<GoogleUser | null>(null);
  const [isInitializing, setIsInitializing] = useState<boolean>(true);
  const [needsReAuth, setNeedsReAuth] = useState<boolean>(false);
  // options를 ref로 관리하여 의존성 제거
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });

  const progress = useCallback((msg: string | null) => optionsRef.current.onSuccessMessage?.(msg), []);
  const { open, close, request, controls, blockLoad, readConfirmed, markLocal } = useDriveLedger(progress);

  useEffect(() => {
    const init = async () => {
      try {
        const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID;
        if (clientId) {
          // 인증 상태 변경 콜백 등록 (401 재인증 실패 시 데이터 유지 + 재로그인 배너)
          googleDriveService.setAuthStateChangeCallback((signedIn) => {
            if (!signedIn) {
              setNeedsReAuth(true);
              // isSignedIn은 유지 → 데이터와 UI를 보존
              optionsRef.current.onError?.('세션이 만료되었습니다. 다시 로그인해주세요.');
            }
          });
          await googleDriveService.initialize(clientId);
          if (googleDriveService.isSignedIn()) {
            setIsSignedIn(true);
            setGoogleUser(googleDriveService.getCurrentUser());
          } else if (googleDriveService.getCurrentUser()) {
            // 토큰 갱신 실패로 access token은 없지만 JWT/user는 보존됨.
            // 데이터 UI를 유지하면서 "세션 만료" 배너로 재로그인 유도.
            // (페이지 reload 후 백엔드 일시 장애 등으로 로그아웃 화면이 뜨는 문제 방지)
            setIsSignedIn(true);
            setGoogleUser(googleDriveService.getCurrentUser());
            setNeedsReAuth(true);
          }
        }
      } catch (e) {
        // 초기화 실패를 **삼키지 않는다**. 여기서 조용히 넘어가면 사용자는 이유 없이
        // 로그아웃 상태가 되고 로그조차 없어 원인 추적이 불가능해진다.
        // (UI 흐름은 그대로 유지 — finally 가 isInitializing 을 풀어 앱은 계속 뜬다)
        log.error('Drive 초기화 실패:', e);
      } finally {
        setIsInitializing(false);
      }
    };
    init();
  }, []);

  const handleSignIn = useCallback(async (): Promise<GoogleUser> => {
    const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID;
    if (!clientId) {
      optionsRef.current.onError?.('Google Client ID가 설정되지 않았습니다. .env 파일에 VITE_GOOGLE_CLIENT_ID를 추가해주세요.');
      throw new Error('Missing Google Client ID');
    }
    await googleDriveService.initialize(clientId);
    const user = await googleDriveService.signIn();
    setIsSignedIn(true);
    setGoogleUser(user);
    setNeedsReAuth(false);
    optionsRef.current.onSuccessMessage?.(`${user.email} 계정으로 로그인되었습니다.`);
    return user;
  }, []);

  const handleSignOut = useCallback(() => {
    close();
    googleDriveService.signOut();
    setIsSignedIn(false);
    setGoogleUser(null);
    optionsRef.current.onSuccessMessage?.('로그아웃되었습니다. Google Drive 로그인 후 다시 이용해주세요.');
  }, [close]);

  const loadFromGoogleDrive = useCallback(async (): Promise<ParsedPortfolioPayload> => {
    const data = parsePortfolioPayload(await open());
    if (data.tableLayout && typeof data.tableLayout === 'object') {
      try {
        if (Array.isArray(data.tableLayout.columns)) {
          localStorage.setItem('asset-manager-column-config-v1', JSON.stringify(data.tableLayout.columns));
        }
        if (data.tableLayout.fixedWidths && typeof data.tableLayout.fixedWidths === 'object') {
          localStorage.setItem('asset-manager-fixed-column-widths-v1', JSON.stringify(data.tableLayout.fixedWidths));
        }
        window.dispatchEvent(new CustomEvent('table-layout-restored', { detail: data.tableLayout }));
      } catch { /* ignore */ }
    } else if (Array.isArray(data.columnConfig)) {
      try {
        localStorage.setItem('asset-manager-column-config-v1', JSON.stringify(data.columnConfig));
        window.dispatchEvent(new CustomEvent('column-config-restored', { detail: data.columnConfig }));
      } catch { /* ignore */ }
    }

    // 알림 규칙 설정 복원 — localStorage 반영 + 'alert-settings-restored' 이벤트로 useAutoAlert 동기화.
    // 저장본에 alertSettings가 없으면(구 페이로드) 아무것도 하지 않고 로컬 설정을 유지한다.
    applyRestoredAlertSettings(data.alertSettings);

    optionsRef.current.onSuccessMessage?.('Google Drive에서 포트폴리오를 불러왔습니다.');
    return data;
  }, [open]);

  /**
   * 전 도메인 **완전한 스냅샷 1개**를 받아 Drive 에 쓴다(부분 저장 없음).
   * 예전 12개 위치 인자에서 객체로 바뀌었다 — 순서 착오로 도메인이 뒤바뀌던 위험 제거.
   * 스냅샷을 조립하는 책임은 호출부(`usePortfolioData.commitPortfolio`)에 있다.
   */
  const autoSave = useCallback(async (snapshot: PortfolioSaveSnapshot) => {
    if (!isSignedIn || needsReAuth) {
      markLocal();
      if (!isSignedIn) optionsRef.current.onError?.('Google Drive 로그인 후 저장할 수 있습니다.');
      return;
    }
    // 테이블 레이아웃 — UI 환경설정이므로 localStorage에서 읽어 페이로드에 포함
    // 신규 필드 tableLayout = { columns, fixedWidths }
    // 레거시 필드 columnConfig는 한 릴리스 동안 함께 저장 (구 버전 클라이언트 읽기 호환)
    let columnConfig: unknown = undefined;
    let fixedWidths: unknown = undefined;
    try {
      const raw = localStorage.getItem('asset-manager-column-config-v1');
      if (raw) columnConfig = JSON.parse(raw);
    } catch { /* ignore */ }
    try {
      const raw = localStorage.getItem('asset-manager-fixed-column-widths-v1');
      if (raw) fixedWidths = JSON.parse(raw);
    } catch { /* ignore */ }
    const tableLayout = { columns: columnConfig, fixedWidths };

    // 알림 규칙 설정 — 테이블 레이아웃과 동일하게 localStorage에서 읽어 페이로드에 포함.
    // 값이 없으면 키를 싣지 않아 구 저장본의 alertSettings를 실수로 지우지 않는다(로드 측도 부재 시 무시).
    // ⚠️ 이 3개(columnConfig·tableLayout·alertSettings)는 **스냅샷 인자 밖의 숨은 입력**이다.
    //    상태 소유권이 각각 localStorage/useAutoAlert 에 있어 아직 스냅샷에 못 넣었다(5-B 과제).
    //    payload 조립을 여기 한 곳으로 모아 두었으니, 옮길 때도 여기만 보면 된다.
    const alertSettings = readStoredAlertSettings();

    const exportData = {
      ...portfolioFile(snapshot),
      ...(columnConfig === undefined ? {} : { columnConfig }),
      ...(columnConfig === undefined && fixedWidths === undefined ? {} : { tableLayout }),
      ...(alertSettings === undefined ? {} : { alertSettings }),
      // P4: 로컬(KST) 달력일 — UTC 기준이면 KST 자정~09:00 사이 저장이 "어제"로 찍혀
      // 아래 usePortfolioData의 하루 1회 게이팅 비교와 하루 어긋날 수 있다(RULES.md §8).
      lastUpdateDate: localDateString(),
    };
    // P7: 미니파이(pretty-print 제거). 디바운스·코얼레싱·중복 스킵·pending 재저장은 큐가 처리.
    const portfolioJSON = JSON.stringify(exportData);
    request(portfolioJSON);
  }, [isSignedIn, needsReAuth, request, markLocal]);

  return {
    isSignedIn,
    googleUser,
    isInitializing,
    needsReAuth,
    handleSignIn,
    handleSignOut,
    loadFromGoogleDrive,
    autoSave, controls, blockLoad, readConfirmed, markLocal,
  };
}
