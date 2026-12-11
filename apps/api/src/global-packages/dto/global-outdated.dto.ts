import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { GLOBAL_MANAGERS } from '@/global-packages/interfaces/global-packages.types';
import type {
  GlobalManager,
  IGlobalOutdatedRequest,
} from '@/global-packages/interfaces/global-packages.types';

export class GlobalOutdatedDto implements IGlobalOutdatedRequest {
  @ApiPropertyOptional({ enum: [...GLOBAL_MANAGERS] })
  @IsOptional()
  @IsIn([...GLOBAL_MANAGERS])
  manager?: GlobalManager;
}
