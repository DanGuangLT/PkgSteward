import { createHash } from 'node:crypto';
import { win32 } from 'node:path';
import { AppException } from '@/common/exceptions/app.exception';
import { toWin32PathKey } from '@/common/utils/path.util';
import type { IExternalEndpoints } from '@/config/external-endpoints';
import { readRunnerFile } from '@/core/toolchain/runner-tool';
import {
  assertGlobalConfigUnchanged,
  assessGlobalRegistryPolicy,
  GLOBAL_CONFIG_FILE_LIMIT,
  GLOBAL_CONFIG_TOTAL_LIMIT,
} from '@/global-packages/config/global-config';
import { assessPnpmGlobalRegistryPolicy } from '@/global-packages/config/pnpm-global-config';
import {
  readGlobalInventory,
  type IGlobalInventoryResult,
} from '@/global-packages/discovery/global-inventory';
import {
  assertGlobalDirectory,
  assertGlobalLocationsDistinct,
  discoverGlobalLocation,
} from '@/global-packages/discovery/global-location';
import { readNpmSelfFacts } from '@/global-packages/discovery/npm-overlay-facts';
import type { GlobalJob } from '@/global-packages/execution/global-job';
import type {
  GlobalProbeSpawn,
  IGlobalPackageFacts,
  IGlobalPreviewFacts,
  IGlobalRegistryInput,
  IGlobalResolvedLocation,
  IGlobalServiceRuntime,
  INpmPathFacts,
  INpmSelfFacts,
} from '@/global-packages/interfaces/global-packages.runtime';
import {
  GLOBAL_DISABLED_MANAGERS,
  GLOBAL_MANAGERS,
  GLOBAL_REASON_CODES,
  type GlobalManager,
  type GlobalReasonCode,
  type IGlobalNpmVersion,
  type IGlobalPreviewRequest,
  type IGlobalSnapshot,
} from '@/global-packages/interfaces/global-packages.types';
import {
  assertGlobalPackageMutable,
  isGlobalProtectedPackageName,
  isGlobalWriteAction,
} from '@/global-packages/policy/global-policy';
import { snapshotGlobalPreviewFacts } from '@/global-packages/policy/global-preview';
import {
  assertNpmOverlayMutable,
  assertNpmTarget,
  npmTerminalVersion,
  summarizeNpmVersion,
} from '@/global-packages/policy/npm-overlay.policy';
import { assertPnpm10GlobalMutable } from '@/global-packages/policy/pnpm10-global-policy';
import { assertYarnGlobalMutable } from '@/global-packages/policy/yarn-global-postcondition';
import type { GlobalRegistry } from '@/global-packages/registry/global-registry';

export type RegistryBaseInput = Omit<
  IGlobalRegistryInput,
  'packageName' | 'action'
>;

export const globalFail = (
  reason: GlobalReasonCode,
  status = 409,
): AppException =>
  new AppException(
    status,
    'Global packages operation refused',
    status === 503
      ? 'SERVICE_UNAVAILABLE'
      : status === 403
        ? 'FORBIDDEN'
        : 'CONFLICT',
    { reason },
  );

export const isNpmSelfRequest = (request: IGlobalPreviewRequest): boolean =>
  request.manager === 'npm' && request.package === 'npm';

// Preview storage strips stat methods. Runner identities contain regular files,
// the package directory, and npm 10 compat ancestor directories; validated paths retain that distinction.
export const retainedStat = (
  stat: INpmPathFacts['identity']['stat'],
  directory = false,
) => ({
  ...stat,
  isFile: () => !directory,
  isDirectory: () => directory,
  isSymbolicLink: () => false,
});

export const globalReasonOf = (error: unknown): GlobalReasonCode => {
  const details = error instanceof AppException ? error.details : undefined;
  const reason: unknown =
    details && typeof details === 'object' && 'reason' in details
      ? details.reason
      : undefined;
  return (
    GLOBAL_REASON_CODES.find((code) => code === reason) ??
    'INTERNAL_SERVER_ERROR'
  );
};

// Failed static pnpm/yarn discovery/inventory must not disable other managers.
// Stop/termination signals remain control flow; callers check activity.signal first.
export const isolatableStaticError = (error: unknown): boolean =>
  !['CANCELLED', 'TIMED_OUT', 'SHUTDOWN', 'TERMINATION_UNCONFIRMED'].includes(
    globalReasonOf(error),
  ) &&
  !(
    error instanceof Error &&
    ['AbortError', 'TimeoutError'].includes(error.name)
  );

