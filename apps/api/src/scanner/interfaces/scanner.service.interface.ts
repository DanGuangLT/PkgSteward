import type {
  IRefreshProjectResult,
  IScanJob,
  IScanResult,
  IScanStart,
  IScanVerifyResult,
} from '@/scanner/interfaces/scanner.types';

export interface IScannerService {
  hasRunningScan(): boolean;
  startScan(): IScanStart;
  getActiveScan(): IScanJob | null;
  getScan(scanId: string): IScanJob;
  cancelScan(scanId: string): IScanJob;
  getLatest(): IScanResult;
  refreshProject(path: string): Promise<void>;
  refreshProjectWithStatus(path: string): Promise<IRefreshProjectResult>;
  verifyLatestScan(): Promise<IScanVerifyResult>;
  flushCache(): Promise<void>;
  applyDeletions(deletedPaths: readonly string[]): void;
}
