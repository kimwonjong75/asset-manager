export interface BackupInfo {
  fileId: string;
  fileName: string;
  date: string;        // YYYY-MM-DD (파일명에서 추출)
  createdTime?: string;
  generation?: number;
  manual?: boolean;
}

export interface BackupSettings {
  enabled: boolean;
  retentionCount: number;
}

export const DEFAULT_BACKUP_SETTINGS: BackupSettings = {
  enabled: true,
  retentionCount: 10,
};

export const RETENTION_OPTIONS = [3, 5, 7, 10] as const;

export interface BackupResult {
  at: string;
  generation: number;
  manual: boolean;
  fileId: string;
}
export interface BackupDependencies {
  isSignedIn: boolean;
  readConfirmed: import('./driveLedger').ReadConfirmed;
  onError: (message: string | null) => void;
  onProgress: (message: string | null) => void;
}
