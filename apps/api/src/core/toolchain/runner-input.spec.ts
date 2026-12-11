import { readFileSync } from 'node:fs';
import { join, resolve, win32 as path } from 'node:path';
import {
  readRunnerInput,
  revalidateRunnerInput,
} from '@/core/toolchain/runner-input';
import { buildRunCommand } from '@/npm-runner/execution/runner-command';
import {
  ForbiddenException,
  NotFoundException,
} from '@/common/exceptions/app.exception';
import {
  fileStat,
  fsFixture,
  key,
  root,
  npmDir,
  tool,
} from '@/npm-runner/__fixtures__/runner-test.fixture';
import type {
  IRunnerInput,
  IRunnerInputDeps,
} from '@/core/toolchain/toolchain.types';
import type {
  IRunJob,
  IRunRequest,
} from '@/npm-runner/interfaces/npm-runner.types';
import { RUN_ACTIONS } from '@/core/toolchain/toolchain.types';
import { resolveRunnerTool } from '@/core/toolchain/runner-tool';
import { NpmRunnerService } from '@/npm-runner/npm-runner.service';
import { MutationGateService } from '@/core/mutation-gate/mutation-gate.service';
import type { INpmRunnerRuntime } from '@/npm-runner/interfaces/npm-runner.runtime';
import type { IRunProcessExit } from '@/core/toolchain/runner-process';

import { PROJECT_LOCK_BYTES } from '@/core/npm-registry/registry-spec.util';
import type { ProjectScanSnapshot } from '@/core/toolchain/toolchain.types';

const fixtureText = (name: string) =>
  readFileSync(join(__dirname, '../../npm-runner/__fixtures__', name), 'utf8');
const manifest = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    name: 'TEST-project',
    dependencies: { alpha: '^1.0.0' },
    scripts: { dev: 'echo TEST' },
    ...extra,
  });
const setup = () => {
  const f = fsFixture();
  const read = (
    request = root,
    scan: ProjectScanSnapshot | null = f.scan,
    deps: IRunnerInputDeps = f.deps,
  ) => Promise.resolve().then(() => readRunnerInput(request, scan, deps));
  const revalidate = (
    previous: IRunnerInput,
    expectedHash = previous.inputHash,
  ) =>
    Promise.resolve().then(() =>
      revalidateRunnerInput(previous, expectedHash, f.deps),
    );
  return { ...f, read, revalidate };
};

