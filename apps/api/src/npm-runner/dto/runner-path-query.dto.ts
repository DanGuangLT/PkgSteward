import { ApiProperty } from '@nestjs/swagger';
import { ValidateBy } from 'class-validator';
import { isRunnerPath } from '@/core/toolchain/runner-spec.util';

export { isRunnerPath };

export class RunnerPathQueryDto {
  @ApiProperty({
    description: 'Fully qualified local scanned-project path',
    maxLength: 32767,
  })
  @ValidateBy({ name: 'runnerPath', validator: { validate: isRunnerPath } })
  path!: string;
}