/**
 * Discovers global package manager locations, reads npm-self & package inventories,
 * validates config/registry policies, and builds preview/snapshot state.
 */
export class GlobalStateReader {
  constructor(
    private readonly runtime: IGlobalServiceRuntime,
    private readonly registry: GlobalRegistry,
    private readonly liveEndpoints: () => IExternalEndpoints,
  ) {}

  probeFor(activity: GlobalJob): GlobalProbeSpawn {
    return async (file, args, options) => {
      options.signal.throwIfAborted();
      try {
        const result = await this.runtime.probe(file, args, options);
        // Record uncertainty before an adapter can replace it with an abort error.
        if (!result.terminationVerified) activity.noteProbeUncertain();
        return result;
      } catch (error) {
        activity.noteProbeUncertain();
        throw error;
      }
    };
  }

  async discover(
    manager: GlobalManager,
    activity: GlobalJob,
  ): Promise<IGlobalResolvedLocation> {
    if (GLOBAL_DISABLED_MANAGERS.includes(manager)) {
      throw globalFail('MANAGER_DISABLED');
    }
    const location = await discoverGlobalLocation(manager, {
      fs: this.runtime.fs,
      environment: this.runtime.environment,
      execPath: this.runtime.execPath,
      paths: this.runtime.paths,
      scannedProjectPaths: this.runtime.scannedProjectPaths(),
      signal: activity.signal,
      spawn: this.probeFor(activity),
      endpoints: this.liveEndpoints(),
      makeDirectory: (path) => this.runtime.makeDirectory(path),
    });
    activity.checkpoint();
    return location;
  }

  async readManagerRegistryInputBase(
    location: IGlobalResolvedLocation,
    signal: AbortSignal,
  ): Promise<RegistryBaseInput> {
    if (location.manager === 'pnpm' || location.manager === 'yarn') {
      return await this.staticRegistryInputBase(location, signal);
    }
    const configs: string[] = [];
    const identities: IGlobalResolvedLocation['configIdentities'] = [];
    const budget = { remaining: GLOBAL_CONFIG_TOTAL_LIMIT };
    const paths = new Map<string, string>(
      [location.userConfig, location.globalConfig].map((path) => [
        toWin32PathKey(path),
        path,
      ]),
    );
    for (const path of paths.values()) {
      const data = await readRunnerFile(
        path,
        GLOBAL_CONFIG_FILE_LIMIT,
        this.runtime.fs,
        signal,
        'win32',
        {
          optional: true,
          budget,
          checkParent: () =>
            assertGlobalDirectory(win32.dirname(path), this.runtime.fs, signal),
        },
      );
      signal.throwIfAborted();
      if (data) {
        configs.push(data.text);
        identities.push({
          file: data.identity,
          sha256: createHash('sha256').update(data.bytes).digest('hex'),
        });
      }
    }
    assertGlobalConfigUnchanged(location.configIdentities, identities);
    return {
      configs,
      environment: this.runtime.environment,
      provenanceKnown: true,
      endpoints: this.liveEndpoints(),
    };
  }

  async registryInput(
    location: IGlobalResolvedLocation,
    request: IGlobalPreviewRequest,
    signal: AbortSignal,
  ): Promise<IGlobalRegistryInput> {
    const base = await this.readManagerRegistryInputBase(location, signal);
    return {
      ...base,
      packageName: request.package,
      action: request.action,
    };
  }

  registryDecision(
    location: IGlobalResolvedLocation,
    input: IGlobalRegistryInput,
  ) {
    return location.manager === 'pnpm' || location.manager === 'yarn'
      ? assessPnpmGlobalRegistryPolicy(input)
      : assessGlobalRegistryPolicy(input);
  }

  readNpm(
    location: IGlobalResolvedLocation,
    signal: AbortSignal,
  ): Promise<INpmSelfFacts> {
    return readNpmSelfFacts(
      {
        location,
        nodeVersion: this.runtime.nodeVersion ?? process.versions.node,
        signal,
      },
      { fs: this.runtime.fs },
    );
  }