describe('runner input: guarded current filesystem, scan and hash', () => {
  it('uses exact current scan membership, canonical cwd and fresh manifest rather than scan PM metadata', async () => {
    const f = setup();
    f.put(
      path.join(root, 'package.json'),
      fixtureText('commands/manifest.json'),
    );
    const input = await f.read(root.toUpperCase());
    expect(input.path.toLowerCase()).toBe(root.toLowerCase());
    expect(input.requestPath).toBe(root.toUpperCase());
    expect(input.scanId).toBe(f.scan.scanId);
    expect(input.manager).toBe('npm');
    expect(input.manifest.name).toBe('TEST-command-project');
    expect(input.inputHash).toMatch(/^[a-f0-9]{64}$/);
    expect(input.warnings).toContain('NO_LOCKFILE');
    expect(f.assertAllowed).toHaveBeenCalledWith(
      path.resolve(root.toUpperCase()),
    );
  });
  it.each([
    '',
    'D:relative',
    '\\rooted',
    '\\\\host\\share',
    '\\\\?\\D:\\project',
    'D:\\TEST\\..\\project',
    'D:\\TEST\\x\0',
    'D:\\TEST\\x\r',
    'D:\\TEST\\x\n',
  ])('rejects malformed path before IO: %p', async (request) => {
    const f = setup();
    await expect(f.read(request)).rejects.toThrow();
    expect(f.open).not.toHaveBeenCalled();
  });
  it('requires a scan and exact membership, not a parent/child or prefix match', async () => {
    const f = setup();
    await expect(f.read(root, null)).rejects.toThrow();
    for (const request of [
      'D:\\TEST',
      path.join(root, 'child'),
      `${root}-other`,
    ]) {
      await expect(f.read(request)).rejects.toMatchObject({
        details: { reason: 'PROJECT_NOT_SCANNED' },
      });
    }
    expect(f.open).not.toHaveBeenCalled();
  });
  it('propagates the shared guard refusal without opening client files', async () => {
    const f = setup();
    f.assertAllowed.mockRejectedValueOnce(new Error('TEST denied'));
    await expect(f.read()).rejects.toThrow('TEST denied');
    expect(f.open).not.toHaveBeenCalled();
  });
  it('rejects a missing directory, missing manifest, and malformed manifest with specific reason codes', async () => {
    const fDirGuard = setup();
    fDirGuard.assertAllowed.mockRejectedValueOnce(
      new NotFoundException('Path'),
    );
    await expect(fDirGuard.read()).rejects.toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
      details: { reason: 'PROJECT_DIR_MISSING' },
    });

    const fDirLstat = setup();
    const originalLstat = fDirLstat.lstat.getMockImplementation()!;
    fDirLstat.lstat.mockImplementationOnce(() =>
      Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' })),
    );
    await expect(fDirLstat.read()).rejects.toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
      details: { reason: 'PROJECT_DIR_MISSING' },
    });
    fDirLstat.lstat.mockImplementation(originalLstat);

    const fNotDir = setup();
    fNotDir.stats.set(key(root), {
      ...fNotDir.stats.get(key(root))!,
      isDirectory: () => false,
      isFile: () => true,
    });
    await expect(fNotDir.read()).rejects.toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
      details: { reason: 'PROJECT_DIR_MISSING' },
    });

    const f = setup();
    f.remove(path.join(root, 'package.json'));
    await expect(f.read()).rejects.toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
      details: { reason: 'MANIFEST_MISSING' },
    });
    f.put(path.join(root, 'package.json'), 'TEST invalid JSON');
    await expect(f.read()).rejects.toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      details: { reason: 'MANIFEST_INVALID_JSON' },
    });
  });
  it.each(['root', 'manifest'] as const)(
    'refuses a visible %s symlink/junction',
    async (target) => {
      const f = setup();
      const file = target === 'root' ? root : path.join(root, 'package.json');
      const before = f.stats.get(key(file))!;
      f.stats.set(key(file), { ...before, isSymbolicLink: () => true });
      await expect(f.read()).rejects.toMatchObject(
        target === 'root'
          ? {
              code: 'CONFLICT',
              details: { reason: 'PROJECT_SYMLINK_REPLACED' },
            }
          : { code: 'CONFLICT', details: { reason: 'CONFIG_UNSUPPORTED' } },
      );
      expect(f.events).not.toContain(
        `read:${key(path.join(root, 'package.json'))}`,
      );
    },
  );
  it.each([false, true])(
    'reports PROJECT_SYMLINK_REPLACED when PathGuard resolves a scanned symlinked root (targetInScan=%s)',
    async (targetInScan) => {
      const f = setup();
      f.directory('D:\\TEST\\other');
      f.realpaths.set(key(root), 'D:\\TEST\\other');
      f.stats.set(key(root), {
        ...f.stats.get(key(root))!,
        isSymbolicLink: () => true,
      });
      if (targetInScan) {
        f.scan.projects.push({
          ...f.scan.projects[0],
          path: 'D:\\TEST\\other',
        });
      }
      await expect(f.read()).rejects.toMatchObject({
        code: 'CONFLICT',
        details: { reason: 'PROJECT_SYMLINK_REPLACED' },
      });
      expect(f.events).not.toContain(
        `read:${key(path.join(root, 'package.json'))}`,
      );
    },
  );
  it('keeps INPUT_CHANGED for non-symlink realpath redirects or unscanned symlink aliases', async () => {
    const fNonSymlink = setup();
    fNonSymlink.directory('D:\\TEST\\other');
    fNonSymlink.realpaths.set(key(root), 'D:\\TEST\\other');
    await expect(fNonSymlink.read()).rejects.toMatchObject({
      code: 'CONFLICT',
      details: { reason: 'INPUT_CHANGED' },
    });

    const fAlias = setup();
    fAlias.directory('D:\\TEST\\alias');
    fAlias.stats.set(key('D:\\TEST\\alias'), {
      ...fAlias.stats.get(key('D:\\TEST\\alias'))!,
      isSymbolicLink: () => true,
    });
    fAlias.realpaths.set(key('D:\\TEST\\alias'), root);
    await expect(fAlias.read('D:\\TEST\\alias')).rejects.toMatchObject({
      code: 'CONFLICT',
      details: { reason: 'INPUT_CHANGED' },
    });
  });
  it('refuses an outside manifest realpath before opening it', async () => {
    const f = setup();
    const file = path.join(root, 'package.json');
    f.realpaths.set(key(file), 'E:\\OUTSIDE\\package.json');
    await expect(f.read()).rejects.toThrow();
    expect(f.events).not.toContain(`open:${key(file)}`);
  });
  it('F4: compares prechecked identity with opened fstat before consuming any wrong-inode bytes', async () => {
    const f = setup();
    const file = path.join(root, 'package.json');
    const before = f.stats.get(key(file))!;
    f.openedStats.set(key(file), { ...before, ino: before.ino + 1 });
    await expect(f.read()).rejects.toMatchObject({
      details: { reason: 'INPUT_CHANGED' },
    });
    expect(f.events).not.toContain(`read:${key(file)}`);
    expect(f.close).toHaveBeenCalled();
  });
  it('closes a handle and rejects an observed parent swap after open', async () => {
    const f = setup();
    const file = path.join(root, 'package.json');
    f.onEvent((event) => {
      if (event === `open:${key(file)}`)
        f.realpaths.set(key(root), 'E:\\OUTSIDE');
    });
    await expect(f.read()).rejects.toMatchObject({
      details: { reason: 'INPUT_CHANGED' },
    });
    expect(f.close).toHaveBeenCalled();
  });
  it('does not claim the remaining cwd/spawn parent-swap gap is closed', async () => {
    const f = setup();
    const input = await f.read();
    expect(input.warnings).toContain('PATH_RACE_RESIDUAL');
    // This read is a snapshot. No cwd-bound handle or Windows process containment exists.
    f.realpaths.set(key(root), 'E:\\OUTSIDE');
    expect(input.path.toLowerCase()).toBe(root.toLowerCase());
    await expect(f.revalidate(input)).rejects.toMatchObject({
      details: { reason: 'INPUT_CHANGED' },
    });
  });
  it.each(['ino', 'dev', 'mtimeMs', 'ctimeMs', 'size'] as const)(
    'detects changed %s after a read',
    async (field) => {
      const f = setup();
      const file = path.join(root, 'package.json');
      f.onEvent((event) => {
        if (event === `read:${key(file)}`) {
          const before = f.stats.get(key(file))!;
          f.stats.set(key(file), { ...before, [field]: before[field] + 1 });
        }
      });
      await expect(f.read()).rejects.toMatchObject({
        details: { reason: 'INPUT_CHANGED' },
      });
    },
  );
  it('hashes root/scan/manifest and absence, presence and bytes of every fixed marker', async () => {
    const f = setup();
    const initial = await f.read();
    expect((await f.read()).inputHash).toBe(initial.inputHash);
    const markers = [
      'package-lock.json',
      'npm-shrinkwrap.json',
      'pnpm-lock.yaml',
      'yarn.lock',
      '.npmrc',
      '.yarnrc',
      '.yarnrc.yml',
      'pnpm-workspace.yaml',
    ];
    for (const marker of markers) {
      const file = path.join(root, marker);
      const text = marker.endsWith('.json')
        ? '{}'
        : marker.endsWith('.yaml')
          ? 'packages: []\n'
          : '# TEST marker\n';
      f.put(file, text);
      const present = await f.read();
      expect(present.inputHash).not.toBe(initial.inputHash);
      f.put(file, `${text}\n`);
      expect((await f.read()).inputHash).not.toBe(present.inputHash);
      f.remove(file);
      expect((await f.read()).inputHash).toBe(initial.inputHash);
    }
    f.scan.scanId = '00000000-0000-4000-8000-000000000002';
    expect((await f.read()).inputHash).not.toBe(initial.inputHash);
    f.put(path.join(root, 'package.json'), `${manifest()}\n`);
    expect((await f.read()).inputHash).not.toBe(initial.inputHash);
  });
  it('includes the canonical root and selected distribution identity/version in the hash', async () => {
    const f = setup();
    const initial = await f.read();
    f.resolveTool.mockResolvedValue({ ...tool(), version: '11.18.0' });
    expect((await f.read()).inputHash).not.toBe(initial.inputHash);
    const changed = tool();
    changed.identities[0].stat = fileStat(1, { ino: 99 });
    f.resolveTool.mockResolvedValue(changed);
    expect((await f.read()).inputHash).not.toBe(initial.inputHash);
    f.resolveTool.mockResolvedValue(tool());
    const other = 'D:\\TEST\\other';
    f.put(path.join(other, 'package.json'), manifest());
    f.scan.projects[0].path = other;
    expect((await f.read(other)).inputHash).not.toBe(initial.inputHash);
  });
  it('rejects stale expected hash and a changed latest scan before launch', async () => {
    const f = setup();
    const previous = await f.read();
    await expect(f.revalidate(previous, 'b'.repeat(64))).rejects.toMatchObject({
      details: { reason: 'INPUT_CHANGED' },
    });
    f.scan.scanId = '00000000-0000-4000-8000-000000000002';
    await expect(f.revalidate(previous)).rejects.toMatchObject({
      details: { reason: 'INPUT_CHANGED' },
    });
  });
  it('re-reads script own-property and command text; removed/changed scripts invalidate input', async () => {
    const f = setup();
    const previous = await f.read();
    f.put(
      path.join(root, 'package.json'),
      manifest({ scripts: { dev: 'echo TEST changed' } }),
    );
    await expect(f.revalidate(previous)).rejects.toMatchObject({
      details: { reason: 'INPUT_CHANGED' },
    });
    f.put(path.join(root, 'package.json'), manifest({ scripts: {} }));
    await expect(f.revalidate(previous)).rejects.toMatchObject({
      details: { reason: 'INPUT_CHANGED' },
    });
  });
  it.each([
    ['package-lock.json', 'npm'],
    ['npm-shrinkwrap.json', 'npm'],
    ['pnpm-lock.yaml', 'pnpm'],
    ['yarn.lock', 'yarn'],
  ] as const)(
    'selects %s family as %s without trusting scan metadata',
    async (marker, manager) => {
      const f = setup();
      f.put(
        path.join(root, marker),
        marker.endsWith('.json') ? '{}' : '# TEST',
      );
      const input = await f.read();
      expect(input.manager).toBe(manager);
      if (manager === 'yarn') expect(input.reason).toBe('UNSUPPORTED_MANAGER');
      else expect(input.reason).toBeNull();
    },
  );
  it('treats shrinkwrap/package-lock as one npm family and refuses multiple unpinned families', async () => {
    const f = setup();
    f.put(path.join(root, 'package-lock.json'), '{}');
    f.put(path.join(root, 'npm-shrinkwrap.json'), '{}');
    expect((await f.read()).manager).toBe('npm');
    f.put(path.join(root, 'pnpm-lock.yaml'), '# TEST');
    expect(await f.read()).toMatchObject({
      manager: 'ambiguous',
      reason: 'UNSUPPORTED_MANAGER',
    });
  });
  it('refuses a pin with any conflicting lock family even if its own lock exists', async () => {
    const f = setup();
    f.put(
      path.join(root, 'package.json'),
      manifest({ packageManager: 'npm@11.17.0' }),
    );
    f.put(path.join(root, 'package-lock.json'), '{}');
    f.put(path.join(root, 'pnpm-lock.yaml'), '# TEST');
    expect((await f.read()).reason).toBe('LOCKFILE_MISMATCH');
  });
  it.each([
    'yarn@1.22.22',
    'yarn@4.0.0',
    'npm@invalid',
    'bun@1.0.0',
    'npm@^11.0.0',
    '',
  ])('refuses unsupported/bogus pin %p', async (packageManager) => {
    const f = setup();
    f.put(path.join(root, 'package.json'), manifest({ packageManager }));
    expect((await f.read()).reason).toBe('UNSUPPORTED_MANAGER');
  });
  it.each(['npm', 'pnpm'] as const)(
    'uses %s same-major pins with warning, refuses different major',
    async (manager) => {
      const f = setup();
      f.put(
        path.join(root, 'package.json'),
        manifest({ packageManager: `${manager}@11.0.0+sha512.TEST` }),
      );
      const input = await f.read();
      expect(input).toMatchObject({
        manager,
        reason: null,
      });
      expect(input.warnings).toContain('PACKAGE_MANAGER_PIN_DIFFERS');
      f.put(
        path.join(root, 'package.json'),
        manifest({ packageManager: `${manager}@10.0.0` }),
      );
      expect((await f.read()).reason).toBe('TOOL_VERSION_MISMATCH');
      f.put(
        path.join(root, 'package.json'),
        manifest({ packageManager: `${manager}@${tool(manager).version}` }),
      );
      expect((await f.read()).warnings).not.toContain(
        'PACKAGE_MANAGER_PIN_DIFFERS',
      );
    },
  );
  it.each(['.yarnrc.yml', 'yarn.lock'])(
    'detects Yarn marker %s without parsing config/plugins',
    async (marker) => {
      const f = setup();
      f.put(path.join(root, marker), 'TEST deliberately not YAML');
      expect((await f.read()).reason).toBe('UNSUPPORTED_MANAGER');
      expect(f.resolveTool).not.toHaveBeenCalled();
    },
  );
  it.each([
    'global=true',
    'GLOBAL = true',
    'prefix=C:\\outside',
    'location=global',
    'dir=../outside',
    'modules-dir=../outside',
    'virtual-store-dir=C:/outside',
    'lockfile-dir=../outside',
    'manage-package-manager-versions=true',
    'managePackageManagerVersions=true',
    'yarn-path=../tool.js',
    'yarnPath: ../tool.js',
  ])('refuses local redirect/version-substitution config %p', async (text) => {
    const f = setup();
    f.put(path.join(root, '.npmrc'), text);
    expect((await f.read()).reason).toBe('CONFIG_UNSUPPORTED');
  });
  it('permits normal registry/credential data without leaking contents in results', async () => {
    const f = setup();
    f.put(
      path.join(root, '.npmrc'),
      'registry=https://TEST.example/\n//TEST.example/:_authToken=TEST-private-token\n',
    );
    const input = await f.read();
    expect(input.reason).toBeNull();
    expect(JSON.stringify(input)).not.toContain('TEST-private-token');
  });
  it('refuses a hostile npmrc fixture without leaking its path/config text', async () => {
    const f = setup();
    f.put(path.join(root, '.npmrc'), fixtureText('hostile/prefix.npmrc'));
    const input = await f.read();
    expect(input.reason).toBe('CONFIG_UNSUPPORTED');
    expect(JSON.stringify(input)).not.toContain('D:\\TEST\\outside');
  });
  it('makes a missing tool safe unavailable metadata rather than fake npm', async () => {
    const f = setup();
    f.put(path.join(root, 'pnpm-lock.yaml'), '# TEST');
    f.resolveTool.mockRejectedValue(
      Object.assign(new Error('TEST absent'), {
        details: { reason: 'TOOL_NOT_FOUND' },
      }),
    );
    expect(await f.read()).toMatchObject({
      manager: 'pnpm',
      tool: null,
      reason: 'TOOL_NOT_FOUND',
    });
  });
});

