import { readFileSync } from 'node:fs';
import defaultExternalEndpointsJson from '@/config/external-endpoints.config.json';

export interface IExternalEndpointDefaults {
  npmRegistryOrigin: string;
  yarnRegistryOrigin: string;
  npmWebHosts: readonly string[];
  githubOrigin: string;
  githubCodeloadOrigin: string;
  advisoryAllowedHosts: readonly string[];
  defaultCorsOrigin: string;
}

export interface IExternalEndpoints {
  readonly npmRegistryOrigin: string;
  readonly npmRegistryHost: string;
  readonly npmRegistryAuthPrefix: string;
  readonly yarnRegistryOrigin: string;
  readonly yarnRegistryHost: string;
  readonly yarnRegistryAuthPrefix: string;
  readonly npmWebHosts: readonly string[];
  readonly githubOrigin: string;
  readonly githubHost: string;
  readonly githubCodeloadOrigin: string;
  readonly githubCodeloadHost: string;
  readonly advisoryAllowedHosts: readonly string[];
  readonly defaultCorsOrigin: string;
}

const HOSTNAME_REGEX = /^[a-z0-9.-]+$/i;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const normalizeHttpsOrigin = (raw: unknown, name: string): URL => {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error(
      `Invalid external endpoint "${name}": must be a URL string`,
    );
  }
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error(
      `Invalid external endpoint "${name}": "${raw}" is not a valid URL`,
    );
  }
  if (
    url.protocol !== 'https:' ||
    !url.hostname ||
    url.username !== '' ||
    url.password !== '' ||
    url.search !== '' ||
    url.hash !== '' ||
    url.pathname !== '/'
  ) {
    throw new Error(
      `Invalid external endpoint "${name}": must be a clean https:// origin without credentials, path, query, or hash`,
    );
  }
  return url;
};

const normalizeCorsOrigin = (raw: unknown, name: string): string => {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error(
      `Invalid external endpoint "${name}": must be a URL string`,
    );
  }
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error(
      `Invalid external endpoint "${name}": "${raw}" is not a valid URL`,
    );
  }
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    !url.hostname ||
    url.username !== '' ||
    url.password !== '' ||
    url.search !== '' ||
    url.hash !== '' ||
    url.pathname !== '/'
  ) {
    throw new Error(
      `Invalid external endpoint "${name}": must be a clean http(s):// origin`,
    );
  }
  return url.origin;
};

const normalizeHostList = (raw: unknown, name: string): readonly string[] => {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(',')
      : null;
  if (!list) {
    throw new Error(
      `Invalid external endpoint "${name}": must be a non-empty host list`,
    );
  }
  const normalized = [
    ...new Set(
      list.map((item) => {
        if (typeof item !== 'string') {
          throw new Error(
            `Invalid host entry in external endpoint "${name}": expected string`,
          );
        }
        const trimmed = item.trim().toLowerCase();
        if (!trimmed || !HOSTNAME_REGEX.test(trimmed)) {
          throw new Error(
            `Invalid hostname "${item}" in external endpoint "${name}"`,
          );
        }
        return trimmed;
      }),
    ),
  ];
  if (normalized.length === 0) {
    throw new Error(
      `Invalid external endpoint "${name}": host list must not be empty`,
    );
  }
  return Object.freeze(normalized);
};

const parseDefaultExternalEndpoints = (
  parsed: unknown,
): IExternalEndpointDefaults => {
  if (!isRecord(parsed)) {
    throw new Error('external-endpoints.json must contain a JSON object');
  }
  return {
    npmRegistryOrigin: parsed.npmRegistryOrigin as string,
    yarnRegistryOrigin: parsed.yarnRegistryOrigin as string,
    npmWebHosts: parsed.npmWebHosts as readonly string[],
    githubOrigin: parsed.githubOrigin as string,
    githubCodeloadOrigin: parsed.githubCodeloadOrigin as string,
    advisoryAllowedHosts: parsed.advisoryAllowedHosts as readonly string[],
    defaultCorsOrigin: parsed.defaultCorsOrigin as string,
  };
};

export function loadDefaultExternalEndpoints(
  filePath?: string,
): IExternalEndpointDefaults {
  const parsed: unknown =
    filePath === undefined
      ? defaultExternalEndpointsJson
      : JSON.parse(readFileSync(filePath, 'utf8'));
  return parseDefaultExternalEndpoints(parsed);
}

const nonBlankEnv = (
  env: Readonly<Record<string, string | undefined>>,
  key: string,
): string | undefined => {
  const raw = env[key];
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : undefined;
};