  npmInfrastructureUnchanged(
    before: INpmSelfFacts,
    after: INpmSelfFacts,
  ): boolean {
    const config = (
      a: INpmSelfFacts['prefixScript'],
      b: INpmSelfFacts['prefixScript'],
    ): boolean =>
      a === null || b === null
        ? a === b
        : a.file.path === b.file.path &&
          a.sha256 === b.sha256 &&
          sameIdentityCheck(retainedStat(a.file.stat), b.file.stat);
    return (
      before.bundledVersion === after.bundledVersion &&
      before.nodeDir === after.nodeDir &&
      before.packageDir === after.packageDir &&
      config(before.prefixScript, after.prefixScript) &&
      before.nodeDirShims.length === after.nodeDirShims.length &&
      before.nodeDirShims.every((shim) => {
        const next = after.nodeDirShims.find(({ name }) => name === shim.name);
        if (!next) return false;
        const a = shim.entry;
        const b = next.entry;
        // Any entry type must simply be unchanged: a linked or folder shim is what makes
        // delegation unverified, and restore/repair stay allowed then (G3-1).
        const fields =
          a?.type === 'directory'
            ? (['dev', 'ino'] as const)
            : (['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'] as const);
        return a === null || b === null
          ? a === b
          : a.path === b.path &&
              a.realPath === b.realPath &&
              a.type === b.type &&
              a.reparse === b.reparse &&
              a.sha256 === b.sha256 &&
              a.text === b.text &&
              fields.every(
                (field) => a.identity.stat[field] === b.identity.stat[field],
              );
      })
    );
  }

  async readFacts(
    request: IGlobalPreviewRequest,
    activity: GlobalJob,
    finalCheck = false,
  ): Promise<IGlobalPreviewFacts> {
    const location = await this.discover(request.manager, activity);
    const locations = [location];
    for (const other of GLOBAL_MANAGERS.filter((m) => m !== request.manager)) {
      try {
        locations.push(await this.discover(other, activity));
      } catch (error) {
        activity.checkpoint();
        if (
          !(
            (other === 'pnpm' || other === 'yarn') &&
            isolatableStaticError(error)
          ) &&
          ![
            'TOOL_NOT_FOUND',
            'TOOL_VERSION_MISMATCH',
            'TOOL_LAYOUT_UNSUPPORTED',
            'MANAGER_DISABLED',
          ].includes(globalReasonOf(error))
        ) {
          throw error;
        }
      }
    }
    assertGlobalLocationsDistinct(locations);
    if (
      request.action === 'install' &&
      isGlobalProtectedPackageName(request.package)
    ) {
      throw globalFail('PROTECTED_PACKAGE', 403);
    }
    if (isNpmSelfRequest(request)) {
      return await this.readNpmFacts(
        request,
        location,
        activity,
        finalCheck,
        locations,
      );
    }
    let inventory = await readGlobalInventory(location, {
      fs: this.runtime.fs,
      environment: this.runtime.environment,
      signal: activity.signal,
      spawn: this.probeFor(activity),
      endpoints: this.liveEndpoints(),
    });
    activity.checkpoint();
    let row = inventory.packages.find(
      (entry) => entry.name === request.package,
    );
    let current: IGlobalPackageFacts | null =
      inventory.facts.find((entry) => entry.name === request.package) ?? null;
    if (request.action === 'install') {
      if (row || current) {
        throw globalFail(finalCheck ? 'PREVIEW_CHANGED' : 'ALREADY_INSTALLED');
      }
      this.assertInventoryMutable(request, location, inventory, null);
    } else {
      if (!row || !current) throw globalFail(row?.reason ?? 'INVENTORY_FAILED');
      if (row.status !== 'manageable') {
        throw globalFail(row.reason ?? 'PROTECTED_PACKAGE', 403);
      }
      this.assertInventoryMutable(request, location, inventory, current);
    }
    const policy = await this.registryInput(location, request, activity.signal);
    activity.checkpoint();
    const isWrite = isGlobalWriteAction(request.action);
    if (isWrite && !this.registryDecision(location, policy).changeAllowed) {
      throw globalFail('REGISTRY_CONFIG_UNSUPPORTED');
    }
    const target = isWrite
      ? await this.registry.getTarget(
          { ...policy, manager: request.manager },
          request.targetVersion!,
          activity.signal,
        )
      : null;
    activity.checkpoint();
    if (finalCheck) {
      await this.registryInput(location, request, activity.signal);
      activity.checkpoint();
      inventory = await readGlobalInventory(location, {
        fs: this.runtime.fs,
        environment: this.runtime.environment,
        signal: activity.signal,
        spawn: this.probeFor(activity),
        endpoints: this.liveEndpoints(),
      });
      activity.checkpoint();
      row = inventory.packages.find((entry) => entry.name === request.package);
      current =
        inventory.facts.find((entry) => entry.name === request.package) ?? null;
      if (request.action === 'install') {
        if (row || current) throw globalFail('PREVIEW_CHANGED');
        this.assertInventoryMutable(request, location, inventory, null);
      } else {
        if (!row || !current || row.status !== 'manageable') {
          throw globalFail('PREVIEW_CHANGED');
        }
        this.assertInventoryMutable(request, location, inventory, current);
      }
    }
    assertGlobalPackageMutable({
      packageName: request.package,
      packageRoot: current
        ? current.packageRoot
        : win32.join(location.globalRoot, ...request.package.split('/')),
      linked: false,
      currentBins: current?.bins ?? [],
      targetBins: target?.bins ?? [],
      binOwners: inventory.binOwners,
      ownershipComplete: inventory.ownershipComplete,
      protectedPaths: location.protectedPaths,
      pnpmGroup: current?.pnpmGroup,
      groupPackages: current?.pnpmGroup
        ? inventory.facts.filter(
            (entry) =>
              entry.pnpmGroup?.installDir.toLowerCase() ===
              current.pnpmGroup!.installDir.toLowerCase(),
          )
        : undefined,
    });
    return snapshotGlobalPreviewFacts({
      location,
      current,
      target,
      binOwners: inventory.binOwners,
      registryChangeAllowed: this.registryDecision(location, policy)
        .changeAllowed,
      locations,
      pnpmInventory: inventory.pnpmInventory,
      pnpm10Inventory: inventory.pnpm10Inventory,
      yarnInventory: inventory.yarnInventory,
    });
  }

