import * as semver from 'semver';
import { EXTERNAL_ENDPOINTS } from '@/config/external-endpoints';

export const PROJECT_LOCK_BYTES = 32 * 1024 * 1024;
export const PROJECT_LOCK_RECORDS = 50_000;

export const isRegistryPackageName = (value: string): boolean =>
  value.length <= 214 &&
  /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(value);

export const isLockedVersion = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(value) &&
  semver.valid(value) !== null;

export function registrySourceName(
  source: unknown,
  allowYarn = false,
): string | null {
  if (typeof source !== 'string') return null;
  try {
    const url = new URL(source);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      url.search
    )
      return null;
    if (
      url.hostname !== EXTERNAL_ENDPOINTS.npmRegistryHost &&
      !(allowYarn && url.hostname === EXTERNAL_ENDPOINTS.yarnRegistryHost)
    )
      return null;
    const pathname = decodeURIComponent(url.pathname);
    const separator = pathname.indexOf('/-/');
    const name = pathname.slice(1, separator);
    return separator > 1 && isRegistryPackageName(name) ? name : null;
  } catch {
    return null;
  }
}
