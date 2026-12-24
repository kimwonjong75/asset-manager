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
  retentionCount?: number; // Preserved for compatibility. No automatic deletion.
}

export const DEFAULT_BACKUP_SETTINGS: BackupSettings = {
  enabled: true,
};

export interface AutoBackupIntent {
  id: string;
  name: string;
  date: string;
  generation: number;
  sourceHash: string;
}

export interface BackupPlan {
  name: string;
  generation: number;
  content: string;
  encoded: string;
  digest: string;
  properties: Record<string,string>;
}

export interface BackupResult {
  outcome?: 'created' | 'resumed' | 'verified';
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