// TEST npm 12 scenarios; không phải yêu cầu nghiệp vụ.
describe('runner npm 12 policy and shrinkwrap refusal', () => {
  const setupNpm12 = () => {
    const f = setup();
    f.resolveTool.mockResolvedValue(tool('npm', '12.2.2'));
    return f;
  };
  it.each([
    [undefined, false],
    ['npm@12.2.2', false],
    ['npm@12.1.0', true],
    ['npm@12.1.0+sha512.TEST', true],
  ] as const)(
    'accepts pin %p with warning=%s',
    async (packageManager, warning) => {
      const f = setupNpm12();
      f.put(path.join(root, 'package.json'), manifest({ packageManager }));
      const input = await f.read();
      expect(input).toMatchObject({
        manager: 'npm',
        reason: null,
        tool: { version: '12.2.2' },
      });
      expect(input.warnings.includes('PACKAGE_MANAGER_PIN_DIFFERS')).toBe(
        warning,
      );
    },
  );
  it.each([
    ['11.17.0', 'npm@12.2.2'],
    ['12.2.2', 'npm@11.17.0'],
    ['12.2.2', 'npm@13.0.0'],
  ])('refuses installed %s versus pin %s', async (version, packageManager) => {
    const f = setup();
    f.resolveTool.mockResolvedValue(tool('npm', version));
    f.put(path.join(root, 'package.json'), manifest({ packageManager }));
    expect((await f.read()).reason).toBe('TOOL_VERSION_MISMATCH');
  });
  it.each([
    ['npm', '13.0.0', 'npm@13.0.0'],
    ['npm', '12.2.2-rc.1', 'npm@12.2.2-rc.1'],
    ['pnpm', '13.0.0', 'pnpm@13.0.0'],
    ['pnpm', '12.21.0-rc.1', 'pnpm@12.21.0-rc.1'],
  ] as const)(
    'refuses forged installed %s %s even with matching pin %s',
    async (manager, version, packageManager) => {
      const f = setup();
      f.resolveTool.mockResolvedValue(tool(manager, version));
      f.put(path.join(root, 'package.json'), manifest({ packageManager }));
      expect((await f.read()).reason).toBe('TOOL_VERSION_MISMATCH');
    },
  );
  describe.each([false, true])('package-lock present=%s', (packageLock) => {
    it.each([undefined, 'npm@12.2.2', 'npm@11.17.0'])(
      'vetoes shrinkwrap before repairable mismatch for pin %p and every action',
      async (packageManager) => {
        const f = setupNpm12();
        f.put(path.join(root, 'package.json'), manifest({ packageManager }));
        f.put(path.join(root, 'npm-shrinkwrap.json'), '{}');
        if (packageLock) f.put(path.join(root, 'package-lock.json'), '{}');
        const input = await f.read();
        expect(input.reason).toBe('SHRINKWRAP_UNSUPPORTED_NPM12');
        expect(input.tool?.version).toBe('12.2.2');
        expect(input.lockFiles).toEqual(
          packageLock
            ? ['npm-shrinkwrap.json', 'package-lock.json']
            : ['npm-shrinkwrap.json'],
        );
        expect(input.warnings).not.toContain('NO_LOCKFILE');
        expect.assertions(4 + RUN_ACTIONS.length);
        for (const action of RUN_ACTIONS) {
          const request: IRunRequest = {
            path: input.path,
            action,
            inputHash: input.inputHash,
            requestId: '00000000-0000-4000-8000-000000000001',
            ...(action === 'script'
              ? { script: 'dev' }
              : action.endsWith('_one')
                ? { package: 'alpha' }
                : {}),
          };
          try {
            buildRunCommand(input, request);
          } catch (error: unknown) {
            expect(error).toMatchObject({
              details: { reason: 'SHRINKWRAP_UNSUPPORTED_NPM12' },
            });
          }
        }
      },
    );
    it('keeps npm 11 shrinkwrap execution eligible', async () => {
      const f = setup();
      f.put(path.join(root, 'npm-shrinkwrap.json'), '{}');
      if (packageLock) f.put(path.join(root, 'package-lock.json'), '{}');
      expect((await f.read()).reason).toBeNull();
    });
  });
  it.each(['create', 'remove', 'replace'] as const)(
    'detects shrinkwrap %s as INPUT_CHANGED for npm 12',
    async (change) => {
      const f = setupNpm12();
      const marker = path.join(root, 'npm-shrinkwrap.json');
      if (change !== 'create') f.put(marker, '{}');
      const previous = await f.read();
      if (change === 'remove') f.remove(marker);
      else {
        f.put(marker, '{}');
        if (change === 'replace') {
          const before = f.stats.get(key(marker))!;
          f.stats.set(key(marker), { ...before, ino: before.ino + 1 });
        }
      }
      await expect(f.revalidate(previous)).rejects.toMatchObject({
        details: { reason: 'INPUT_CHANGED' },
      });
    },
  );
  it('retains INPUT_CHANGED for a changed shrinkwrap handle', async () => {
    const f = setupNpm12();
    const marker = path.join(root, 'npm-shrinkwrap.json');
    f.put(marker, '{}');
    const before = f.stats.get(key(marker))!;
    f.openedStats.set(key(marker), { ...before, ino: before.ino + 1 });
    await expect(f.read()).rejects.toMatchObject({
      details: { reason: 'INPUT_CHANGED' },
    });
    expect(f.events).not.toContain(`read:${key(marker)}`);
  });
  it.each(['unreadable', 'link', 'oversize', 'outside'] as const)(
    'fails closed before resolving npm 12 for %s shrinkwrap',
    async (fault) => {
      const f = setupNpm12();
      const marker = path.join(root, 'npm-shrinkwrap.json');
      f.put(marker, '{}');
      const before = f.stats.get(key(marker))!;
      if (fault === 'unreadable') {
        const original = f.lstat.getMockImplementation()!;
        f.lstat.mockImplementation((value) =>
          key(value) === key(marker)
            ? Promise.reject(
                Object.assign(new Error('TEST denied'), { code: 'EACCES' }),
              )
            : original(value),
        );
      } else if (fault === 'link')
        f.stats.set(key(marker), { ...before, isSymbolicLink: () => true });
      else if (fault === 'oversize')
        f.stats.set(key(marker), { ...before, size: PROJECT_LOCK_BYTES + 1 });
      else f.realpaths.set(key(marker), 'E:\\OUTSIDE\\npm-shrinkwrap.json');
      expect((await f.read()).reason).toBe('CONFIG_UNSUPPORTED');
      expect(f.resolveTool).not.toHaveBeenCalled();
      expect(f.events).not.toContain(`read:${key(marker)}`);
    },
  );
  it('keeps npm 12 cwd guarded and recognizes workspace leaves', async () => {
    const f = setupNpm12();
    f.put('D:\\TEST\\package.json', manifest({ workspaces: ['project'] }));
    const input = await f.read();
    expect(input.reason).toBeNull();
    expect(input.workspace).toEqual({ kind: 'leaf', root: 'D:\\TEST' });
    expect(input.path).toBe(root);
    f.realpaths.set(key(root), 'E:\\OUTSIDE');
    await expect(f.revalidate(input)).rejects.toMatchObject({
      details: { reason: 'INPUT_CHANGED' },
    });
  });
  it('retains cancellation immediately after npm 12 resolution', async () => {
    const f = setupNpm12();
    f.resolveTool.mockImplementation(() => {
      f.controller.abort();
      return Promise.resolve(tool('npm', '12.2.2'));
    });
    await expect(f.read()).rejects.toMatchObject({ name: 'AbortError' });
  });
});

