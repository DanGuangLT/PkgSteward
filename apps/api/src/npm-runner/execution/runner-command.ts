import { win32 } from 'node:path';
import type {
  IRunRequest,
  IRunnerCommand,
  IRunnerInput,
  IRunnerPackageSpec,
  RunDependencyGroup,
} from '@/npm-runner/interfaces/npm-runner.types';
import { AppException } from '@/common/exceptions/app.exception';
import {
  isFullyQualifiedPath,
  isSameOrInside,
  toComparable,
} from '@/common/utils/path.util';
import * as semver from 'semver';
import {
  RUN_ACTIONS,
  RUN_DEPENDENCY_GROUPS,
} from '@/npm-runner/interfaces/npm-runner.types';
import { isSupportedRunnerVersion } from '@/npm-runner/toolchain/runner-version-policy';

export const isRunnerScriptName = (name: string): boolean =>
  name.trim() === name &&
  !name.includes('..') &&
  !name.endsWith('/') &&
  !name.endsWith('.') &&
  /^[A-Za-z0-9][A-Za-z0-9:._/-]{0,127}$/.test(name);

function saveFlagForGroup(
  group: RunDependencyGroup,
): '--save-prod' | '--save-dev' | '--save-optional' {
  switch (group) {
    case 'devDependencies':
      return '--save-dev';
    case 'optionalDependencies':
      return '--save-optional';
    case 'dependencies':
      return '--save-prod';
  }
}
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

/**
 * pnpm arguments placed before the subcommand, fixed per major: each major names the
 * setting that stops pnpm from switching to a pinned version differently, and rejects the
 * other's flag. An unlisted major gets no arguments (null), so no command is built for it.
 */
export function pnpmPrefixArgs(major: number, cwd: string): string[] | null {
  // pnpm 11.22 (RT1) & pnpm 12.21 (P12-0): the version switch is pm-on-fail, default "download" when a pin exists.
  if (major === 11 || major === 12) return ['--dir', cwd, '--pm-on-fail=warn'];
  // pnpm 10.34.9: "--pm-on-fail" is an unknown option; without this key it downloads the pin.
  if (major === 10)
    return ['--dir', cwd, '--config.manage-package-manager-versions=false'];
  return null;
}