export function resolveExternalEndpoints(
  env: Readonly<Record<string, string | undefined>> = process.env,
  defaults: IExternalEndpointDefaults = loadDefaultExternalEndpoints(),
): IExternalEndpoints {
  const npmUrl = normalizeHttpsOrigin(
    nonBlankEnv(env, 'NPM_REGISTRY_URL') ?? defaults.npmRegistryOrigin,
    'npmRegistryOrigin',
  );
  const yarnUrl = normalizeHttpsOrigin(
    nonBlankEnv(env, 'YARN_REGISTRY_URL') ?? defaults.yarnRegistryOrigin,
    'yarnRegistryOrigin',
  );
  const githubUrl = normalizeHttpsOrigin(
    nonBlankEnv(env, 'GITHUB_WEB_URL') ?? defaults.githubOrigin,
    'githubOrigin',
  );
  const githubCodeloadUrl = normalizeHttpsOrigin(
    nonBlankEnv(env, 'GITHUB_CODELOAD_URL') ?? defaults.githubCodeloadOrigin,
    'githubCodeloadOrigin',
  );
  const npmWebHosts = normalizeHostList(defaults.npmWebHosts, 'npmWebHosts');
  const advisoryAllowedHosts = normalizeHostList(
    nonBlankEnv(env, 'ADVISORY_ALLOWED_HOSTS') ?? defaults.advisoryAllowedHosts,
    'advisoryAllowedHosts',
  );
  const defaultCorsOrigin = normalizeCorsOrigin(
    defaults.defaultCorsOrigin,
    'defaultCorsOrigin',
  );

  const npmRegistryHost = npmUrl.host.toLowerCase();
  const yarnRegistryHost = yarnUrl.host.toLowerCase();

  return Object.freeze({
    npmRegistryOrigin: npmUrl.origin,
    npmRegistryHost,
    npmRegistryAuthPrefix: `//${npmRegistryHost}/:`,
    yarnRegistryOrigin: yarnUrl.origin,
    yarnRegistryHost,
    yarnRegistryAuthPrefix: `//${yarnRegistryHost}/:`,
    npmWebHosts,
    githubOrigin: githubUrl.origin,
    githubHost: githubUrl.host.toLowerCase(),
    githubCodeloadOrigin: githubCodeloadUrl.origin,
    githubCodeloadHost: githubCodeloadUrl.host.toLowerCase(),
    advisoryAllowedHosts,
    defaultCorsOrigin,
  });
}

export const EXTERNAL_ENDPOINTS: IExternalEndpoints =
  resolveExternalEndpoints();

export const isPublicNpmRegistryUrl = (
  value: unknown,
  endpoints: Pick<IExternalEndpoints, 'npmRegistryOrigin'> = EXTERNAL_ENDPOINTS,
): boolean =>
  typeof value === 'string' &&
  (value === endpoints.npmRegistryOrigin ||
    value === `${endpoints.npmRegistryOrigin}/`);

export const isPublicYarnRegistryUrl = (
  value: unknown,
  endpoints: Pick<
    IExternalEndpoints,
    'npmRegistryOrigin' | 'yarnRegistryOrigin'
  > = EXTERNAL_ENDPOINTS,
): boolean =>
  isPublicNpmRegistryUrl(value, endpoints) ||
  (typeof value === 'string' &&
    (value === endpoints.yarnRegistryOrigin ||
      value === `${endpoints.yarnRegistryOrigin}/`));

export const isPublicNpmAuthKey = (
  key: string,
  endpoints: Pick<
    IExternalEndpoints,
    'npmRegistryAuthPrefix'
  > = EXTERNAL_ENDPOINTS,
): boolean => key.toLowerCase().startsWith(endpoints.npmRegistryAuthPrefix);

export const isPublicYarnAuthKey = (
  key: string,
  endpoints: Pick<
    IExternalEndpoints,
    'npmRegistryAuthPrefix' | 'yarnRegistryAuthPrefix'
  > = EXTERNAL_ENDPOINTS,
): boolean =>
  isPublicNpmAuthKey(key, endpoints) ||
  key.toLowerCase().startsWith(endpoints.yarnRegistryAuthPrefix);

export const isAllowedAdvisoryHost = (
  hostname: string,
  endpoints: Pick<
    IExternalEndpoints,
    'advisoryAllowedHosts'
  > = EXTERNAL_ENDPOINTS,
): boolean => endpoints.advisoryAllowedHosts.includes(hostname.toLowerCase());
