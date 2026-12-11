import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import type {
  IRunLogChunk,
  IRunLogPage,
} from '@/core/toolchain/toolchain.types';

export class RunLogChunkEntity implements IRunLogChunk {
  @ApiProperty({ minimum: 0 }) seq!: number;
  @ApiProperty({ enum: ['stdout', 'stderr'] }) stream!: IRunLogChunk['stream'];
  @ApiProperty() text!: string;
}

export class RunLogPageEntity implements IRunLogPage {
  @ApiProperty({ format: 'uuid' }) jobId!: string;
  @ApiProperty({ minimum: 0 }) firstCursor!: number;
  @ApiProperty({ minimum: 0 }) nextCursor!: number;
  @ApiProperty({ minimum: 0 }) endCursor!: number;
  @ApiProperty() truncated!: boolean;
  @ApiProperty({ minimum: 0 }) droppedBytes!: number;
  @ApiProperty({ type: [RunLogChunkEntity] })
  @Type(() => RunLogChunkEntity)
  chunks!: RunLogChunkEntity[];
}