  async executeFacts(
    request: IGlobalPreviewRequest,
    activity: GlobalJob,
    finalCheck = false,
  ): Promise<IGlobalPreviewFacts> {
    try {
      return await this.readFacts(request, activity, finalCheck);
    } catch (error) {
      if (
        [
          'PROTECTED_PACKAGE',
          'ALREADY_INSTALLED',
          'BIN_CONFLICT',
          'LINKED_PACKAGE',
          'REGISTRY_CONFIG_UNSUPPORTED',
          'LOCATION_AMBIGUOUS',
          'CONFIG_UNSUPPORTED',
          'TOOL_VERSION_MISMATCH',
          'TOOL_LAYOUT_UNSUPPORTED',
          ...(request.manager === 'pnpm'
            ? [
                'PNPM_GLOBAL_NOT_CONFIGURED',
                'GLOBAL_GROUP_UNSUPPORTED',
                'INVENTORY_FAILED',
              ]
            : []),
          ...(request.manager === 'yarn'
            ? ['YARN_GLOBAL_NOT_CONFIGURED', 'INVENTORY_FAILED']
            : []),
          ...(isNpmSelfRequest(request)
            ? [
                'NPM_OVERLAY_ABSENT',
                'NPM_OVERLAY_NOT_BROKEN',
                'NPM_DELEGATION_UNVERIFIED',
                'NPM_PREFIX_IS_NODE_DIR',
                'TARGET_VERSION_UNSUPPORTED',
                'ENGINE_UNSUPPORTED',
                'NO_VERSION_CHANGE',
                'INVENTORY_FAILED',
                'INPUT_CHANGED',
              ]
            : []),
        ].includes(globalReasonOf(error))
      ) {
        throw globalFail('PREVIEW_CHANGED');
      }
      throw error;
    }
  }

