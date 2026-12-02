import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Stats } from 'node:fs';
import {
  readProjectNodeConfig,
  readProjectNodeRequirements,
  type IProjectNodeFsDeps,
} from '@/node-runtime/probes/project-node-reader';

function makeStat(opts: {
  isFile?: boolean;
  isSymbolicLink?: boolean;
  size?: number;
}): Stats {
  return {
    isFile: () => opts.isFile ?? true,
    isSymbolicLink: () => opts.isSymbolicLink ?? false,
    size: opts.size ?? 16,
  } as unknown as Stats;
}

describe('project-node-reader', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads .nvmrc, .node-version, and package.json#engines.node in precedence order from real files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pkgsteward-node-reader-'));
    tempDirs.push(dir);
    writeFileSync(join(dir, '.nvmrc'), 'v20.18.1 # pinned\n', 'utf8');
    writeFileSync(join(dir, '.node-version'), '22.18.0\n', 'utf8');
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        name: 'sample-app',
        engines: { node: '>=22.18.0' },
      }),
      'utf8',
    );

    const config = await readProjectNodeConfig(dir);

    expect(config.manifestState).toBe('ok');
    expect(config.packageName).toBe('sample-app');
    expect(config.requirements).toEqual([
      {
        source: '.nvmrc',
        raw: 'v20.18.1 # pinned',
        normalizedRange: '20.18.1',
        suggestedVersion: '20.18.1',
      },
      {
        source: '.node-version',
        raw: '22.18.0',
        normalizedRange: '22.18.0',
        suggestedVersion: '22.18.0',
      },
      {
        source: 'package.json#engines.node',
        raw: '>=22.18.0',
        normalizedRange: '>=22.18.0',
        suggestedVersion: '22.18.0',
      },
    ]);
  });

  it('ignores missing files and invalid package.json cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pkgsteward-node-reader-'));
    tempDirs.push(dir);
    mkdirSync(join(dir, 'sub'), { recursive: true });
    writeFileSync(join(dir, 'sub', 'package.json'), '{not-valid-json', 'utf8');

    const requirements = await readProjectNodeRequirements(join(dir, 'sub'));
    expect(requirements).toEqual([]);
  });

  it('ignores comment-only .nvmrc and .node-version files cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pkgsteward-node-reader-'));
    tempDirs.push(dir);
    writeFileSync(
      join(dir, '.nvmrc'),
      '# pin node version\n  # second comment\n',
      'utf8',
    );
    writeFileSync(join(dir, '.node-version'), '\uFEFF# comment only\n', 'utf8');

    const requirements = await readProjectNodeRequirements(dir);
    expect(requirements).toEqual([]);
  });

  it('skips symlinked config files without reading them', async () => {
    const readPaths: string[] = [];
    const root = 'D:\\Projects\\app';
    const deps: IProjectNodeFsDeps = {
      lstat: (filePath) => {
        if (filePath.endsWith('.nvmrc')) {
          return Promise.resolve(
            makeStat({ isFile: false, isSymbolicLink: true }),
          );
        }
        if (filePath.endsWith('.node-version')) {
          return Promise.resolve(
            makeStat({ isFile: true, isSymbolicLink: false }),
          );
        }
        return Promise.reject(
          Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
        );
      },
      realpath: (filePath) => Promise.resolve(filePath),
      readFile: (filePath) => {
        readPaths.push(filePath);
        return Promise.resolve('22.18.0\n');
      },
    };

    const requirements = await readProjectNodeRequirements(root, deps);

    expect(readPaths).toEqual([join(root, '.node-version')]);
    expect(requirements).toEqual([
      {
        source: '.node-version',
        raw: '22.18.0',
        normalizedRange: '22.18.0',
        suggestedVersion: '22.18.0',
      },
    ]);
  });

  it('rejects files whose realpath escapes projectDirReal', async () => {
    const readPaths: string[] = [];
    const root = 'D:\\Projects\\app';
    const deps: IProjectNodeFsDeps = {
      lstat: () =>
        Promise.resolve(makeStat({ isFile: true, isSymbolicLink: false })),
      realpath: (filePath) => {
        if (filePath.endsWith('.nvmrc')) {
          return Promise.resolve('C:\\Windows\\System32\\secret.txt');
        }
        return Promise.resolve(filePath);
      },
      readFile: (filePath) => {
        readPaths.push(filePath);
        if (filePath.endsWith('package.json')) {
          return Promise.resolve(
            JSON.stringify({ name: 'ok', engines: { node: '>=22.18' } }),
          );
        }
        return Promise.resolve('20.0.0');
      },
    };

    const config = await readProjectNodeConfig(root, deps);

    expect(readPaths).not.toContain(join(root, '.nvmrc'));
    expect(config.requirements.map((item) => item.source)).toEqual([
      '.node-version',
      'package.json#engines.node',
    ]);
  });

  it('enforces byte caps before reading oversized config files', async () => {
    const readPaths: string[] = [];
    const root = 'D:\\Projects\\app';
    const deps: IProjectNodeFsDeps = {
      lstat: (filePath) => {
        if (filePath.endsWith('.nvmrc')) {
          return Promise.resolve(makeStat({ size: 2048 }));
        }
        if (filePath.endsWith('package.json')) {
          return Promise.resolve(makeStat({ size: 3 * 1024 * 1024 }));
        }
        return Promise.reject(
          Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
        );
      },
      realpath: (filePath) => Promise.resolve(filePath),
      readFile: (filePath) => {
        readPaths.push(filePath);
        return Promise.resolve('20.0.0');
      },
    };

    const requirements = await readProjectNodeRequirements(root, deps);

    expect(readPaths).toEqual([]);
    expect(requirements).toEqual([]);
  });

  it('reports manifestState="ok" for valid plain-object package.json without engines.node', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pkgsteward-node-reader-'));
    tempDirs.push(dir);
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'plain-app', version: '1.0.0' }),
      'utf8',
    );

    const config = await readProjectNodeConfig(dir);

    expect(config.manifestState).toBe('ok');
    expect(config.packageName).toBe('plain-app');
    expect(config.requirements).toEqual([]);
  });

  it('reports manifestState="missing_manifest" when package.json is absent (ENOENT/ENOTDIR) while preserving .nvmrc', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pkgsteward-node-reader-'));
    tempDirs.push(dir);
    writeFileSync(join(dir, '.nvmrc'), '22.18.0\n', 'utf8');

    const realMissing = await readProjectNodeConfig(dir);
    expect(realMissing.manifestState).toBe('missing_manifest');
    expect(realMissing.packageName).toBeNull();
    expect(realMissing.requirements).toHaveLength(1);
    expect(realMissing.requirements[0]?.source).toBe('.nvmrc');

    const depsEnotdir: IProjectNodeFsDeps = {
      lstat: () =>
        Promise.reject(
          Object.assign(new Error('ENOTDIR'), { code: 'ENOTDIR' }),
        ),
      realpath: (p) => Promise.resolve(p),
      readFile: () => Promise.resolve(''),
    };
    const enotdirConfig = await readProjectNodeConfig(
      'D:\\Projects\\not-a-dir',
      depsEnotdir,
    );
    expect(enotdirConfig.manifestState).toBe('missing_manifest');
  });

  it('reports manifestState="invalid_manifest" for corrupt JSON, non-plain-object, symlink, non-file, oversize, bad UTF-8, and inaccessible projectDir', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pkgsteward-node-reader-'));
    tempDirs.push(dir);

    // 1. Corrupt JSON
    writeFileSync(join(dir, 'package.json'), '{not-valid-json', 'utf8');
    expect((await readProjectNodeConfig(dir)).manifestState).toBe(
      'invalid_manifest',
    );

    // 2. Non-plain-object JSON values
    for (const raw of ['[]', 'null', '"hello"', '42']) {
      writeFileSync(join(dir, 'package.json'), raw, 'utf8');
      expect((await readProjectNodeConfig(dir)).manifestState).toBe(
        'invalid_manifest',
      );
    }

    // 3. Invalid raw bytes / bad UTF-8 causing invalid JSON
    writeFileSync(
      join(dir, 'package.json'),
      Buffer.from([0xff, 0xfe, 0x00, 0x7b]),
    );
    expect((await readProjectNodeConfig(dir)).manifestState).toBe(
      'invalid_manifest',
    );

    // 4. Symlinked package.json
    const root = 'D:\\Projects\\app';
    const symlinkDeps: IProjectNodeFsDeps = {
      lstat: (filePath) =>
        filePath.endsWith('package.json')
          ? Promise.resolve(makeStat({ isFile: false, isSymbolicLink: true }))
          : Promise.reject(
              Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
            ),
      realpath: (p) => Promise.resolve(p),
      readFile: () => Promise.resolve('{}'),
    };
    expect((await readProjectNodeConfig(root, symlinkDeps)).manifestState).toBe(
      'invalid_manifest',
    );

    // 5. Non-file (e.g. directory named package.json)
    const dirFileDeps: IProjectNodeFsDeps = {
      lstat: (filePath) =>
        filePath.endsWith('package.json')
          ? Promise.resolve(makeStat({ isFile: false, isSymbolicLink: false }))
          : Promise.reject(
              Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
            ),
      realpath: (p) => Promise.resolve(p),
      readFile: () => Promise.resolve('{}'),
    };
    expect((await readProjectNodeConfig(root, dirFileDeps)).manifestState).toBe(
      'invalid_manifest',
    );

    // 6. Oversized package.json
    const oversizeDeps: IProjectNodeFsDeps = {
      lstat: (filePath) =>
        filePath.endsWith('package.json')
          ? Promise.resolve(makeStat({ size: 3 * 1024 * 1024 }))
          : Promise.reject(
              Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
            ),
      realpath: (p) => Promise.resolve(p),
      readFile: () => Promise.resolve('{}'),
    };
    expect(
      (await readProjectNodeConfig(root, oversizeDeps)).manifestState,
    ).toBe('invalid_manifest');

    // 7. readFile throws (EACCES / decode failure)
    const readErrorDeps: IProjectNodeFsDeps = {
      lstat: (filePath) =>
        filePath.endsWith('package.json')
          ? Promise.resolve(makeStat({ isFile: true, isSymbolicLink: false }))
          : Promise.reject(
              Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
            ),
      realpath: (p) => Promise.resolve(p),
      readFile: () => Promise.reject(new Error('Invalid UTF-8 sequence')),
    };
    expect(
      (await readProjectNodeConfig(root, readErrorDeps)).manifestState,
    ).toBe('invalid_manifest');

    // 8. Inaccessible projectDir (realpath throws)
    const inaccessibleDirDeps: IProjectNodeFsDeps = {
      lstat: () => Promise.resolve(makeStat({})),
      realpath: () =>
        Promise.reject(Object.assign(new Error('EACCES'), { code: 'EACCES' })),
      readFile: () => Promise.resolve('{}'),
    };
    expect(
      (await readProjectNodeConfig(root, inaccessibleDirDeps)).manifestState,
    ).toBe('invalid_manifest');

    // 9. lstat throws non-ENOENT/non-ENOTDIR error (e.g. EACCES) on package.json
    const eaccesLstatDeps: IProjectNodeFsDeps = {
      lstat: (filePath) =>
        filePath.endsWith('package.json')
          ? Promise.reject(
              Object.assign(new Error('EACCES'), { code: 'EACCES' }),
            )
          : Promise.reject(
              Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
            ),
      realpath: (p) => Promise.resolve(p),
      readFile: () => Promise.resolve('{}'),
    };
    expect(
      (await readProjectNodeConfig(root, eaccesLstatDeps)).manifestState,
    ).toBe('invalid_manifest');

    // 10. package.json realpath escapes projectDirReal
    const escapeDeps: IProjectNodeFsDeps = {
      lstat: (filePath) =>
        filePath.endsWith('package.json')
          ? Promise.resolve(makeStat({ isFile: true, isSymbolicLink: false }))
          : Promise.reject(
              Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
            ),
      realpath: (filePath) =>
        filePath.endsWith('package.json')
          ? Promise.resolve('C:\\Windows\\System32\\package.json')
          : Promise.resolve(filePath),
      readFile: () => Promise.resolve('{}'),
    };
    expect((await readProjectNodeConfig(root, escapeDeps)).manifestState).toBe(
      'invalid_manifest',
    );
  });
});
