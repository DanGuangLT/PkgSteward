import { lookup as nodeDnsLookup } from 'node:dns/promises';
import * as http from 'node:http';
import * as https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { basename } from 'node:path';
import { ValidationException } from '@/common/exceptions/app.exception';
import type { IExternalEndpoints } from '@/config/external-endpoints';
import { MAX_PLUGIN_ARCHIVE_BYTES } from '@/plugins/safe-archive.util';

const MAX_REMOTE_REDIRECTS = 5;
const REMOTE_FETCH_TIMEOUT_MS = 20_000;

export const PLUGIN_INSTALLER_DNS_LOOKUP = Symbol(
  'PLUGIN_INSTALLER_DNS_LOOKUP',
);

export type DnsLookupFn = (
  hostname: string,
) => Promise<ReadonlyArray<{ address: string }>>;

export const defaultPluginDnsLookup: DnsLookupFn = (host) =>
  nodeDnsLookup(host, { all: true });

export type RemoteDestination =
  | { kind: 'loopback'; hostname: 'localhost' | '127.0.0.1' | '::1' }
  | { kind: 'https'; address: string };

// Preserve both localhost address families without consulting DNS.
const lookupLocalhost: LookupFunction = (_host, options, callback) => {
  const ipv6 = { address: '::1', family: 6 };
  const ipv4 = { address: '127.0.0.1', family: 4 };
  const addresses =
    options.family === 4 || options.family === 'IPv4'
      ? [ipv4]
      : options.family === 6 || options.family === 'IPv6'
        ? [ipv6]
        : [ipv6, ipv4];
  if (options.all) callback(null, addresses);
  else callback(null, addresses[0].address, addresses[0].family);
};

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.').map((part) => Number(part));
  if (
    parts.length !== 4 ||
    parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  ) {
    return null;
  }
  return (
    ((parts[0] << 24) >>> 0) +
    ((parts[1] << 16) >>> 0) +
    ((parts[2] << 8) >>> 0) +
    (parts[3] >>> 0)
  );
}

function isForbiddenIpv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  if (n === null) return true;
  const inCidr = (baseIp: string, bits: number): boolean => {
    const base = ipv4ToInt(baseIp)!;
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (n & mask) === (base & mask);
  };
  return (
    inCidr('0.0.0.0', 8) ||
    inCidr('10.0.0.0', 8) ||
    inCidr('100.64.0.0', 10) ||
    inCidr('127.0.0.0', 8) ||
    inCidr('169.254.0.0', 16) ||
    inCidr('172.16.0.0', 12) ||
    inCidr('192.0.0.0', 24) ||
    inCidr('192.0.2.0', 24) ||
    inCidr('192.168.0.0', 16) ||
    inCidr('198.18.0.0', 15) ||
    inCidr('198.51.100.0', 24) ||
    inCidr('203.0.113.0', 24) ||
    inCidr('224.0.0.0', 4) ||
    inCidr('240.0.0.0', 4)
  );
}