// TEST pnpm 12 scenarios; không phải yêu cầu nghiệp vụ.
describe('runner pnpm 12 policy and native executable revalidation', () => {
  const setupPnpm12 = () => {
    const f = setup();
    f.put(path.join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
    f.resolveTool.mockResolvedValue(tool('pnpm', '12.21.0'));
    return f;
  };
  it.each([
    [undefined, false],
    ['pnpm@12.21.0', false],
    ['pnpm@12.0.0', true],
    ['pnpm@12.0.0+sha512.TEST', true],
  ] as const)(
    'accepts pin %p with warning=%s',
    async (packageManager, warning) => {
      const f = setupPnpm12();
      f.put(path.join(root, 'package.json'), manifest({ packageManager }));
      const input = await f.read();
      expect(input).toMatchObject({
        manager: 'pnpm',
        reason: null,
        tool: { version: '12.21.0', entry: null },
      });
      expect(input.tool?.file).toMatch(/\\pnpm\.exe$/i);
      expect(input.warnings.includes('PACKAGE_MANAGER_PIN_DIFFERS')).toBe(
        warning,
      );
    },
  );
  it.each([
    ['11.22.0', 'pnpm@12.21.0'],
    ['12.21.0', 'pnpm@11.22.0'],
    ['12.21.0', 'pnpm@10.34.9'],
    ['12.21.0', 'pnpm@13.0.0'],
  ])('refuses installed %s versus pin %s', async (version, packageManager) => {
    const f = setup();
    f.put(path.join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
    f.resolveTool.mockResolvedValue(tool('pnpm', version));
    f.put(path.join(root, 'package.json'), manifest({ packageManager }));
    expect((await f.read()).reason).toBe('TOOL_VERSION_MISMATCH');
  });
  it('revalidates pnpm 12 native executable path and detects file drift', async () => {
    const f = setupPnpm12();
    const installed = f.installTool('pnpm', '12.21.0');
    f.resolveTool.mockImplementation((manager) =>
      resolveRunnerTool(manager, f.snapshot, f.fs),
    );
    const input = await f.read();
    expect(input.reason).toBeNull();
    await expect(f.revalidate(input)).resolves.toMatchObject({
      manager: 'pnpm',
      tool: { file: installed.file, entry: null },
    });
    const before = f.stats.get(key(installed.file))!;
    f.stats.set(key(installed.file), { ...before, ino: before.ino + 1 });
    await expect(f.revalidate(input)).rejects.toMatchObject({
      details: { reason: 'INPUT_CHANGED' },
    });
  });
});

describe('runner bounded ancestors/workspaces and cancellation', () => {
  it.each([false, true])(
    'stops exclusively at a forbidden drive boundary with roots * (workspace=%s)',
    async (workspace) => {
      const f = setup();
      const request = 'D:\\work\\app';
      f.put(path.join(request, 'package.json'), manifest());
      f.put(
        'D:\\work\\package.json',
        manifest(workspace ? { workspaces: ['app'] } : {}),
      );
      f.put('D:\\package.json', manifest({ packageManager: 'yarn@4.0.0' }));
      f.scan.projects[0].path = request;
      f.deps.scanRoots = ['*'];
      f.assertAllowed.mockImplementation((value: string): Promise<string> =>
        key(value) === key('D:\\')
          ? Promise.reject(new ForbiddenException('TEST ancestor boundary'))
          : Promise.resolve(path.resolve(value)),
      );
      const input = await f.read(request);
      expect(input.reason).toBeNull();
      expect(input.workspace).toEqual(
        workspace
          ? { kind: 'leaf', root: 'D:\\work' }
          : { kind: 'standalone', root: null },
      );
      expect(f.events).toContain(`read:${key('D:\\work\\package.json')}`);
      for (const operation of ['lstat', 'realpath', 'open', 'read']) {
        expect(f.events).not.toContain(`${operation}:${key('D:\\')}`);
        expect(f.events).not.toContain(
          `${operation}:${key('D:\\package.json')}`,
        );
      }
      expect(
        input.identities.some((identity) => key(identity.path) === key('D:\\')),
      ).toBe(false);
    },
  );
  it('fails closed when ancestor guard rejection is not ForbiddenException', async () => {
    const f = setup();
    const request = 'D:\\work\\app';
    f.put(path.join(request, 'package.json'), manifest());
    f.scan.projects[0].path = request;
    f.deps.scanRoots = ['*'];
    f.assertAllowed.mockImplementation((value: string): Promise<string> =>
      key(value) === key('D:\\work')
        ? Promise.reject(new Error('TEST guard IO failure'))
        : Promise.resolve(path.resolve(value)),
    );
    expect((await f.read(request)).reason).toBe('ANCESTOR_CONFIG_ERROR');
    expect(f.events).not.toContain(`open:${key('D:\\work\\package.json')}`);
  });
  it('recognizes package.json root workspaces and permits root commands', async () => {
    const f = setup();
    f.put(
      path.join(root, 'package.json'),
      fixtureText('workspaces/workspace-root.json'),
    );
    const input = await f.read();
    expect(input.workspace).toEqual({ kind: 'root', root: input.path });
    expect(input.reason).toBeNull();
    expect(
      buildRunCommand(input, {
        path: root,
        action: 'install_all',
        inputHash: input.inputHash,
        requestId: '00000000-0000-4000-8000-000000000001',
      }).cwd,
    ).toBe(input.path);
  });
  it('recognizes pnpm YAML workspaces at the root', async () => {
    const f = setup();
    f.put(
      path.join(root, 'pnpm-workspace.yaml'),
      fixtureText('workspaces/packages.yaml'),
    );
    expect((await f.read()).workspace.kind).toBe('root');
  });
  it('accepts standalone pnpm-workspace.yaml build settings without packages key', async () => {
    const f = setup();
    f.put(path.join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
    f.put(
      path.join(root, 'pnpm-workspace.yaml'),
      'onlyBuiltDependencies:\n  - esbuild\nignoredBuiltDependencies:\n  - sharp\n',
    );
    const input = await f.read();
    expect(input.reason).toBeNull();
    expect(input.workspace).toEqual({ kind: 'standalone', root: null });
  });
  it('preserves package.json workspaces when pnpm-workspace.yaml has only build settings', async () => {
    const f = setup();
    f.put(
      path.join(root, 'package.json'),
      manifest({ workspaces: ['apps/*'] }),
    );
    f.put(
      path.join(root, 'pnpm-workspace.yaml'),
      'onlyBuiltDependencies:\n  - esbuild\n',
    );
    const input = await f.read();
    expect(input.reason).toBeNull();
    expect(input.workspace).toEqual({ kind: 'root', root });
  });
  it.each([
    'modules-dir: ../outside\nonlyBuiltDependencies:\n  - esbuild\n',
    'global: true\n',
    'managePackageManagerVersions: true\n',
  ])(
    'still rejects forbidden keys in standalone pnpm-workspace.yaml without packages: %p',
    async (yamlText) => {
      const f = setup();
      f.put(path.join(root, 'pnpm-workspace.yaml'), yamlText);
      expect((await f.read()).reason).toBe('CONFIG_UNSUPPORTED');
    },
  );
  it('recognizes a matching leaf without redirecting cwd or requiring the ancestor to be scanned', async () => {
    const f = setup();
    f.put(
      'D:\\TEST\\package.json',
      manifest({ workspaces: ['project', 'other/*'] }),
    );
    const input = await f.read();
    expect(input.workspace).toEqual({ kind: 'leaf', root: 'D:\\TEST' });
    expect(input.path.toLowerCase()).toBe(root.toLowerCase());
    expect(input.reason).toBeNull();
  });
  it('does not label a nonmatching sibling as a workspace leaf', async () => {
    const f = setup();
    f.put('D:\\TEST\\package.json', manifest({ workspaces: ['other/*'] }));
    expect((await f.read()).workspace.kind).toBe('standalone');
  });
  it('infers pnpm manager and omits NO_LOCKFILE for pnpm workspace leaf without local lockfile or pin', async () => {
    const f = setup();
    f.resolveTool.mockResolvedValue(tool('pnpm', '12.21.0'));
    f.put('D:\\TEST\\pnpm-workspace.yaml', "packages:\n  - 'project'\n");
    f.put(
      'D:\\TEST\\package.json',
      JSON.stringify({ name: 'root-ws', private: true }),
    );
    const input = await f.read();
    expect(input.workspace).toEqual({ kind: 'leaf', root: 'D:\\TEST' });
    expect(input.manager).toBe('pnpm');
    expect(input.tool?.manager).toBe('pnpm');
    expect(input.warnings).not.toContain('NO_LOCKFILE');
    expect(input.reason).toBeNull();
  });
  it('keeps npm manager and omits NO_LOCKFILE for npm workspace leaf without local lockfile', async () => {
    const f = setup();
    f.put('D:\\TEST\\package.json', manifest({ workspaces: ['project'] }));
    const input = await f.read();
    expect(input.workspace).toEqual({ kind: 'leaf', root: 'D:\\TEST' });
    expect(input.manager).toBe('npm');
    expect(input.warnings).not.toContain('NO_LOCKFILE');
    expect(input.reason).toBeNull();
  });
  it('does not infer pnpm manager when ancestor pnpm-workspace.yaml has no packages key alongside npm workspaces', async () => {
    const f = setup();
    f.put('D:\\TEST\\package.json', manifest({ workspaces: ['project'] }));
    f.put(
      'D:\\TEST\\pnpm-workspace.yaml',
      'onlyBuiltDependencies:\n  - esbuild\n',
    );
    const input = await f.read();
    expect(input.workspace).toEqual({ kind: 'leaf', root: 'D:\\TEST' });
    expect(input.manager).toBe('npm');
    expect(input.warnings).not.toContain('NO_LOCKFILE');
  });
  it.each([
    '../outside',
    'a/../b',
    'C:\\outside',
    '/outside',
    '\\\\host\\share',
  ])('rejects escaping/absolute workspace glob %p', async (glob) => {
    const f = setup();
    f.put(path.join(root, 'package.json'), manifest({ workspaces: [glob] }));
    expect((await f.read()).reason).toBe('CONFIG_UNSUPPORTED');
    f.remove(path.join(root, 'package.json'));
    f.put(path.join(root, 'package.json'), manifest());
    f.put(
      path.join(root, 'pnpm-workspace.yaml'),
      `packages:\n  - ${JSON.stringify(glob)}\n`,
    );
    expect((await f.read()).reason).toBe('CONFIG_UNSUPPORTED');
  });
  it('rejects malformed workspace/config marker data', async () => {
    const f = setup();
    f.put(path.join(root, 'pnpm-workspace.yaml'), 'packages: [unterminated');
    expect((await f.read()).reason).toBe('CONFIG_UNSUPPORTED');
    f.remove(path.join(root, 'pnpm-workspace.yaml'));
    f.put(path.join(root, 'package.json'), manifest({ workspaces: 42 }));
    expect((await f.read()).reason).toBe('CONFIG_UNSUPPORTED');
  });
  it('does not read above a scan root, recurse directories, or leave the allowlist', async () => {
    const f = setup();
    f.put('D:\\package.json', manifest({ workspaces: ['TEST/*'] }));
    const input = await f.read();
    expect(input.workspace.kind).toBe('standalone');
    const inspected = f.events.filter((event) =>
      /^(?:open|lstat|realpath|guard):/.test(event),
    );
    expect(
      inspected.some((event) => event === `open:${key('D:\\package.json')}`),
    ).toBe(false);
    expect(
      inspected.every((event) =>
        event.slice(event.indexOf(':') + 1).startsWith(key('D:\\TEST')),
      ),
    ).toBe(true);
  });
  it('fails closed on unreadable/inconclusive ancestor metadata instead of skipping it', async () => {
    const f = setup();
    const original = f.lstat.getMockImplementation()!;
    f.lstat.mockImplementation((value) =>
      key(value) === key('D:\\TEST\\package.json')
        ? Promise.reject(
            Object.assign(new Error('TEST denied'), { code: 'EACCES' }),
          )
        : original(value),
    );
    expect((await f.read()).reason).toBe('ANCESTOR_CONFIG_ERROR');
  });
  it('requires a safe ancestor boundary and refuses an ancestor link', async () => {
    const f = setup();
    f.stats.set(
      key('D:\\TEST'),
      fileStat(0, {
        isDirectory: () => true,
        isFile: () => false,
        isSymbolicLink: () => true,
      }),
    );
    expect((await f.read()).reason).toBe('ANCESTOR_CONFIG_ERROR');
  });
  it('bounds each ancestor marker at 1MiB and rejects before consuming oversize bytes', async () => {
    const f = setup();
    const marker = 'D:\\TEST\\package.json';
    f.put(marker, '{}');
    f.stats.set(key(marker), fileStat(1024 * 1024 + 1));
    expect((await f.read()).reason).toBe('ANCESTOR_CONFIG_ERROR');
    expect(f.events).not.toContain(`read:${key(marker)}`);
  });
  it('bounds a root manifest at 1MiB, including streaming growth beyond the prechecked size', async () => {
    const f = setup();
    const marker = path.join(root, 'package.json');
    f.put(marker, ' '.repeat(1024 * 1024 + 1));
    await expect(f.read()).rejects.toThrow();
    expect(f.events).not.toContain(`read:${key(marker)}`);
    f.stats.set(key(marker), fileStat(2));
    await expect(f.read()).rejects.toMatchObject({
      details: { reason: 'CONFIG_UNSUPPORTED' },
    });
    expect(f.close).toHaveBeenCalled();
  });
  it('caps all bounded ancestor marker reads at 8MiB total', async () => {
    const f = setup();
    const deep = `D:\\TEST\\${Array.from({ length: 10 }, (_, i) => `p${i}`).join('\\')}`;
    f.put(path.join(deep, 'package.json'), manifest());
    f.scan.projects[0].path = deep;
    for (
      let at = path.dirname(deep);
      key(at) !== key('D:\\TEST');
      at = path.dirname(at)
    ) {
      f.put(path.join(at, 'package.json'), `{${' '.repeat(1024 * 1024 - 2)}}`);
    }
    expect((await f.read(deep)).reason).toBe('ANCESTOR_CONFIG_ERROR');
    const bytesRead =
      f.events.filter((event) => event.startsWith('read:')).length * 65536;
    expect(bytesRead).toBeLessThanOrEqual(8 * 1024 * 1024 + 65536);
  });
  it('caps ancestors at 256 without scanning or glob-expanding directories', async () => {
    const f = setup();
    const deep = `D:\\TEST\\${Array.from({ length: 257 }, () => 'p').join('\\')}`;
    f.put(path.join(deep, 'package.json'), manifest());
    f.scan.projects[0].path = deep;
    expect((await f.read(deep)).reason).toBe('ANCESTOR_CONFIG_ERROR');
  });
  it('reports ANCESTOR_CONFIG_ERROR for invalid ancestor config/json and missing scan boundary without masking root CONFIG_UNSUPPORTED or detected manager', async () => {
    const fBadJson = setup();
    fBadJson.put(path.join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
    fBadJson.put('D:\\TEST\\package.json', '{invalid');
    expect(await fBadJson.read()).toMatchObject({
      reason: 'ANCESTOR_CONFIG_ERROR',
      manager: 'pnpm',
    });

    const fBadNpmrc = setup();
    fBadNpmrc.put(
      path.join(root, 'pnpm-lock.yaml'),
      "lockfileVersion: '9.0'\n",
    );
    fBadNpmrc.put('D:\\TEST\\.npmrc', 'prefix=C:\\outside');
    expect(await fBadNpmrc.read()).toMatchObject({
      reason: 'ANCESTOR_CONFIG_ERROR',
      manager: 'pnpm',
    });

    const fNoBoundary = setup();
    fNoBoundary.put(
      path.join(root, 'pnpm-lock.yaml'),
      "lockfileVersion: '9.0'\n",
    );
    fNoBoundary.deps.scanRoots = ['E:\\OTHER'];
    expect(await fNoBoundary.read()).toMatchObject({
      reason: 'ANCESTOR_CONFIG_ERROR',
      manager: 'pnpm',
    });

    const fRootAndAncestor = setup();
    fRootAndAncestor.put(path.join(root, '.npmrc'), 'prefix=C:\\outside');
    fRootAndAncestor.put('D:\\TEST\\package.json', '{invalid');
    expect((await fRootAndAncestor.read()).reason).toBe('CONFIG_UNSUPPORTED');
  });
  it('accepts exactly 1MiB root manifest data', async () => {
    const f = setup();
    const text = manifest();
    f.put(
      path.join(root, 'package.json'),
      text + ' '.repeat(1024 * 1024 - Buffer.byteLength(text)),
    );
    expect((await f.read()).manifest.name).toBe('TEST-project');
  });
  it('hashes ancestor workspace bytes, including presence changes', async () => {
    const f = setup();
    const initial = await f.read();
    f.put('D:\\TEST\\package.json', manifest({ workspaces: ['project'] }));
    expect((await f.read()).inputHash).not.toBe(initial.inputHash);
    await expect(f.revalidate(initial)).rejects.toMatchObject({
      details: { reason: 'INPUT_CHANGED' },
    });
  });
  it.each(['guard:', 'lstat:', 'realpath:', 'open:', 'fstat:', 'read:'])(
    'checks cancellation after awaited %s IO and closes opened handles',
    async (prefix) => {
      const f = setup();
      f.onEvent((event) => {
        if (event.startsWith(prefix)) f.controller.abort();
      });
      await expect(f.read()).rejects.toMatchObject({ name: 'AbortError' });
      if (['open:', 'fstat:', 'read:'].includes(prefix))
        expect(f.close).toHaveBeenCalled();
    },
  );
  it('checks cancellation after tool resolution and before any further IO', async () => {
    const f = setup();
    f.resolveTool.mockImplementation((manager) => {
      f.controller.abort();
      return Promise.resolve(tool(manager));
    });
    await expect(f.read()).rejects.toMatchObject({ name: 'AbortError' });
  });
});

// TEST snapshots; không phải yêu cầu nghiệp vụ. No SDK/fixture is mutated.
const npm10Source = `const isGlobalInstall = this.npm.global
const where = isGlobalInstall ? globalTop : this.npm.prefix
if (where === globalTop && !args.length) {}
if (where === globalTop && !args.every(Boolean)) {}
if (!args.length && !isGlobalInstall && !ignoreScripts) {}`;
const npm10Loader = `static cmd (c) {
    const command = deref(c)
    if (!command) {
      throw Object.assign(new Error(\`Unknown command \${c}\`), {
        code: 'EUNKNOWNCOMMAND',
        command: c,
      })
    }
    return require(\`./commands/\${command}.js\`)
  }`;
const npm10Setup = () => {
  const f = fsFixture();
  const installed = f.installTool('npm', '10.9.9');
  const assets = {
    preload: resolve(__dirname, 'npm10-install-preload.js'),
    source: path.join(installed.packageDir, 'lib/commands/install.js'),
    loader: path.join(installed.packageDir, 'lib/npm.js'),
  };
  f.put(assets.preload, '// TEST standalone preload');
  f.put(assets.source, npm10Source);
  f.put(assets.loader, npm10Loader);
  f.resolveTool.mockImplementation((manager) =>
    resolveRunnerTool(manager, f.snapshot, f.fs),
  );
  const read = () => readRunnerInput(root, f.scan, f.deps);
  return { ...f, assets, read };
};
const npm10Request = (
  inputHash: string,
  action: IRunRequest['action'] = 'install_all',
): IRunRequest => ({
  path: root,
  inputHash,
  action,
  requestId: '00000000-0000-4000-8000-000000000020',
  ...(action === 'script'
    ? { script: 'dev' }
    : action.endsWith('_one')
      ? { package: 'alpha' }
      : {}),
});

describe('npm10 resolver integration and action-scoped compatibility', () => {
  it('snapshots the descriptor and additional canonical identities before building a command', async () => {
    const f = npm10Setup();
    const input = await f.read();
    expect(input.reason).toBeNull();
    expect(input.tool?.npm10InstallCompat).toMatchObject({
      revision: 1,
      supported: true,
      ...f.assets,
    });
    expect(
      buildRunCommand(input, npm10Request(input.inputHash)).args.slice(0, 3),
    ).toEqual(['--require', f.assets.preload, input.tool?.entry]);
    await expect(
      revalidateRunnerInput(input, input.inputHash, f.deps),
    ).resolves.toMatchObject({ inputHash: input.inputHash });
    expect(
      jest.requireMock<{ execa: unknown }>('execa').execa,
    ).not.toHaveBeenCalled();
  });
  describe.each(['preload', 'source', 'loader'] as const)('%s', (asset) => {
    it.each([
      'missing',
      'read-error',
      'oversize',
      'utf8',
      'shape',
      'redirect',
      'link',
      'handle-change',
    ] as const)(
      '%s refuses only install_all and leaves the other five npm10 actions usable',
      async (fault) => {
        const f = npm10Setup();
        const file = f.assets[asset];
        const before = f.stats.get(key(file))!;
        if (fault === 'missing') f.remove(file);
        else if (fault === 'read-error') {
          const open = f.open.getMockImplementation()!;
          f.open.mockImplementation((value) =>
            key(value) === key(file)
              ? Promise.reject(
                  Object.assign(new Error('TEST denied'), { code: 'EACCES' }),
                )
              : open(value),
          );
        } else if (fault === 'oversize')
          f.stats.set(key(file), { ...before, size: 1024 * 1024 + 1 });
        else if (fault === 'utf8') {
          f.files.set(key(file), Buffer.from([0xff]));
          f.stats.set(key(file), { ...before, size: 1 });
        } else if (fault === 'shape') {
          if (asset === 'preload')
            f.stats.set(key(file), { ...before, isFile: () => false });
          else f.put(file, 'TEST unknown SDK shape');
        } else if (fault === 'redirect')
          f.realpaths.set(key(file), 'E:\\TEST\\redirect.js');
        else if (fault === 'link')
          f.stats.set(key(file), { ...before, isSymbolicLink: () => true });
        else f.openedStats.set(key(file), { ...before, ino: before.ino + 1 });
        const input = await f.read();
        expect(input.reason).toBeNull();
        expect(input.tool?.npm10InstallCompat).toMatchObject({
          revision: 1,
          supported: false,
        });
        let failure: unknown;
        try {
          buildRunCommand(input, npm10Request(input.inputHash));
        } catch (error) {
          failure = error;
        }
        expect(failure).toMatchObject({
          details: { reason: 'TOOL_LAYOUT_UNSUPPORTED' },
        });
        for (const action of [
          'install_one',
          'update_all',
          'update_one',
          'uninstall_one',
          'script',
        ] as const) {
          const command = buildRunCommand(
            input,
            npm10Request(input.inputHash, action),
          );
          expect(command.args[0]).toBe(input.tool?.entry);
          expect(command.args).not.toContain('--require');
        }
        await expect(
          revalidateRunnerInput(input, input.inputHash, f.deps),
        ).resolves.toMatchObject({ reason: null });
      },
    );
    it('hashes byte drift even when all file stat fields are unchanged', async () => {
      const f = npm10Setup();
      const previous = await f.read();
      const file = f.assets[asset];
      const bytes = f.files.get(key(file))!;
      const changed = Buffer.from(bytes);
      changed[changed.length - 1] ^= 1;
      f.files.set(key(file), changed);
      expect((await f.read()).inputHash).not.toBe(previous.inputHash);
      await expect(
        revalidateRunnerInput(previous, previous.inputHash, f.deps),
      ).rejects.toMatchObject({ details: { reason: 'INPUT_CHANGED' } });
    });
    it('hashes unavailable status/recovery and extra file identity drift', async () => {
      const f = npm10Setup();
      const file = f.assets[asset];
      const original = await f.read();
      const before = f.stats.get(key(file))!;
      f.stats.set(key(file), { ...before, ino: before.ino + 1 });
      expect((await f.read()).inputHash).not.toBe(original.inputHash);
      f.remove(file);
      const missing = await f.read();
      expect(missing.inputHash).not.toBe(original.inputHash);
      f.put(file, 'TEST unknown bytes');
      expect((await f.read()).inputHash).not.toBe(missing.inputHash);
    });
  });
  it.each(['abort-signal', 'io-AbortError'] as const)(
    'propagates %s during compatibility discovery',
    async (fault) => {
      const f = npm10Setup();
      const open = f.open.getMockImplementation()!;
      f.open.mockImplementation((file) => {
        if (key(file) === key(f.assets.preload)) {
          if (fault === 'abort-signal') f.controller.abort();
          return Promise.reject(
            new DOMException('TEST cancelled', 'AbortError'),
          );
        }
        return open(file);
      });
      await expect(f.read()).rejects.toMatchObject({ name: 'AbortError' });
    },
  );
  it('propagates an IO AbortError during final compatibility revalidation', async () => {
    const f = npm10Setup();
    const previous = await f.read();
    const open = f.open.getMockImplementation()!;
    f.open.mockImplementation((file) =>
      key(file) === key(f.assets.preload)
        ? Promise.reject(new DOMException('TEST cancelled', 'AbortError'))
        : open(file),
    );
    await expect(
      revalidateRunnerInput(previous, previous.inputHash, f.deps),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('npm10 real input → gate → audit → revalidation → launch pipeline (mocked IO)', () => {
  const setup = () => {
    const f = npm10Setup();
    const outcome: IRunProcessExit = {
      exitCode: 1,
      signal: null,
      failureCode: null,
      termination: 'verified',
      outputTruncated: false,
    };
    const runtime = {
      input: f.deps,
      env: { PKGSTEWARD_RUNNER_NPM10_INSTALL_COMPAT: 'TEST inherited' },
      processes: {
        capture: jest.fn(() => Promise.resolve({ status: 'unknown' as const })),
        descendants: jest.fn(() =>
          Promise.resolve({ status: 'unknown' as const }),
        ),
        stopTree: jest.fn(() => Promise.resolve('attempted' as const)),
        verifyGone: jest.fn(() => Promise.resolve('verified' as const)),
      },
      timeoutMs: undefined,
      gate: new MutationGateService(),
      readers: {
        hasRunningScan: () => false,
        hasRunningMeasurement: () => false,
        hasRunningPreview: () => false,
        hasRunningAnalysis: () => false,
      },
      audit: {
        writeIntent: jest.fn(() => Promise.resolve()),
        writeResult: jest.fn(() => Promise.resolve()),
      },
      invalidation: {
        refreshProject: jest.fn(() => Promise.resolve()),
        clearDiskUsage: jest.fn(),
        staleAnalysis: jest.fn(),
      },
      launch: jest.fn<
        ReturnType<INpmRunnerRuntime['launch']>,
        Parameters<INpmRunnerRuntime['launch']>
      >((_command, _env, callbacks) => {
        callbacks.onOutput(
          'stderr',
          Buffer.from('TEST compatibility child refusal'),
        );
        return {
          pid: 123,
          settled: Promise.resolve(outcome),
          stop: jest.fn(() => Promise.resolve('verified' as const)),
        };
      }),
      now: () => new Date('2026-11-14T00:00:00Z'),
      uuid: () => '00000000-0000-4000-8000-000000000010',
      setTimer: (callback: () => void, ms: number) => setTimeout(callback, ms),
      clearTimer: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
    } satisfies INpmRunnerRuntime;
    const service = new NpmRunnerService(runtime);
    const finish = async () => {
      for (
        let turn = 0;
        turn < 20 && (service.latest() as IRunJob)?.phase !== 'done';
        turn++
      )
        await new Promise<void>((done) => setImmediate(done));
      expect((service.latest() as IRunJob)?.phase).toBe('done');
    };
    return { ...f, runtime, service, finish };
  };
  it('refuses preflight unsupported install_all with zero launches and a truthful result audit', async () => {
    const f = setup();
    f.remove(f.assets.preload);
    const context = await f.service.context(root);
    expect(context.available).toBe(true);
    await f.service.start(npm10Request(context.inputHash));
    await f.finish();
    expect(f.runtime.launch).not.toHaveBeenCalled();
    expect(f.runtime.audit.writeIntent).not.toHaveBeenCalled();
    expect(f.runtime.audit.writeResult).toHaveBeenCalledTimes(1);
    expect(f.service.latest()).toMatchObject({
      failureCode: 'TOOL_LAYOUT_UNSUPPORTED',
      spawned: false,
      mayHaveChanged: false,
      gateHeld: false,
    });
  });
  it.each(['source', 'loader', 'preload'] as const)(
    'refuses %s drift after intent audit before launch',
    async (asset) => {
      const f = setup();
      const context = await f.service.context(root);
      f.runtime.audit.writeIntent.mockImplementation(() => {
        expect(f.runtime.gate.isBusy()).toBe(true);
        f.put(f.assets[asset], 'TEST drift after audit');
        return Promise.resolve();
      });
      await f.service.start(npm10Request(context.inputHash));
      await f.finish();
      expect(f.runtime.audit.writeIntent).toHaveBeenCalledTimes(1);
      expect(f.runtime.launch).not.toHaveBeenCalled();
      expect(f.service.latest()).toMatchObject({
        failureCode: 'INPUT_CHANGED',
        spawned: false,
        gateHeld: false,
      });
    },
  );
  it('passes exact command/env once and audits a nonzero child refusal without retry', async () => {
    const f = setup();
    const context = await f.service.context(root);
    await f.service.start(npm10Request(context.inputHash));
    await f.finish();
    expect(f.runtime.launch).toHaveBeenCalledTimes(1);
    const [command, env] = f.runtime.launch.mock.calls[0];
    expect(command.args.slice(0, 3)).toEqual([
      '--require',
      f.assets.preload,
      path.join(npmDir, 'bin/npm-cli.js'),
    ]);
    expect(
      JSON.parse(env.PKGSTEWARD_RUNNER_NPM10_INSTALL_COMPAT!),
    ).toMatchObject({ schema: 1, version: '10.9.9', entry: command.args[2] });
    expect(f.service.latest()).toMatchObject({
      status: 'failed',
      failureCode: 'COMMAND_FAILED',
      exitCode: 1,
      spawned: true,
      mayHaveChanged: true,
      terminationVerified: true,
      gateHeld: false,
    });
    expect(f.runtime.audit.writeResult).toHaveBeenCalledTimes(1);
    expect(f.runtime.invalidation.refreshProject).toHaveBeenCalledTimes(1);
  });
});
