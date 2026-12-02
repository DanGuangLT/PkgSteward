import type { IApiResponse } from '@/common/interceptors/transform.interceptor';
import type { RefreshProjectDto } from '@/scanner/dto/refresh-project.dto';
import type { ScanIdParamDto } from '@/scanner/dto/scan-id-param.dto';
import type {
  IRefreshProjectResult,
  IScanJob,
  IScanResult,
  IScanStart,
  IScanVerifyResult,
} from '@/scanner/interfaces/scanner.types';

export interface IScannerController {
  startScan(): IApiResponse<IScanStart>;
  getActiveScan(): IApiResponse<IScanJob | null>;
  getScan(params: ScanIdParamDto): IApiResponse<IScanJob>;
  cancelScan(params: ScanIdParamDto): IApiResponse<IScanJob>;
  getLatest(): IApiResponse<IScanResult>;
  refreshProject(
    body: RefreshProjectDto,
  ): Promise<IApiResponse<IRefreshProjectResult>>;
  verifyLatestScan(): Promise<IApiResponse<IScanVerifyResult>>;
}