function parseIpv6Hextets(rawIp: string): number[] | null {
  const ip = rawIp.toLowerCase();
  const doubleColonParts = ip.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i];
      if (!tok) return null;
      if (tok.includes('.')) {
        if (i !== tokens.length - 1 || isIP(tok) !== 4) return null;
        const v4 = tok.split('.').map((part) => Number(part));
        out.push(((v4[0] << 8) | v4[1]) & 0xffff);
        out.push(((v4[2] << 8) | v4[3]) & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(Number.parseInt(tok, 16));
      }
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const full = parseSide(doubleColonParts[0]);
    return full && full.length === 8 ? full : null;
  }

  const left = parseSide(doubleColonParts[0]);
  const right = parseSide(doubleColonParts[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function hextetPairToIpv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

export function isForbiddenIpAddress(rawIp: string): boolean {
  const ip = rawIp
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  const zoneIdx = ip.indexOf('%');
  const cleanIp = zoneIdx >= 0 ? ip.slice(0, zoneIdx) : ip;
  const ver = isIP(cleanIp);
  if (ver === 4) return isForbiddenIpv4(cleanIp);
  if (ver !== 6) return true;

  const h = parseIpv6Hextets(cleanIp);
  if (!h) return true;

  const isAllZero = h.every((part) => part === 0);
  if (isAllZero) return true; // ::/128
  if (h.slice(0, 7).every((part) => part === 0) && h[7] === 1) return true; // ::1/128

  // ::/96 deprecated IPv4-compatible IPv6
  if (h.slice(0, 6).every((part) => part === 0)) {
    return isForbiddenIpv4(hextetPairToIpv4(h[6], h[7]));
  }
  // ::ffff:0:0/96 IPv4-mapped IPv6
  if (h.slice(0, 5).every((part) => part === 0) && h[5] === 0xffff) {
    return isForbiddenIpv4(hextetPairToIpv4(h[6], h[7]));
  }
  // 64:ff9b::/96 & 64:ff9b:1::/48 NAT64
  if (
    h[0] === 0x0064 &&
    h[1] === 0xff9b &&
    ((h.slice(2, 6).every((part) => part === 0) &&
      isForbiddenIpv4(hextetPairToIpv4(h[6], h[7]))) ||
      h[2] === 0x0001)
  ) {
    return true;
  }
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true; // 100::/64 discard
  if (h[0] === 0x2001 && h[1] === 0x0db8) return true; // 2001:db8::/32 documentation
  if (h[0] === 0x2001 && h[1] === 0x0000) return true; // 2001::/32 Teredo
  if (h[0] === 0x2002) {
    // 2002::/16 6to4 embedded IPv4
    return isForbiddenIpv4(hextetPairToIpv4(h[1], h[2]));
  }
  if ((h[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((h[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 Link-local (fe80..febf)
  if ((h[0] & 0xff00) === 0xff00) return true; // ff00::/8 Multicast

  return false;
}

export async function validateAndPinRemoteUrl(
  rawUrl: string,
  trustedRegistries: readonly string[],
  lookupImpl: DnsLookupFn,
): Promise<{
  url: URL;
  destination: RemoteDestination;
}> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ValidationException(`Invalid plugin URL "${rawUrl}"`);
  }
  if (url.username !== '' || url.password !== '') {
    throw new ValidationException('Plugin URLs must not contain credentials');
  }

  const loopbackHost =
    url.hostname === 'localhost'
      ? 'localhost'
      : url.hostname === '127.0.0.1'
        ? '127.0.0.1'
        : url.hostname === '[::1]'
          ? '::1'
          : null;
  if (
    url.protocol === 'http:' &&
    loopbackHost !== null &&
    trustedRegistries.includes(url.origin)
  ) {
    return { url, destination: { kind: 'loopback', hostname: loopbackHost } };
  }
  if (url.protocol !== 'https:') {
    throw new ValidationException(
      'Only https:// URLs (or explicitly trusted loopback registries) are allowed',
    );
  }

  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) {
    if (isForbiddenIpAddress(host)) {
      throw new ValidationException(
        'Blocked plugin URL targeting private or loopback IP address',
      );
    }
    return { url, destination: { kind: 'https', address: host } };
  }

  let records: ReadonlyArray<{ address: string }>;
  try {
    records = await lookupImpl(host);
  } catch (error) {
    throw new ValidationException(
      `Could not resolve plugin host "${host}": ${(error as Error).message}`,
    );
  }
  const [first] = records;
  if (!first) {
    throw new ValidationException(`Host "${host}" resolved no addresses`);
  }
  for (const { address } of records) {
    if (!isIP(address) || isForbiddenIpAddress(address)) {
      throw new ValidationException(
        `Blocked plugin host "${host}" with an invalid or non-public IP address`,
      );
    }
  }
  return { url, destination: { kind: 'https', address: first.address } };
}

function performRemoteGet(
  url: URL,
  destination: RemoteDestination,
): Promise<{ status: number; headers: Headers; bodyBuffer: Buffer }> {
  return new Promise((resolve, reject) => {
    const loopback = destination.kind === 'loopback';
    const request = loopback ? http.request : https.request;
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    // Connect only to a checked IP or a fixed loopback destination.
    const req = request(
      {
        ...(loopback
          ? {
              hostname: destination.hostname,
              port: url.port || 80,
              lookup: lookupLocalhost,
              signal: AbortSignal.timeout(REMOTE_FETCH_TIMEOUT_MS),
            }
          : {
              hostname: destination.address,
              port: Number(url.port || '443'),
              servername: isIP(hostname) ? '' : hostname,
              rejectUnauthorized: true,
            }),
        path: `${url.pathname}${url.search}`,
        agent: false,
        method: 'GET',
        timeout: REMOTE_FETCH_TIMEOUT_MS,
        headers: {
          Host: url.host,
          'User-Agent': 'PkgSteward-PluginInstaller/1.0',
        },
      },
      (res) => {
        const responseHeaders = new Headers();
        for (const [key, value] of Object.entries(res.headers)) {
          if (Array.isArray(value)) {
            for (const v of value) responseHeaders.append(key, v);
          } else if (typeof value === 'string') {
            responseHeaders.set(key, value);
          }
        }

        const contentLen = Number(responseHeaders.get('content-length'));
        if (
          Number.isFinite(contentLen) &&
          contentLen > MAX_PLUGIN_ARCHIVE_BYTES
        ) {
          res.destroy();
          reject(
            new ValidationException(
              `Remote plugin exceeds ${MAX_PLUGIN_ARCHIVE_BYTES} bytes limit`,
            ),
          );
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > MAX_PLUGIN_ARCHIVE_BYTES) {
            res.destroy();
            reject(
              new ValidationException(
                `Remote plugin exceeds ${MAX_PLUGIN_ARCHIVE_BYTES} bytes limit`,
              ),
            );
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 502,
            headers: responseHeaders,
            bodyBuffer: Buffer.concat(chunks),
          });
        });
        res.on('error', (err) => reject(err));
      },
    );

    req.on('timeout', () => {
      req.destroy(
        new ValidationException('Timed out while downloading remote plugin'),
      );
    });
    req.on('error', (err) => {
      if (err instanceof ValidationException) {
        reject(err);
      } else {
        reject(
          new ValidationException(
            `Remote plugin request failed: ${err.message}`,
          ),
        );
      }
    });
    req.end();
  });
}

export async function downloadRemotePluginBytes(
  initialUrl: string,
  trustedRegistries: readonly string[],
  fallbackName: string,
  endpoints: IExternalEndpoints,
  lookupImpl: DnsLookupFn,
): Promise<{ buffer: Buffer; finalFileName: string }> {
  let currentUrl = initialUrl;
  let ghFallbackTried = false;

  for (let hop = 0; hop <= MAX_REMOTE_REDIRECTS; hop += 1) {
    const validated = await validateAndPinRemoteUrl(
      currentUrl,
      trustedRegistries,
      lookupImpl,
    );

    const { status, headers, bodyBuffer } = await performRemoteGet(
      validated.url,
      validated.destination,
    );

    const location = headers.get('location');
    if (status >= 300 && status < 400 && location) {
      try {
        currentUrl = new URL(location, validated.url).toString();
      } catch {
        throw new ValidationException(
          'Invalid redirect URL returned while downloading plugin',
        );
      }
      continue;
    }

    if (
      status === 404 &&
      !ghFallbackTried &&
      validated.url.host.toLowerCase() === endpoints.githubCodeloadHost &&
      validated.url.pathname.endsWith('/zip/refs/heads/main')
    ) {
      ghFallbackTried = true;
      currentUrl = currentUrl.replace(
        /\/zip\/refs\/heads\/main$/,
        '/zip/refs/heads/master',
      );
      continue;
    }

    if (status < 200 || status >= 300) {
      throw new ValidationException(
        `Remote plugin download failed with HTTP ${status}`,
      );
    }

    const disposition = headers.get('content-disposition') ?? '';
    const dispMatch = /filename\*?=(?:UTF-8'')?["']?([^"';\s]+)/i.exec(
      disposition,
    );
    const urlName = validated.url.pathname.split('/').filter(Boolean).pop();
    const finalFileName = basename(dispMatch?.[1] ?? urlName ?? fallbackName);
    return { buffer: bodyBuffer, finalFileName };
  }

  throw new ValidationException('Too many redirects while downloading plugin');
}

export async function resolvePluginDownloadTarget(
  trustedRegistries: readonly string[],
  rawInput: string,
  endpoints: IExternalEndpoints,
  lookupImpl: DnsLookupFn,
): Promise<{ downloadUrl: string; fallbackName: string }> {
  const escapeRegExp = (value: string) =>
    value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const npmHostPattern = endpoints.npmWebHosts.map(escapeRegExp).join('|');
  const npmRegex = new RegExp(
    `^(?:npm:|https?:\\/\\/(?:${npmHostPattern})\\/package\\/)([^\\s?#]+)$`,
    'i',
  );
  const npmMatch = npmRegex.exec(rawInput);
  if (npmMatch) {
    const pkgName = npmMatch[1].replace(/\/+$/, '');
    const metaUrl = `${endpoints.npmRegistryOrigin}/${encodeURIComponent(pkgName).replace(/%2F/gi, '%2f')}/latest`;
    const { buffer } = await downloadRemotePluginBytes(
      metaUrl,
      trustedRegistries,
      'package.json',
      endpoints,
      lookupImpl,
    );
    let parsed: { dist?: { tarball?: string } };
    try {
      parsed = JSON.parse(buffer.toString('utf8')) as {
        dist?: { tarball?: string };
      };
    } catch {
      throw new ValidationException(
        `Invalid JSON metadata returned for npm package "${pkgName}"`,
      );
    }
    if (!parsed.dist?.tarball) {
      throw new ValidationException(
        `npm package "${pkgName}" metadata has no tarball URL`,
      );
    }
    return {
      downloadUrl: parsed.dist.tarball,
      fallbackName: `${pkgName.replace(/[^a-z0-9._-]/gi, '-')}.tgz`,
    };
  }

  const ghRegex = new RegExp(
    `^${escapeRegExp(endpoints.githubOrigin)}\\/([A-Za-z0-9_.-]+)\\/([A-Za-z0-9_.-]+?)(?:\\.git)?\\/?$`,
    'i',
  );
  const ghMatch = ghRegex.exec(rawInput);
  if (ghMatch) {
    const [, owner, repo] = ghMatch;
    const mainZip = `${endpoints.githubCodeloadOrigin}/${owner}/${repo}/zip/refs/heads/main`;
    return { downloadUrl: mainZip, fallbackName: `${repo}.zip` };
  }

  await validateAndPinRemoteUrl(rawInput, trustedRegistries, lookupImpl);
  const parsedUrl = new URL(rawInput);
  const seg =
    parsedUrl.pathname.split('/').filter(Boolean).pop() ?? 'plugin.zip';
  return { downloadUrl: rawInput, fallbackName: seg };
}
