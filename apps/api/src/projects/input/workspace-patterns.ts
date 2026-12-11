import { parseDocument } from 'yaml';
import { isProjectRecord } from '@/projects/locks/project-lock-common';

const MAX_PATTERN_COUNT = 4096;
const MAX_PATTERN_LENGTH = 32_767;
const MAX_MATCH_STEPS = 1_000_000;

/**
 * Safely extracts declared workspace glob patterns from `package.json` and
 * `pnpm-workspace.yaml`, returning `null` when missing or malformed.
 */
export function parseWorkspacePatterns(
  rawManifest: Record<string, unknown>,
  pnpmWorkspaceYamlText: string | null,
): string[] | null {
  let declared: unknown = rawManifest.workspaces;
  if (isProjectRecord(declared)) {
    if (!Object.hasOwn(declared, 'packages')) return null;
    declared = declared.packages;
  }

  if (pnpmWorkspaceYamlText !== null) {
    try {
      const doc = parseDocument(pnpmWorkspaceYamlText, {
        uniqueKeys: true,
        strict: true,
      });
      if (doc.errors.length || doc.warnings.length) return null;
      const value: unknown = doc.toJS({ maxAliasCount: 0 });
      if (!isProjectRecord(value)) return null;
      if (value.packages !== undefined) {
        if (!Array.isArray(value.packages)) return null;
        if (declared !== undefined) {
          if (!Array.isArray(declared)) return null;
          declared = [
            ...(declared as unknown[]),
            ...(value.packages as unknown[]),
          ];
        } else {
          declared = value.packages;
        }
      }
    } catch {
      return null;
    }
  }

  if (declared === undefined) return null;
  if (
    !Array.isArray(declared) ||
    declared.length > MAX_PATTERN_COUNT ||
    declared.some((item: unknown) => typeof item !== 'string')
  ) {
    return null;
  }

  const patterns = declared as string[];
  for (const pattern of patterns) {
    const glob = pattern.startsWith('!') ? pattern.slice(1) : pattern;
    if (
      !glob ||
      glob.length > MAX_PATTERN_LENGTH ||
      glob.includes('..') ||
      /^[A-Za-z]:|^[\\/]/.test(glob) ||
      ['\0', '\r', '\n', '{', '}', '[', ']'].some((char) => glob.includes(char))
    ) {
      return null;
    }
  }
  return patterns;
}

/**
 * Matches a workspace-relative path against validated glob patterns using a
 * bounded step budget without touching the filesystem.
 */
export function matchesWorkspacePattern(
  relativePath: string,
  patterns: readonly string[],
): boolean {
  let included = false;
  let excluded = false;
  let steps = MAX_MATCH_STEPS;
  const tick = () => {
    if (--steps < 0) throw new Error('Workspace pattern match limit exceeded');
  };

  const parts = relativePath.replaceAll('\\', '/').toLowerCase().split('/');
  const matchPart = (text: string, pattern: string): boolean => {
    let t = 0;
    let p = 0;
    let star = -1;
    let retry = 0;
    while (t < text.length) {
      tick();
      if (
        p < pattern.length &&
        (pattern[p] === '?' || pattern[p] === text[t])
      ) {
        t++;
        p++;
      } else if (pattern[p] === '*') {
        star = p++;
        retry = t;
      } else if (star >= 0) {
        p = star + 1;
        t = ++retry;
      } else {
        return false;
      }
    }
    while (pattern[p] === '*') {
      tick();
      p++;
    }
    return p === pattern.length;
  };

  try {
    for (const pattern of patterns) {
      const negative = pattern.startsWith('!');
      const glob = (negative ? pattern.slice(1) : pattern)
        .replaceAll('\\', '/')
        .replace(/\/$/, '')
        .toLowerCase();
      const segments = glob.split('/');
      let previous = Array<boolean>(parts.length + 1).fill(false);
      previous[0] = true;
      for (const segment of segments) {
        const next = Array<boolean>(parts.length + 1).fill(false);
        for (let index = 0; index <= parts.length; index++) {
          tick();
          next[index] =
            segment === '**'
              ? previous[index] || (index > 0 && next[index - 1])
              : index > 0 &&
                previous[index - 1] &&
                matchPart(parts[index - 1], segment);
        }
        previous = next;
      }
      if (previous[parts.length]) {
        if (negative) excluded = true;
        else included = true;
      }
    }
  } catch {
    return false;
  }
  return included && !excluded;
}
