// Google Drive API 서비스
// Authorization Code Flow + Backend JWT를 사용한 OAuth 인증 및 Drive API 연동

import { decodePortfolio, encodePortfolio } from '../utils/portfolioCodec';

export interface GoogleUser {
  email: string;
  name: string;
  picture?: string;
}

import type { AutoBackupIntent, BackupPlan, BackupResult } from '../types/backup';
import { sha256 } from '../utils/ledgerCodec';
import { DriveLedger } from './driveLedger';
import type { ConfirmedLedger, DriveEntry, DriveStamp } from '../types/driveLedger';
import { bodyProperties, COPY_PREFIX, MANUAL_PREFIX, ensure, generationName, OccupiedId, LEDGER_PREFIX, LEGACY_NAME, receiptName, validId } from '../utils/driveLedger';

import { CLOUD_RUN_BASE_URL } from '../constants/api';
import { createLogger } from '../utils/logger';

const log = createLogger('GoogleDrive');
const DRIVE_FOLDER_ID = import.meta.env?.VITE_DRIVE_FOLDER_ID || '10O5cGNd9QVoAAxR8NdojqI9AD7wj0Q_g';
const AUTH_API_URL = CLOUD_RUN_BASE_URL;

class GoogleDriveService {
  private accessToken: string | null = null;
  private jwtToken: string | null = null;
  private user: GoogleUser | null = null;
  private clientId: string | null = null;
  private isInitialized = false;
  private folderId: string | null = DRIVE_FOLDER_ID;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshPromise: Promise<void> | null = null;
  private onAuthStateChange: ((signedIn: boolean) => void) | null = null;
  setAuthStateChangeCallback(callback: (signedIn: boolean) => void): void {
    this.onAuthStateChange = callback;
  }

  async initialize(clientId: string): Promise<void> {
    if (this.isInitialized) return;

    this.clientId = clientId;

    // Google Identity Services 스크립트 로드
    await this.loadGoogleScripts();

    // 저장된 토큰 확인
    const savedJwt = localStorage.getItem('google_drive_jwt');
    const savedToken = localStorage.getItem('google_drive_access_token');
    const savedUser = localStorage.getItem('google_drive_user');
    const savedTokenExpiry = localStorage.getItem('google_drive_token_expiry');

    if (savedJwt && savedUser) {
      this.jwtToken = savedJwt;
      this.user = JSON.parse(savedUser);

      const now = Date.now();
      const expiryTime = savedTokenExpiry ? parseInt(savedTokenExpiry, 10) : 0;

      if (savedToken && expiryTime > now) {
        // Access Token이 아직 유효
        this.accessToken = savedToken;
        this.scheduleTokenRefresh(expiryTime - now);
        this.isInitialized = true;
        return;
      }

      // Access Token 만료 → 백엔드로 갱신 시도
      try {
        await this.refreshTokenViaBackend();
        this.isInitialized = true;
        return;
      } catch {
        log.info('Backend token refresh failed, keeping JWT/user — re-auth required');
      }

      // 갱신 실패 → access token만 정리, JWT/user는 보존하여 데이터 UI를 유지.
      // useGoogleDriveSync가 user 존재를 감지해 needsReAuth 배너를 표시함.
      this.accessToken = null;
      localStorage.removeItem('google_drive_access_token');
      localStorage.removeItem('google_drive_token_expiry');
    }

    this.isInitialized = true;
  }