export function buildRunCommand(
  context: IRunnerInput,
  input: IRunRequest,
): IRunnerCommand {
  const fail = (reason: string): never => {
    throw new AppException(
      400,
      'Unsupported runner command',
      'VALIDATION_ERROR',
      { reason },
    );
  };
  const { manager, tool, path: cwd } = context;
  if (manager !== 'npm' && manager !== 'pnpm')
    return fail('UNSUPPORTED_MANAGER');
  if (context.reason) return fail(context.reason);
  if (!tool) return fail('TOOL_NOT_FOUND');
  if (tool.manager !== manager) return fail('UNSUPPORTED_MANAGER');
  if (!isSupportedRunnerVersion(manager, tool.version))
    return fail('TOOL_VERSION_MISMATCH');
  if (manager === 'pnpm' && semver.major(tool.version) === 12) {
    if (
      tool.entry !== null ||
      !isFullyQualifiedPath(tool.file, 'win32') ||
      !isFullyQualifiedPath(tool.packageDir, 'win32') ||
      !/\.exe$/i.test(tool.file) ||
      win32.basename(tool.file).toLowerCase() === 'node.exe' ||
      toComparable(tool.file, 'win32') ===
        toComparable(tool.packageDir, 'win32') ||
      !isSameOrInside(
        toComparable(tool.file, 'win32'),
        toComparable(tool.packageDir, 'win32'),
        'win32',
      )
    )
      return fail('TOOL_LAYOUT_UNSUPPORTED');
  }
  if (!RUN_ACTIONS.includes(input.action)) return fail('INVALID_PACKAGE_SPEC');
  if (context.workspace.kind === 'leaf' && input.action !== 'script')
    return fail('WORKSPACE_LEAF');
  const packageAction = [
    'install_one',
    'update_one',
    'upgrade_one',
    'uninstall_one',
  ].includes(input.action);
  const packagesAction = input.action === 'update_many';
  const groupAllowed = input.action === 'install_one';
  if (
    (!packageAction && Object.hasOwn(input, 'package')) ||
    (!packagesAction && Object.hasOwn(input, 'packages')) ||
    (!groupAllowed &&
      Object.hasOwn(input, 'dependencyGroup') &&
      input.dependencyGroup !== undefined) ||
    (input.action !== 'script' && Object.hasOwn(input, 'script'))
  )
    return fail('INVALID_PACKAGE_SPEC');
  if (
    groupAllowed &&
    input.dependencyGroup !== undefined &&
    !RUN_DEPENDENCY_GROUPS.includes(input.dependencyGroup)
  )
    return fail('INVALID_PACKAGE_SPEC');

  let spec: string | undefined;
  let upgradeGroup: RunDependencyGroup = 'dependencies';
  if (packageAction) {
    const parsed = parseRunnerPackageSpec(
      input.package ?? '',
      input.action === 'install_one',
    );
    spec = parsed.spec;
    const declared = context.manifest.dependencies.find(
      (item) => item.name === parsed.name && item.declarations.length > 0,
    );
    if (input.action !== 'install_one' && !declared)
      return fail('INVALID_PACKAGE_SPEC');
    if (input.action === 'upgrade_one' && declared) {
      const resolvedGroup = RUN_DEPENDENCY_GROUPS.find((group) =>
        declared.declarations.some((item) => item.group === group),
      );
      if (!resolvedGroup) return fail('INVALID_PACKAGE_SPEC');
      upgradeGroup = resolvedGroup;
    }
  }
  const packageList: string[] = [];
  if (packagesAction) {
    if (
      !Array.isArray(input.packages) ||
      input.packages.length < 1 ||
      input.packages.length > 50
    )
      return fail('INVALID_PACKAGE_SPEC');
    const seen = new Set<string>();
    for (const entry of input.packages) {
      const parsed = parseRunnerPackageSpec(entry, false);
      if (
        seen.has(parsed.name) ||
        !context.manifest.dependencies.some(
          (item) => item.name === parsed.name && item.declarations.length > 0,
        )
      )
        return fail('INVALID_PACKAGE_SPEC');
      seen.add(parsed.name);
      packageList.push(parsed.spec);
    }
  }
  if (input.action === 'ci' && context.lockFiles.length === 0)
    return fail('NO_LOCKFILE');
  const script = input.script ?? '';
  if (input.action === 'script') {
    if (!isRunnerScriptName(script)) return fail('SCRIPT_NAME_UNSUPPORTED');
    if (
      !Object.hasOwn(context.scripts, script) ||
      typeof context.scripts[script] !== 'string' ||
      !context.scripts[script].trim()
    )
      return fail('SCRIPT_NOT_FOUND');
  }
  const npm = manager === 'npm';
  const args = npm
    ? [
        '--prefix',
        cwd,
        '--global=false',
        ...(input.action === 'audit_fix' ? [] : ['--no-audit']),
        '--no-fund',
        '--no-progress',
        '--update-notifier=false',
      ]
    : // pnpm 10, 11 and 12: only add/update accept --global (set below).
      // update-notifier / verify-deps-before-run go through the child env.
      (pnpmPrefixArgs(semver.major(tool.version), cwd) ??
      fail('TOOL_VERSION_MISMATCH'));
  switch (input.action) {
    case 'install_all':
      args.push(
        ...(npm
          ? ['install']
          : ['install', '--no-frozen-lockfile', '--reporter=append-only']),
      );
      break;
    case 'install_one': {
      const saveFlag = saveFlagForGroup(
        input.dependencyGroup ?? 'dependencies',
      );
      args.push(
        ...(npm
          ? ['install', saveFlag, '--', spec!]
          : [
              'add',
              '--global=false',
              saveFlag,
              '--reporter=append-only',
              '--',
              spec!,
            ]),
      );
      break;
    }
    case 'update_all':
      args.push(
        ...(npm
          ? ['update']
          : ['update', '--global=false', '--reporter=append-only']),
      );
      break;
    case 'update_one':
      args.push(
        ...(npm
          ? ['update', '--', spec!]
          : [
              'update',
              '--global=false',
              '--reporter=append-only',
              '--',
              spec!,
            ]),
      );
      break;
    case 'upgrade_one': {
      const saveFlag = saveFlagForGroup(upgradeGroup);
      args.push(
        ...(npm
          ? ['install', saveFlag, '--', `${spec!}@latest`]
          : [
              'update',
              '--latest',
              '--global=false',
              '--reporter=append-only',
              '--',
              spec!,
            ]),
      );
      break;
    }
    case 'update_many':
      args.push(
        ...(npm
          ? ['update', '--', ...packageList]
          : [
              'update',
              '--global=false',
              '--reporter=append-only',
              '--',
              ...packageList,
            ]),
      );
      break;
    case 'uninstall_one':
      args.push(
        ...(npm
          ? ['uninstall', '--', spec!]
          : ['remove', '--reporter=append-only', '--', spec!]),
      );
      break;
    case 'ci':
      args.push(
        ...(npm
          ? ['ci']
          : ['install', '--frozen-lockfile', '--reporter=append-only']),
      );
      break;
    case 'audit_fix':
      args.push(...(npm ? ['audit', 'fix'] : ['audit', '--fix']));
      break;
    case 'script':
      args.push(...(npm ? ['run-script', '--', script] : ['run', script]));
      break;
  }
  if (tool.entry) args.unshift(tool.entry);
  if (
    npm &&
    semver.major(tool.version) === 10 &&
    input.action === 'install_all'
  ) {
    const compat = tool.npm10InstallCompat;
    if (!compat?.supported || compat.revision !== 1 || !tool.entry)
      return fail('TOOL_LAYOUT_UNSUPPORTED');
    args.unshift('--require', compat.preload);
  }
  return { file: tool.file, args, cwd, manager, version: tool.version };
}
