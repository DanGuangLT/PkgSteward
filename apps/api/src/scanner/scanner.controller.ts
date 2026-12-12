import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiExtraModels,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { plainToInstance } from 'class-transformer';
import { envelope, errorEnvelope } from '@/common/swagger/api-envelope';
import { PollingEndpoint } from '@/common/decorators/throttle.decorator';
import type { IApiResponse } from '@/common/interceptors/transform.interceptor';
import { RefreshProjectDto } from '@/scanner/dto/refresh-project.dto';
import { ScanIdParamDto } from '@/scanner/dto/scan-id-param.dto';
import {
  RefreshProjectResultEntity,
  ScanJobEntity,
  ScanResultEntity,
  ScanStartEntity,
  ScanVerifyDriftedItemEntity,
  ScanVerifyResultEntity,
} from '@/scanner/entities/scan.entity';
import { ScannerService } from '@/scanner/scanner.service';

@ApiTags('scans')
@ApiExtraModels(
  ScanStartEntity,
  ScanJobEntity,
  ScanResultEntity,
  RefreshProjectResultEntity,
  ScanVerifyDriftedItemEntity,
  ScanVerifyResultEntity,
)
@Controller('scans')
export class ScannerController {
  constructor(private readonly scanner: ScannerService) {}

  @Post()
  @HttpCode(202)
  @ApiOperation({ summary: 'Start a scan or return the currently running job' })
  @ApiAcceptedResponse({ schema: envelope(ScanStartEntity, 202) })
  startScan(): IApiResponse<ScanStartEntity> {
    return {
      statusCode: 202,
      message: 'Scan started successfully',
      data: plainToInstance(ScanStartEntity, this.scanner.startScan()),
    };
  }

  @Get('latest')
  @ApiOperation({
    summary: 'Get the latest completed or timed out scan result',
  })
  @ApiOkResponse({ schema: envelope(ScanResultEntity, 200) })
  @ApiNotFoundResponse({
    description: 'No cached scan result',
    schema: errorEnvelope(404, 'NOT_FOUND'),
  })
  getLatest(): IApiResponse<ScanResultEntity> {
    return {
      statusCode: 200,
      message: 'Latest scan retrieved successfully',
      data: plainToInstance(ScanResultEntity, this.scanner.getLatest()),
    };
  }

  @Get('active')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Get the running scan; data is null when idle' })
  @ApiOkResponse({ schema: envelope(ScanJobEntity, 200, true) })
  getActiveScan(): IApiResponse<ScanJobEntity | null> {
    const active = this.scanner.getActiveScan();
    return {
      statusCode: 200,
      message: 'Active scan retrieved successfully',
      data: active ? plainToInstance(ScanJobEntity, active) : null,
    };
  }

  @Post('refresh-project')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Refresh metadata for one scanned project and classify drift',
  })
  @ApiOkResponse({ schema: envelope(RefreshProjectResultEntity, 200) })
  @ApiBadRequestResponse({
    description: 'Invalid project path',
    schema: errorEnvelope(400, 'VALIDATION_ERROR'),
  })
  @ApiForbiddenResponse({
    description: 'Path is denylisted or outside allowed scan roots',
    schema: errorEnvelope(403, 'FORBIDDEN'),
  })
  @ApiNotFoundResponse({
    description: 'No cached scan result',
    schema: errorEnvelope(404, 'NOT_FOUND'),
  })
  @ApiConflictResponse({
    description:
      'Mutation gate busy, scan running, or project is not in the latest scan',
    schema: errorEnvelope(409, 'CONFLICT'),
  })
  async refreshProject(
    @Body() body: RefreshProjectDto,
  ): Promise<IApiResponse<RefreshProjectResultEntity>> {
    return {
      statusCode: 200,
      message: 'Project refreshed successfully',
      data: plainToInstance(
        RefreshProjectResultEntity,
        await this.scanner.refreshProjectWithStatus(body.path),
      ),
    };
  }

  @Post('verify')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Verify cached latest scan projects against disk without mutating cache',
  })
  @ApiOkResponse({ schema: envelope(ScanVerifyResultEntity, 200) })
  @ApiNotFoundResponse({
    description: 'No cached scan result',
    schema: errorEnvelope(404, 'NOT_FOUND'),
  })
  async verifyLatestScan(): Promise<IApiResponse<ScanVerifyResultEntity>> {
    return {
      statusCode: 200,
      message: 'Latest scan verified successfully',
      data: plainToInstance(
        ScanVerifyResultEntity,
        await this.scanner.verifyLatestScan(),
      ),
    };
  }

  @Get(':scanId')
  @PollingEndpoint()
  @ApiOperation({ summary: 'Poll the current or most recent scan job' })
  @ApiOkResponse({ schema: envelope(ScanJobEntity, 200) })
  @ApiBadRequestResponse({
    description: 'Invalid scan UUID v4',
    schema: errorEnvelope(400, 'VALIDATION_ERROR'),
  })
  @ApiNotFoundResponse({
    description: 'Unknown scan job',
    schema: errorEnvelope(404, 'NOT_FOUND'),
  })
  getScan(@Param() params: ScanIdParamDto): IApiResponse<ScanJobEntity> {
    return {
      statusCode: 200,
      message: 'Scan retrieved successfully',
      data: plainToInstance(ScanJobEntity, this.scanner.getScan(params.scanId)),
    };
  }

  @Post(':scanId/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Cancel a scan; terminal jobs remain unchanged' })
  @ApiOkResponse({ schema: envelope(ScanJobEntity, 200) })
  @ApiBadRequestResponse({
    description: 'Invalid scan UUID v4',
    schema: errorEnvelope(400, 'VALIDATION_ERROR'),
  })
  @ApiNotFoundResponse({
    description: 'Unknown scan job',
    schema: errorEnvelope(404, 'NOT_FOUND'),
  })
  cancelScan(@Param() params: ScanIdParamDto): IApiResponse<ScanJobEntity> {
    return {
      statusCode: 200,
      message: 'Scan cancellation processed successfully',
      data: plainToInstance(
        ScanJobEntity,
        this.scanner.cancelScan(params.scanId),
      ),
    };
  }
}