  private loadGoogleScripts(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (window.google?.accounts?.oauth2) {
        resolve();
        return;
      }

      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = reject;
      document.head.appendChild(script);
    });
  }

  // Google 로그인 (Authorization Code Flow)
  async signIn(): Promise<GoogleUser> {
    if (!this.clientId) {
      throw new Error('Google Drive service not initialized. Please provide client ID.');
    }

    return new Promise((resolve, reject) => {
      const codeClient = window.google.accounts.oauth2.initCodeClient({
        client_id: this.clientId!,
        scope: 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile openid',
        ux_mode: 'popup',
        callback: async (response: google.accounts.oauth2.CodeResponse) => {
          if (response.error) {
            log.error('OAuth code error:', response.error);
            reject(new Error(response.error));
            return;
          }

          try {
            // Authorization Code를 백엔드로 전송 → JWT + Access Token 수신
            const authResponse = await fetch(`${AUTH_API_URL}/auth/callback`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ code: response.code }),
            });

            if (!authResponse.ok) {
              const errorData = await authResponse.json().catch(() => ({ error: 'Auth callback failed' }));
              throw new Error(errorData.error || 'Auth callback failed');
            }

            const data = await authResponse.json();

            this.jwtToken = data.jwt;
            this.accessToken = data.access_token;
            this.user = data.user;

            const expiresIn = (data.expires_in || 3600) * 1000;
            const expiryTime = Date.now() + expiresIn;

            localStorage.setItem('google_drive_jwt', this.jwtToken!);
            localStorage.setItem('google_drive_access_token', this.accessToken!);
            localStorage.setItem('google_drive_user', JSON.stringify(this.user));
            localStorage.setItem('google_drive_token_expiry', expiryTime.toString());

            this.scheduleTokenRefresh(expiresIn);
            resolve(this.user!);
          } catch (error) {
            log.error('Auth callback error:', error);
            reject(error);
          }
        },
        error_callback: (error: { type: string }) => {
          if (error.type === 'popup_closed') {
            reject(new Error('로그인이 취소되었습니다.'));
          } else {
            reject(new Error(`로그인 팝업 오류: ${error.type}`));
          }
        },
      });

      codeClient.requestCode();
    });
  }

  // 백엔드를 통한 Access Token 갱신 (Refresh Token 사용)
  private refreshTokenViaBackend(): Promise<void> {
    // 동시 갱신 요청 중복 방지
    if (this.refreshPromise) return this.refreshPromise;

    this.refreshPromise = this.doRefreshToken().finally(() => {
      this.refreshPromise = null;
    });

    return this.refreshPromise;
  }

  private async doRefreshToken(): Promise<void> {
    if (!this.jwtToken) throw new Error('No JWT token');

    const response = await fetch(`${AUTH_API_URL}/auth/refresh`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.jwtToken}`,
      },
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({ error: 'Token refresh failed' }));
      throw new Error(errorData.error || 'Token refresh failed');
    }

    const data = await response.json();
    this.accessToken = data.access_token;
    const expiresIn = (data.expires_in || 3600) * 1000;
    const expiryTime = Date.now() + expiresIn;

    localStorage.setItem('google_drive_access_token', this.accessToken!);
    localStorage.setItem('google_drive_token_expiry', expiryTime.toString());

    this.scheduleTokenRefresh(expiresIn);
  }

  // 토큰 만료 전 갱신 스케줄링
  private scheduleTokenRefresh(expiresInMs: number): void {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
    }
    const refreshTime = Math.max(0, expiresInMs - 5 * 60 * 1000); // 5분 전
    this.refreshTimer = setTimeout(() => {
      this.refreshTokenViaBackend().catch(() => {
        log.warn('Scheduled token refresh failed');
        this.clearAuth();
      });
    }, refreshTime);
  }

  // 401 시 재인증: 백엔드를 통한 토큰 갱신 시도
  private async reAuthenticate(): Promise<void> {
    try {
      await this.refreshTokenViaBackend();
    } catch {
      this.clearAuth();
      throw new Error('Re-authentication failed');
    }
  }

  // 인증 정보 제거
  private clearAuth(): void {
    this.accessToken = null;
    this.jwtToken = null;
    this.user = null;
    localStorage.removeItem('google_drive_access_token');
    localStorage.removeItem('google_drive_jwt');
    localStorage.removeItem('google_drive_user');
    localStorage.removeItem('google_drive_token_expiry');
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
    this.onAuthStateChange?.(false);
  }

  // 401 자동 재시도 fetch 래퍼
  private async authenticatedFetch(url: string, options: RequestInit = {}): Promise<Response> {
    if (!this.accessToken) {
      throw new Error('Not authenticated');
    }

    const doFetch = () => fetch(url, {
      ...options,
      headers: {
        ...options.headers,
        Authorization: `Bearer ${this.accessToken}`,
      },
    });

    const response = await doFetch();

    if (response.status === 401) {
      log.info('Got 401, attempting re-authentication...');
      await this.reAuthenticate();
      // 재인증 성공 — 원래 요청 재시도
      return doFetch();
    }

    return response;
  }

  // 로그아웃
  signOut(): void {
    // 백엔드에 Refresh Token 폐기 요청
    if (this.jwtToken) {
      fetch(`${AUTH_API_URL}/auth/revoke`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.jwtToken}`,
        },
      }).catch(() => {});
    }

    // Google Access Token revoke
    if (this.accessToken && window.google?.accounts?.oauth2?.revoke) {
      const token = this.accessToken;
      window.google.accounts.oauth2.revoke(token, () => {});
    }

    this.clearAuth();
  }

  // 로그인 상태 확인
  isSignedIn(): boolean {
    return this.accessToken !== null && this.user !== null;
  }

  // 현재 사용자 정보
  getCurrentUser(): GoogleUser | null {
    return this.user;
  }

  private async files(condition: string): Promise<DriveEntry[]> {
    ensure(validId(this.folderId));
    const result: DriveEntry[] = [];
    let page = '';
    const seen = new Set<string>();
    do {
      ensure(!seen.has(page));
      seen.add(page);
      const params = new URLSearchParams({
        q: `(${condition}) and '${this.folderId}' in parents`, spaces: 'drive', pageSize:'1000',
        fields:'files(id,name,version,modifiedTime,createdTime,trashed,parents,appProperties,sha256Checksum,headRevisionId),nextPageToken,incompleteSearch',
        supportsAllDrives:'true', includeItemsFromAllDrives:'true',
      });
      if (page) params.set('pageToken',page);
      const response = await this.authenticatedFetch('https://www.googleapis.com/drive/v3/files?' + params, {cache:'no-store'});
      if (!response.ok) throw Error('Drive list failed');
      const data = await response.json();
      if (!Array.isArray(data.files) || data.incompleteSearch) throw Error('Incomplete Drive list');
      for (const f of data.files as DriveEntry[]) {
        ensure(f.parents?.includes(this.folderId) && validId(f.id));
        result.push(f);
      }
      page = data.nextPageToken ?? '';
    } while (page);
    return result;
  }

  private async readRaw(id: string): Promise<ArrayBuffer> {
    ensure(validId(id));
    const response = await this.authenticatedFetch(
      `https://www.googleapis.com/drive/v3/files/${id}?alt=media&supportsAllDrives=true`, {cache:'no-store'});
    if (!response.ok) throw Error('Drive read failed');
    return response.arrayBuffer();
  }

  private async readContent(id: string) {
    return decodePortfolio(new TextDecoder().decode(await this.readRaw(id)));
  }

  private async createContent(content: string, name: string, id?: string, appProperties?: Record<string,string>) {
    ensure(validId(this.folderId) && (name.startsWith(COPY_PREFIX) || name.startsWith(MANUAL_PREFIX) || (name.startsWith(LEDGER_PREFIX) && validId(id))));
    const metadata = { id, name, parents:[this.folderId], mimeType:'application/json', appProperties };
    const boundary = 'am_' + crypto.randomUUID();
    const type = 'multipart/related; boundary=' + boundary;
    const body = new Blob([
      '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n',
      JSON.stringify(metadata),
      '\r\n--' + boundary + '\r\nContent-Type: application/octet-stream\r\n\r\n',
      content, '\r\n--' + boundary + '--\r\n',
    ], {type});
    const response = await this.authenticatedFetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,version,modifiedTime,sha256Checksum,headRevisionId',
      {method:'POST',headers:{'Content-Type':type},body});
    if (response.status === 409) throw new OccupiedId();
    if (!response.ok) throw Error('Drive creation failed');
    const saved = await response.json();
    ensure(validId(saved?.id) && (!id || saved.id === id));
    return saved as DriveStamp;
  }

  private async reserveIds(count: number): Promise<string[]> {
    const response = await this.authenticatedFetch(
      'https://www.googleapis.com/drive/v3/files/generateIds?space=drive&type=files&count=' + count, {cache:'no-store'});
    if (!response.ok) throw Error('Cannot reserve Drive IDs');
    const data = await response.json();
    ensure(Array.isArray(data.ids) && data.ids.length === count && data.ids.every(validId));
    return data.ids as string[];
  }

  createLedger(): DriveLedger {
    ensure(validId(this.folderId));
    const key = 'am-v2-high-water-' + this.folderId;
    return new DriveLedger({
      list: () => this.files(`name = '${LEGACY_NAME}' or name contains '${LEDGER_PREFIX}'`),
      folder:this.folderId,
      intent: operation => {
        try { return JSON.parse(localStorage.getItem(key+'-intent-'+operation) ?? 'null') ?? undefined; }
        catch { return undefined; }
      },
      remember: (operation,intent) => {
        const slot = key+'-intent-'+operation;
        try {
          if (intent) localStorage.setItem(slot, JSON.stringify(intent));
          else localStorage.removeItem(slot);
        } catch { /* Without a local intent, a new session cannot finish an interrupted upload. */ }
      },
      readRaw: id => this.readRaw(id),
      ids: count => this.reserveIds(count),
      create: ({commit:c,encoded,digest}) => this.createContent(encoded,generationName(c.generation),c.id,bodyProperties(c,digest)),
      confirm: (c,link) => this.createContent(JSON.stringify(link),receiptName(c.generation),c.receipt,link),
      watermark: () => {
        try {
          const raw = localStorage.getItem(key);
          if (raw) return JSON.parse(raw);
        } catch { /* Drive chain remains authoritative with storage disabled. */ }
      },
      mark: (generation,id,pair) => {
        try {
          const last = JSON.parse(localStorage.getItem(key) ?? 'null');
          if (!last || last.generation < generation || (last.id === id && !last.pair)) localStorage.setItem(key,JSON.stringify({generation,id,pair}));
        } catch { /* Optional cross-tab hint. */ }
      },
    });
  }

  private async planBackup(name: string, copy: ConfirmedLedger, content = copy.content,
    generation = copy.generation, sourceHash = copy.bodySHA256): Promise<BackupPlan> {
    const encoded = encodePortfolio(content);
    return {
      name, generation, content, encoded, digest:await sha256(encoded),
      properties:{generation:String(generation),ledger:copy.ledgerId,sourceHash,jsonHash:await sha256(content)},
    };
  }

  private async matchesBackup(row: DriveEntry, plan: BackupPlan) {
    if (row.trashed || row.parents.length !== 1 || row.parents[0] !== this.folderId ||
        !row.createdTime || !Number.isFinite(Date.parse(row.createdTime)) ||
        (row.sha256Checksum && row.sha256Checksum !== plan.digest) ||
        !Object.entries(plan.properties).every(([k,v])=>row.appProperties?.[k]===v)) return false;
    const bytes = await this.readRaw(row.id);
    // Treat a transient bad download as an error, not permission to upload another file.
    ensure(await sha256(bytes) === plan.digest && decodePortfolio(new TextDecoder().decode(bytes)) === plan.content,
      '백업 재조회 결과가 다릅니다. 파일을 보존했습니다. 연결과 백업 목록을 확인하세요.');
    return true;
  }

  private async inspectBackup(name: string, id: string, plan: BackupPlan) {
    const rows = await this.files(`name = '${name}' and trashed = false`);
    const row = rows.find(f=>f.id===id && f.name===name);
    ensure(row && await this.matchesBackup(row,plan),
      '백업 위치·저장 번호·해시를 확인하지 못했습니다. 재접속해 다시 확인하세요.');
    return row;
  }

  private async finishBackup(copy: ConfirmedLedger, plan: BackupPlan, staged: DriveEntry,
    manual: boolean, outcome: BackupResult['outcome']): Promise<BackupResult> {
    const {id} = staged;
    await copy.recheck();
    copy.assertLocal();
    if (staged.name !== plan.name) {
      ensure(staged.name === plan.name + '.pending');
      const published = await this.authenticatedFetch(
        `https://www.googleapis.com/drive/v3/files/${id}?supportsAllDrives=true&fields=id`,
        {method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:plan.name})});
      if (!published.ok || (await published.json()).id !== id) throw Error('Backup publication failed');
    }
    const done = await this.inspectBackup(plan.name,id,plan);
    ensure(staged.headRevisionId===done.headRevisionId && staged.createdTime===done.createdTime && done.createdTime,
      '백업이 확인 중 변경되었습니다. 기존 사본을 보존했습니다.');
    await copy.recheck();
    copy.assertLocal();
    return {fileId:id,at:new Date(done.createdTime).toISOString(),generation:plan.generation,manual,outcome};
  }

  private async uploadBackup(copy: ConfirmedLedger, plan: BackupPlan, id?: string) {
    const pending = plan.name + '.pending';
    await copy.recheck();
    copy.assertLocal();
    const uploaded = await this.createContent(plan.encoded,pending,id,plan.properties);
    const staged = await this.inspectBackup(pending,uploaded.id,plan);
    ensure(!uploaded.headRevisionId || uploaded.headRevisionId===staged.headRevisionId);
    return this.finishBackup(copy,plan,staged,!id,'created');
  }

  private async dailyBackup(date: string, copy: ConfirmedLedger): Promise<BackupResult> {
    const key = 'am-auto-intent-v1-' + this.folderId + '-' + copy.ledgerId;
    const stored = localStorage.getItem(key);
    const intent: AutoBackupIntent | null = stored ? JSON.parse(stored) : null;
    const validName = (name: string, day: string) => name.startsWith(COPY_PREFIX + day + '-') &&
      /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\.json$/i.test(name.slice(COPY_PREFIX.length+11));
    if (intent) ensure(validId(intent.id) && /^\d{4}-\d{2}-\d{2}$/.test(intent.date) &&
      validName(intent.name,intent.date) && Number.isSafeInteger(intent.generation) &&
      /^[a-f0-9]{64}$/.test(intent.sourceHash),'백업 작업 기록을 확인할 수 없어 중단했습니다.');
    const rows = await this.files(`name contains '${COPY_PREFIX}' and trashed = false`);
    // Listing can lag behind a successful rename. Resolve the last known file first,
    // even if a different, older staging file is already visible in the same folder.
    if (intent?.date===date && !rows.some(f=>f.id===intent.id)) {
      const exact = await this.files(`(name = '${intent.name}' or name = '${intent.name}.pending') and trashed = false`);
      const known = exact.find(f=>f.id===intent.id);
      if (known) rows.push(known);
    }
    const candidates = rows.filter(f=>f.appProperties?.ledger===copy.ledgerId)
      .sort((a,b)=>(b.createdTime ?? '').localeCompare(a.createdTime ?? ''));
    const recover = async (day: string) => {
      // A confirmed daily file takes precedence over any leftover staging file.
      for (const pending of [false,true]) {
        for (const row of candidates) {
          if (row.name.endsWith('.pending')!==pending) continue;
          const name = row.name.replace(/\.pending$/,'');
          if (!validName(name,day)) continue;
          const sourceHash = row.appProperties?.sourceHash;
          const generation = Number(row.appProperties?.generation);
          if (!sourceHash || !Number.isSafeInteger(generation)) continue;
          if (pending && (generation!==copy.generation || sourceHash!==copy.bodySHA256)) continue;
          if (pending && intent?.date===day && row.id!==intent.id && !rows.some(f=>f.id===intent.id)) continue;
          const content = await copy.sourceAt(generation,sourceHash);
          if (!content) continue;
          const plan = await this.planBackup(name,copy,content,generation,sourceHash);
          if (!await this.matchesBackup(row,plan)) continue;
          if (day===date) {
            // Also remember a validated pre-upgrade file before resuming its rename.
            const known: AutoBackupIntent = {id:row.id,name,date,generation,sourceHash};
            localStorage.setItem(key,JSON.stringify(known));
          }
          return this.finishBackup(copy,plan,row,false,pending?'resumed':'verified');
        }
      }
    };
    if (intent && intent.date < date && candidates.some(f=>f.id===intent.id && f.name===intent.name+'.pending')) {
      await recover(intent.date);
    }
    const existing = await recover(date);
    if (existing) return existing;
    const previous = intent?.date===date ? intent : null;
    let next: AutoBackupIntent;
    if (previous && !rows.some(f=>f.id===previous.id)) {
      // Lost response or delayed listing. A replay can only create the original reserved ID.
      ensure(previous.generation===copy.generation && previous.sourceHash===copy.bodySHA256,
        '이전 백업의 전송 결과를 확인 중입니다. 재접속해 확인하세요.');
      next = previous;
    } else {
      const [id] = await this.reserveIds(1);
      ensure(validId(id));
      next = {id,name:COPY_PREFIX + date + '-' + crypto.randomUUID() + '.json',
        date,generation:copy.generation,sourceHash:copy.bodySHA256};
      localStorage.setItem(key,JSON.stringify(next));
    }
    const plan = await this.planBackup(next.name,copy);
    try {
      return await this.uploadBackup(copy,plan,next.id);
    } catch (error) {
      if (!(error instanceof OccupiedId)) throw error;
      // The first POST won. Never fall back to another ID if the result is still invisible.
      const found = await this.files(`(name = '${plan.name}' or name = '${plan.name}.pending') and trashed = false`);
      const row = found.find(f=>f.id===next.id);
      ensure(row && await this.matchesBackup(row,plan),'백업 전송 결과를 확인하지 못했습니다. 재접속해 확인하세요.');
      return this.finishBackup(copy,plan,row,false,row.name===plan.name?'verified':'resumed');
    }
  }

  async createBackup(date: string, copy: ConfirmedLedger, manual: boolean): Promise<BackupResult> {
    ensure(/^\d{4}-\d{2}-\d{2}$/.test(date) && validId(copy.ledgerId) && validId(this.folderId));
    if (manual) {
      const name = MANUAL_PREFIX + date + '-' + crypto.randomUUID() + '.json';
      return this.uploadBackup(copy,await this.planBackup(name,copy));
    }
    const run = () => this.dailyBackup(date,copy);
    return globalThis.navigator?.locks
      ? navigator.locks.request('am-auto-' + this.folderId + '-' + copy.ledgerId,run)
      : run();
  }
  async listBackups() {
    const rows = await this.files(`(name contains '${COPY_PREFIX}' or name contains '${MANUAL_PREFIX}') and trashed = false`);
    return rows.filter(f => {
      const prefix = f.name.startsWith(MANUAL_PREFIX) ? MANUAL_PREFIX : COPY_PREFIX;
      return !f.trashed && f.name.startsWith(prefix) && /^\d{4}-\d{2}-\d{2}-[\da-f-]{36}\.json$/i.test(f.name.slice(prefix.length));
    });
  }
  async readBackup(id: string) {
    const row = (await this.listBackups()).find(f=>f.id===id);
    ensure(row);
    const content = await this.readContent(id);
    const hash = row.appProperties?.jsonHash;
    if (hash || row.name.startsWith(MANUAL_PREFIX)) ensure(hash && hash===await sha256(content));
    return content;
  }
  async deleteBackup(id: string) {
    ensure((await this.listBackups()).some(f => f.id === id));
    const response = await this.authenticatedFetch(
      `https://www.googleapis.com/drive/v3/files/${id}?supportsAllDrives=true`, {method:'DELETE'});
    if (!response.ok) throw Error('Backup deletion failed');
  }
}

// 싱글톤 인스턴스
export const googleDriveService = new GoogleDriveService();

// 타입 선언
declare global {
  interface Window {
    google: {
      accounts: {
        oauth2: {
          initCodeClient: (config: {
            client_id: string;
            scope: string;
            ux_mode: 'popup' | 'redirect';
            callback: (response: google.accounts.oauth2.CodeResponse) => void;
            error_callback?: (error: { type: string }) => void;
            login_hint?: string;
            redirect_uri?: string;
          }) => google.accounts.oauth2.CodeClient;
          revoke: (token: string, callback: () => void) => void;
        };
      };
    };
  }

  namespace google {
    namespace accounts {
      namespace oauth2 {
        interface CodeClient {
          requestCode: () => void;
        }
        interface CodeResponse {
          code: string;
          scope: string;
          error?: string;
          error_description?: string;
          error_uri?: string;
        }
      }
    }
  }
}
