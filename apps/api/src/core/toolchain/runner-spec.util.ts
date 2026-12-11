import * as semver from 'semver';
import { AppException } from '@/common/exceptions/app.exception';
import {
  hasTraversalSegment,
  isFullyQualifiedPath,
} from '@/common/utils/path.util';
import type { IRunnerPackageSpec } from '@/core/toolchain/toolchain.types';

export const isRunnerPath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 32767 &&
  !value.includes('\0') &&
  !value.includes('\r') &&
  !value.includes('\n') &&
  !hasTraversalSegment(value) &&
  isFullyQualifiedPath(value, 'win32');

const invalidPackage = (): never => {
  throw new AppException(
    400,
    'Unsupported registry package spec',
    'VALIDATION_ERROR',
    { reason: 'INVALID_PACKAGE_SPEC' },
  );
};

export function parseRunnerPackageSpec(
  value: string,
  allowVersion: boolean,
): IRunnerPackageSpec {
  if (
    typeof value !== 'string' ||
    !value ||
    value.includes('\0') ||
    /[\s"'`%!^&|<>();\\]/.test(value)
  )
    return invalidPackage();
  const split = value.indexOf('@', value.startsWith('@') ? 1 : 0);
  const name = split < 0 ? value : value.slice(0, split);
  const version = split < 0 ? null : value.slice(split + 1);
  if (
    name.length > 214 ||
    name.includes('..') ||
    !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name)
  )
    return invalidPackage();
  if (
    version !== null &&
    (!allowVersion ||
      !version ||
      version.length > 128 ||
      (!semver.valid(version) && !/^[a-z][a-z0-9-]{0,63}$/.test(version)))
  )
    return invalidPackage();
  return { name, version, spec: value };
}