  async refreshSnapshot(activity: GlobalJob): Promise<IGlobalSnapshot> {
    const managers: IGlobalSnapshot['managers'] = [];
    const locations: IGlobalResolvedLocation[] = [];
    for (const manager of GLOBAL_MANAGERS) {
      let location: IGlobalResolvedLocation;
      try {
        location = await this.discover(manager, activity);
      } catch (error) {
        activity.checkpoint();
        const reason = globalReasonOf(error);
        if (
          !(
            (manager === 'pnpm' || manager === 'yarn') &&
            isolatableStaticError(error)
          ) &&
          ![
            'TOOL_NOT_FOUND',
            'TOOL_VERSION_MISMATCH',
            'TOOL_LAYOUT_UNSUPPORTED',
            'LOCATION_AMBIGUOUS',
            'CONFIG_UNSUPPORTED',
            'MANAGER_DISABLED',
            'PNPM_GLOBAL_NOT_CONFIGURED',
            'YARN_GLOBAL_NOT_CONFIGURED',
          ].includes(reason)
        ) {
          throw error;
        }
        managers.push({
          manager,
          available: false,
          reason,
          version: null,
          globalRoot: null,
          binDir: null,
          packages: [],
        });
        continue;
      }
      locations.push(location);
      assertGlobalLocationsDistinct(locations);
      // Unreadable npm-self facts hide the npm version card; they never fail the inventory (A14).
      let npmVersion: IGlobalNpmVersion | undefined;
      if (manager === 'npm') {
        try {
          npmVersion = summarizeNpmVersion(
            await this.readNpm(location, activity.signal),
          );
        } catch (error) {
          activity.checkpoint();
          if (
            !['INVENTORY_FAILED', 'LOCATION_AMBIGUOUS'].includes(
              globalReasonOf(error),
            )
          ) {
            throw error;
          }
        }
      }
      activity.checkpoint();
      let result: IGlobalInventoryResult;
      try {
        result = await readGlobalInventory(location, {
          fs: this.runtime.fs,
          environment: this.runtime.environment,
          signal: activity.signal,
          spawn: this.probeFor(activity),
          endpoints: this.liveEndpoints(),
        });
      } catch (error) {
        activity.checkpoint();
        // Location overlap was checked above and must never be swallowed here.
        if (!isolatableStaticError(error)) throw error;
        managers.push({
          manager,
          available: false,
          reason: globalReasonOf(error),
          version: null,
          globalRoot: null,
          binDir: null,
          packages: [],
          ...(npmVersion ? { npmVersion } : {}),
        });
        continue;
      }
      activity.checkpoint();
      managers.push({
        manager,
        version: location.tool.version,
        available: true,
        reason: null,
        globalRoot: location.globalRoot,
        binDir: location.binDir,
        packages: result.packages,
        ...(npmVersion ? { npmVersion } : {}),
      });
    }
    return structuredClone({
      revision: this.runtime.uuid(),
      asOf: this.runtime.now().toISOString(),
      managers,
      stale: false,
    });
  }

  private async staticRegistryInputBase(
    location: IGlobalResolvedLocation,
    signal: AbortSignal,
  ): Promise<RegistryBaseInput> {
    const config =
      location.manager === 'yarn'
        ? location.yarn
        : (location.pnpm10 ?? location.pnpm);
    if (!config) throw globalFail('CONFIG_UNSUPPORTED');
    const identities: IGlobalResolvedLocation['configIdentities'] = [];
    const budget = { remaining: GLOBAL_CONFIG_TOTAL_LIMIT };
    const paths = new Set([
      ...config.configIdentities.map((identity) => identity.file.path),
      ...config.missingConfigPaths,
    ]);
    for (const path of paths) {
      const data = await readRunnerFile(
        path,
        GLOBAL_CONFIG_FILE_LIMIT,
        this.runtime.fs,
        signal,
        'win32',
        {
          optional: true,
          budget,
          checkParent: () =>
            assertGlobalDirectory(
              win32.dirname(path),
              this.runtime.fs,
              signal,
              true,
            ),
        },
      );
      signal.throwIfAborted();
      if (data) {
        identities.push({
          file: data.identity,
          sha256: createHash('sha256').update(data.bytes).digest('hex'),
        });
      }
    }
    assertGlobalConfigUnchanged(config.configIdentities, identities);
    assertGlobalConfigUnchanged(location.configIdentities, identities);
    return {
      configs: [],
      // Discovery has already unioned every original file/environment source.
      environment: {},
      provenanceKnown: true,
      pnpmPolicies: [config.policy],
      endpoints: this.liveEndpoints(),
    };
  }

