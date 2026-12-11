import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsUUID, Length, Matches, ValidateBy } from 'class-validator';
import type { ValidationArguments } from 'class-validator';
import { RunnerPathQueryDto } from '@/npm-runner/dto/runner-path-query.dto';
import {
  CONSOLE_SHELLS,
  RUN_ACTIONS,
  RUN_DEPENDENCY_GROUPS,
} from '@/npm-runner/interfaces/npm-runner.types';
import type {
  IRunRequest,
  RunAction,
  RunDependencyGroup,
  ConsoleShell,
} from '@/npm-runner/interfaces/npm-runner.types';

const actionField = (
  field: 'package' | 'script',
  actions: readonly string[],
) => ({
  validate(value: unknown, args?: ValidationArguments): boolean {
    if (!args) return false;
    const body = args.object as { action?: unknown };
    return typeof body.action === 'string' && actions.includes(body.action)
      ? typeof value === 'string' && value.length > 0
      : !Object.hasOwn(body, field);
  },
});
const packagesField = {
  validate(value: unknown, args?: ValidationArguments): boolean {
    if (!args) return false;
    const body = args.object as { action?: unknown };
    if (body.action !== 'update_many') return !Object.hasOwn(body, 'packages');
    if (!Array.isArray(value) || value.length < 1 || value.length > 50)
      return false;
    if (value.some((item) => typeof item !== 'string' || item.length === 0))
      return false;
    return new Set(value).size === value.length;
  },
};
const dependencyGroupField = {
  validate(value: unknown, args?: ValidationArguments): boolean {
    if (!args) return false;
    const body = args.object as { action?: unknown };
    if (body.action !== 'install_one')
      return !Object.hasOwn(body, 'dependencyGroup');
    return (
      value === undefined ||
      (typeof value === 'string' &&
        (RUN_DEPENDENCY_GROUPS as readonly string[]).includes(value))
    );
  },
};
export class StartNpmRunDto extends RunnerPathQueryDto implements IRunRequest {
  @ApiProperty({ enum: [...RUN_ACTIONS] })
  @IsIn([...RUN_ACTIONS])
  action!: RunAction;
  @ApiProperty({ pattern: '^[a-f0-9]{64}$' })
  @Matches(/^[a-f0-9]{64}$/)
  @Length(64, 64)
  inputHash!: string;
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  @Length(36, 36)
  requestId!: string;
  @ApiPropertyOptional({ enum: [...CONSOLE_SHELLS], default: 'cmd' })
  @IsIn([...CONSOLE_SHELLS])
  consoleShell?: ConsoleShell = 'cmd';
  @ApiPropertyOptional({
    description:
      'Required only for install_one/update_one/upgrade_one/uninstall_one',
  })
  @ValidateBy({
    name: 'runnerPackageField',
    validator: actionField('package', [
      'install_one',
      'update_one',
      'upgrade_one',
      'uninstall_one',
    ]),
  })
  declare package?: string;
  @ApiPropertyOptional({
    type: [String],
    description: 'Required only for update_many (1..50 unique package names)',
  })
  @ValidateBy({
    name: 'runnerPackagesField',
    validator: packagesField,
  })
  declare packages?: string[];
  @ApiPropertyOptional({
    enum: [...RUN_DEPENDENCY_GROUPS],
    description: 'Optional dependency group for install_one',
  })
  @ValidateBy({
    name: 'runnerDependencyGroupField',
    validator: dependencyGroupField,
  })
  declare dependencyGroup?: RunDependencyGroup;
  @ApiPropertyOptional({ description: 'Required only for script' })
  @ValidateBy({
    name: 'runnerScriptField',
    validator: actionField('script', ['script']),
  })
  declare script?: string;
}
