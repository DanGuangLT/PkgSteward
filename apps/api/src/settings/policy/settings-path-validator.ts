import { basename, dirname, join } from 'node:path';
import { ValidationException } from '@/common/exceptions/app.exception';
import { hasTraversalSegment } from '@/common/utils/path.util';
import type { PathGuardService } from '@/core/path-guard/path-guard.service';
import type { ISettingsFs } from '@/settings/storage/settings-fs';

export async function assertPluginDirSafe(
  directory: string | null,
  pathGuard: PathGuardService,
  fs: ISettingsFs,
): Promise<void> {
  if (!directory) return;
  if (directory.includes('\0') || hasTraversalSegment(directory)) {
    throw new ValidationException(
      'plugins.directory must not contain null bytes or ".." traversal segments',
    );
  }
  if ((await pathGuard.findDenyReason(directory)) !== null) {
    throw new ValidationException(
      'plugins.directory cannot point inside a protected system or application directory',
    );
  }

  try {
    const stat = await fs.lstat(directory);
    if (stat.isSymbolicLink()) {
      throw new ValidationException(
        'plugins.directory cannot be a symbolic link or junction',
      );
    }
  } catch (error) {
    if (error instanceof ValidationException) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      throw new ValidationException(
        `Cannot inspect plugins.directory "${directory}": ${(error as Error).message}`,
      );
    }
  }

  let probe = directory;
  const suffix: string[] = [];
  while (true) {
    try {
      const realProbe = await fs.realpath(probe);
      const candidate =
        suffix.length > 0 ? join(realProbe, ...suffix.reverse()) : realProbe;
      if ((await pathGuard.findDenyReason(candidate)) !== null) {
        throw new ValidationException(
          'plugins.directory cannot resolve inside a protected system or application directory',
        );
      }
      break;
    } catch (error) {
      if (error instanceof ValidationException) throw error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        const parent = dirname(probe);
        if (parent === probe) break;
        suffix.push(basename(probe));
        probe = parent;
        continue;
      }
      throw new ValidationException(
        `Cannot inspect plugins.directory "${directory}": ${(error as Error).message}`,
      );
    }
  }
}