  private assertInventoryMutable(
    request: IGlobalPreviewRequest,
    location: IGlobalResolvedLocation,
    inventory: IGlobalInventoryResult,
    current: IGlobalPackageFacts | null,
  ): void {
    if (location.manager === 'yarn') {
      assertYarnGlobalMutable({
        location,
        inventory,
        packageName: request.package,
        action: request.action,
      });
      return;
    }
    if (location.manager !== 'pnpm') return;
    if (location.pnpm10) {
      assertPnpm10GlobalMutable({
        location,
        inventory,
        packageName: request.package,
        action: request.action,
      });
      location.storeDir = inventory.pnpm10Inventory!.project.storeDir;
      return;
    }
    if (!location.pnpm || !inventory.pnpmInventory) {
      throw globalFail('INVENTORY_FAILED');
    }
    if (
      !inventory.ownershipComplete ||
      !inventory.pnpmInventory.ownershipComplete
    ) {
      throw globalFail('BIN_CONFLICT');
    }
    if (request.action === 'install') {
      if (inventory.packages.some((r) => r.name === request.package)) {
        throw globalFail('ALREADY_INSTALLED');
      }
      if (inventory.packages.some((r) => r.status === 'invalid')) {
        throw globalFail('INVENTORY_FAILED');
      }
      if (inventory.pnpmInventory.unreferencedDirectories.length) {
        throw globalFail('INVENTORY_FAILED');
      }
      const groupStore = inventory.pnpmInventory.groups[0]?.storeDir ?? null;
      if (location.storeDir === null && groupStore) {
        location.storeDir = groupStore;
        location.pnpm = { ...location.pnpm, storeDir: groupStore };
      }
      return;
    }
    const group = current?.pnpmGroup;
    if (!group) throw globalFail('INVENTORY_FAILED');
    if (
      inventory.packages.filter((row) => row.name === request.package)
        .length !== 1 ||
      inventory.facts.filter((facts) => facts.name === request.package)
        .length !== 1
    ) {
      throw globalFail('INVENTORY_FAILED');
    }
    if (group.directDependencies.length !== 1) {
      throw globalFail('GLOBAL_GROUP_UNSUPPORTED');
    }
    if (group.directDependencies[0] !== request.package) {
      throw globalFail('INVENTORY_FAILED');
    }
    if (
      request.action === 'change' &&
      inventory.pnpmInventory.unreferencedDirectories.length
    ) {
      throw globalFail('INVENTORY_FAILED');
    }
    // With default-store discovery, inventory proves the actual store from group metadata.
    if (location.storeDir === null) {
      location.storeDir = group.storeDir;
      location.pnpm = { ...location.pnpm, storeDir: group.storeDir };
    }
  }

  private async readNpmFacts(
    request: IGlobalPreviewRequest,
    location: IGlobalResolvedLocation,
    activity: GlobalJob,
    finalCheck: boolean,
    locations: IGlobalResolvedLocation[],
  ): Promise<IGlobalPreviewFacts> {
    let npm = await this.readNpm(location, activity.signal);
    activity.checkpoint();
    assertNpmOverlayMutable(request.action, npm);
    const policy = await this.registryInput(location, request, activity.signal);
    activity.checkpoint();
    const registryChangeAllowed = this.registryDecision(
      location,
      policy,
    ).changeAllowed;
    if (request.action === 'change' && !registryChangeAllowed) {
      throw globalFail('REGISTRY_CONFIG_UNSUPPORTED');
    }
    const target =
      request.action === 'change'
        ? await this.registry.getTarget(
            { ...policy, manager: 'npm' },
            request.targetVersion!,
            activity.signal,
          )
        : null;
    activity.checkpoint();
    if (finalCheck) {
      await this.registryInput(location, request, activity.signal);
      npm = await this.readNpm(location, activity.signal);
      activity.checkpoint();
    }
    const classification = assertNpmOverlayMutable(request.action, npm);
    if (target) {
      assertNpmTarget(
        target,
        npm.nodeVersion,
        npmTerminalVersion(npm, classification.state),
      );
    }
    // The classifier is the single source, also used after final preview comparison.
    npm.repairTargets = classification.repairTargets;
    return snapshotGlobalPreviewFacts({
      location,
      current: npm.overlay?.package ?? null,
      target,
      binOwners: [],
      npm,
      registryChangeAllowed,
      locations,
    });
  }
}

function sameIdentityCheck(
  expected: ReturnType<typeof retainedStat>,
  actual: INpmPathFacts['identity']['stat'],
): boolean {
  return (
    expected.dev === actual.dev &&
    expected.ino === actual.ino &&
    expected.size === actual.size &&
    expected.mtimeMs === actual.mtimeMs &&
    expected.ctimeMs === actual.ctimeMs
  );
}
