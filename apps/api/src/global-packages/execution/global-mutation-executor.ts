import { createHash } from 'node:crypto';
import { win32 } from 'node:path';
import { toWin32PathKey } from '@/common/utils/path.util';
import type { IExternalEndpoints } from '@/config/external-endpoints';
import type { IAuditRecord } from '@/core/audit-log/interfaces/audit-log.types';
import { deleteTarget } from '@/core/file-deletion/delete-target';
import {
  readRunnerFile,
  revalidateRunnerTool,
  sameRunnerIdentity,
} from '@/core/toolchain/runner-tool';
import { assertGlobalDirectory } from '@/global-packages/discovery/global-location';
import { readGlobalInventory } from '@/global-packages/discovery/global-inventory';
import {
  globalFail,
  globalReasonOf,
  isNpmSelfRequest,
  retainedStat,
  type GlobalStateReader,
} from '@/global-packages/discovery/global-state-reader';
import { readPnpm10GlobalInventory } from '@/global-packages/discovery/pnpm10-global-inventory';
import { buildGlobalCommand } from '@/global-packages/execution/global-command';
import type { GlobalJob } from '@/global-packages/execution/global-job';
import type {
  IGlobalPreviewFacts,
  IGlobalResolvedLocation,
  IGlobalServiceRuntime,
  INpmPathFacts,
  INpmSelfFacts,
} from '@/global-packages/interfaces/global-packages.runtime';
import {
  GLOBAL_REASON_CODES,
  type GlobalReasonCode,
  type IGlobalExecuteRequest,
  type IGlobalJob,
  type IGlobalPreview,
  type IGlobalPreviewRequest,
} from '@/global-packages/interfaces/global-packages.types';
import {
  assertGlobalPreviewUnchanged,
  type GlobalPreviewStore,
  validateGlobalConfirmation,
} from '@/global-packages/policy/global-preview';
import { classifyNpmOverlay } from '@/global-packages/policy/npm-overlay.policy';
import { verifyPnpm10GlobalPostcondition } from '@/global-packages/policy/pnpm10-global-postcondition';
import { verifyYarnGlobalPostcondition } from '@/global-packages/policy/yarn-global-postcondition';

export interface IActiveGlobal {
  activity: GlobalJob;
  fingerprint: string;
  token: symbol | null;
  location: IGlobalResolvedLocation | null;
  facts: IGlobalPreviewFacts | null;
  request: IGlobalPreviewRequest | null;
  consumed: boolean;
  invalidated: boolean;
  refreshed: boolean;
  postcondition: boolean;
  lastAudit: string | null;
  cancelRequested: boolean;
  cancelIntent: boolean;
  cancelResult: string | null;
  preflight: Promise<void> | null;
}

export const auditGlobalState = (job: IGlobalJob): string =>
  JSON.stringify({
    status: job.status,
    exitCode: job.exitCode,
    signal: job.signal,
    mutationSpawned: job.mutationSpawned,
    terminationVerified: job.terminationVerified,
    mayHaveChanged: job.mayHaveChanged,
    refreshRequired: job.refreshRequired,
  });

/**
 * Coordinates global package mutation execution, in-process npm-self repair,
 * audit intent/result logging, postcondition verification, and gate release.
 */
export class GlobalMutationExecutor {
  constructor(
    private readonly deps: {
      runtime: IGlobalServiceRuntime;
      reader: GlobalStateReader;
      liveEndpoints: () => IExternalEndpoints;
      previews: GlobalPreviewStore;
      onSnapshotStale: () => void;
    },
  ) {}

  async executeMutationRun(options: {
    active: IActiveGlobal;
    record: { preview: IGlobalPreview; facts: IGlobalPreviewFacts };
    request: IGlobalExecuteRequest;
    activity: GlobalJob;
    onPreflightReady: () => void;
    onPreflightFailed: (error: unknown) => void;
  }): Promise<void> {
    const {
      active,
      record,
      request,
      activity,
      onPreflightReady,
      onPreflightFailed,
    } = options;
    const { runtime, reader, previews, liveEndpoints } = this.deps;

    let facts: IGlobalPreviewFacts;
    try {
      facts = await reader.executeFacts(active.request!, activity);
      activity.checkpoint();
      assertGlobalPreviewUnchanged(record.facts, facts);
      // TTL and consumption are checked again after awaited preflight work.
      const ready = previews.get(request.previewId);
      validateGlobalConfirmation(ready.preview, request);
      previews.consume(request.previewId);
      active.consumed = true;
      active.facts = structuredClone(facts);
      active.location = facts.location as IGlobalResolvedLocation;
    } catch (error) {
      if (activity.signal.aborted) onPreflightReady();
      else {
        if (globalReasonOf(error) === 'PREVIEW_CHANGED') previews.clear();
        onPreflightFailed(error);
      }
      throw error;
    }
    onPreflightReady();
    try {
      await this.appendMutation(
        active,
        activity.snapshot(),
        'intent',
        'intent',
      );
    } catch {
      throw globalFail('AUDIT_WRITE_FAILED');
    }
    activity.checkpoint();
    const finalFacts = await reader.executeFacts(
      active.request!,
      activity,
      true,
    );
    activity.checkpoint();
    assertGlobalPreviewUnchanged(record.facts, finalFacts);
    active.location = finalFacts.location as IGlobalResolvedLocation;
    active.facts = finalFacts;
    if (
      isNpmSelfRequest(active.request!) &&
      active.request!.action === 'repair'
    ) {
      await this.repairNpm(finalFacts.npm!, activity);
      return;
    }
    const command = buildGlobalCommand({
      location: active.location,
      environment: runtime.environment,
      action: active.request!.action,
      packageName: active.request!.package,
      exactVersion: finalFacts.target?.version ?? null,
      publicRegistry: finalFacts.registryChangeAllowed === true,
      pnpm10Inventory: finalFacts.pnpm10Inventory,
      endpoints: liveEndpoints(),
    });
    activity.checkpoint();
    // Launch only runs tools registered by a fresh verified resolution; static
    // discovery spawns nothing, so resolve here (launch rejects a changed identity).
    await runtime.resolveTool(active.request!.manager, activity.signal);
    activity.checkpoint();
    if (active.location.yarn) {
      await runtime.makeDirectory(
        win32.dirname(active.location.yarn.mutexFile),
      );
      activity.checkpoint();
    }
    await activity.launch(command);
  }

  async finalize(active: IActiveGlobal, job: IGlobalJob): Promise<void> {
    const { runtime, reader, previews, liveEndpoints, onSnapshotStale } =
      this.deps;
    const changed = job.mutationSpawned || job.mayHaveChanged;
    if (changed && !active.invalidated) {
      onSnapshotStale();
      previews.clear();
      active.invalidated = true;
    }
    if (changed && job.terminationVerified && !active.refreshed) {
      try {
        if (active.request && isNpmSelfRequest(active.request)) {
          const signal = new AbortController().signal;
          const npm = await reader.readNpm(active.location!, signal);
          const classification = classifyNpmOverlay(npm);
          let bundledUnchanged = true;
          try {
            const tool = active.facts!.location.tool;
            const compatFiles = tool.npm10InstallCompat?.supported
              ? new Set(
                  [
                    tool.npm10InstallCompat.preload,
                    tool.npm10InstallCompat.source,
                    tool.npm10InstallCompat.loader,
                  ].map((file) => toWin32PathKey(file)),
                )
              : null;
            await revalidateRunnerTool(
              {
                ...tool,
                identities: tool.identities.map((identity) => ({
                  ...identity,
                  stat: retainedStat(
                    identity.stat,
                    toWin32PathKey(identity.path) ===
                      toWin32PathKey(tool.packageDir),
                  ),
                })),
                ...(compatFiles && tool.npm10InstallCompatIdentities
                  ? {
                      npm10InstallCompatIdentities:
                        tool.npm10InstallCompatIdentities.map((identity) => ({
                          ...identity,
                          stat: retainedStat(
                            identity.stat,
                            !compatFiles.has(toWin32PathKey(identity.path)),
                          ),
                        })),
                    }
                  : {}),
              },
              runtime.fs,
              signal,
            );
          } catch {
            bundledUnchanged = false;
          }
          active.postcondition =
            bundledUnchanged &&
            reader.npmInfrastructureUnchanged(active.facts!.npm!, npm) &&
            (active.request.action === 'change'
              ? classification.state === 'present' &&
                npm.overlay?.package?.version === active.facts?.target?.version
              : classification.state === 'absent');
          active.refreshed = true;
        } else {
          // Cleanup uses its own signal: cancelling mutation must not cancel verification.
          const deps = {
            fs: runtime.fs,
            environment: runtime.environment,
            signal: new AbortController().signal,
            spawn: reader.probeFor(active.activity),
            endpoints: liveEndpoints(),
          };
          const result = active.location!.pnpm10
            ? await readPnpm10GlobalInventory(active.location!, deps, {
                allowMissingBinDir: true,
              })
            : await readGlobalInventory(active.location!, deps);
          const request = active.request!;
          if (active.location!.pnpm10) {
            active.postcondition = verifyPnpm10GlobalPostcondition(
              active.facts!,
              result,
              request,
            );
            active.refreshed = true;
          } else if (active.location!.yarn) {
            active.postcondition = verifyYarnGlobalPostcondition(
              active.facts!,
              result,
              request,
            );
            active.refreshed = true;
          } else {
            if (
              request.manager === 'pnpm' &&
              (!result.ownershipComplete ||
                result.pnpmInventory?.ownershipComplete !== true)
            ) {
              throw globalFail('INVENTORY_FAILED');
            }
            const row = result.packages.find(
              (entry) => entry.name === request.package,
            );
            const facts = result.facts.find(
              (entry) => entry.name === request.package,
            );
            const bins = (value: readonly { name: string; target: string }[]) =>
              [...value].sort((a, b) => a.name.localeCompare(b.name));
            const sameBins = (
              left: readonly { name: string; target: string }[],
              right: readonly { name: string; target: string }[],
            ): boolean => {
              const a = bins(left);
              const b = bins(right);
              return (
                a.length === b.length &&
                a.every(
                  (item, index) =>
                    item.name === b[index]?.name &&
                    item.target === b[index]?.target,
                )
              );
            };
            active.postcondition =
              request.action === 'remove'
                ? !row && !facts
                : !!row &&
                  !!facts &&
                  (request.manager !== 'pnpm' ||
                    (result.packages.filter(
                      (entry) => entry.name === request.package,
                    ).length === 1 &&
                      result.facts.filter(
                        (entry) => entry.name === request.package,
                      ).length === 1)) &&
                  row.status === 'manageable' &&
                  row.version === active.facts?.target?.version &&
                  facts.version === active.facts?.target?.version &&
                  sameBins(row.bins, active.facts?.target?.bins ?? []) &&
                  sameBins(facts.bins, active.facts?.target?.bins ?? []);
            active.refreshed = true;
          }
        }
      } catch {
        /* Explicit cleanup retry only, never another mutation. */
      }
    }
    const strictProject = Boolean(
      active.location?.pnpm10 || active.location?.yarn,
    );
    job.refreshRequired = changed && !active.refreshed;
    if (
      strictProject &&
      changed &&
      active.refreshed &&
      !active.postcondition &&
      (job.status === 'completed' || job.failureCode === 'POSTCONDITION_FAILED')
    ) {
      job.refreshRequired = true;
    }
    if (!job.terminationVerified) {
      job.status = 'termination_failed';
      job.failureCode = 'TERMINATION_UNCONFIRMED';
    } else if (job.status === 'completed' && job.refreshRequired) {
      job.status = 'failed';
      job.failureCode = strictProject
        ? 'POSTCONDITION_FAILED'
        : 'INVENTORY_FAILED';
    } else if (job.status === 'completed' && changed && !active.postcondition) {
      job.status = 'failed';
      job.failureCode = 'POSTCONDITION_FAILED';
    }
    const cancelWritten = await this.cancelAudit(active, job);
    if (active.token === null && active.cancelRequested) {
      job.auditWritten = cancelWritten;
    }
    if (active.token !== null) {
      const result = auditGlobalState(job);
      job.auditWritten = false;
      try {
        if (active.lastAudit !== result) {
          await this.appendMutation(active, job, 'result', result);
        }
        active.lastAudit = result;
        job.auditWritten = cancelWritten;
      } catch {
        job.failureCode = 'AUDIT_WRITE_FAILED';
        if (job.status === 'completed') job.status = 'failed';
      }
      if (
        job.terminationVerified &&
        (!job.refreshRequired || (strictProject && active.refreshed)) &&
        job.auditWritten
      ) {
        runtime.gate.leave(active.token);
        job.gateHeld = false;
      }
    }
  }

  private appendMutation(
    active: IActiveGlobal,
    job: IGlobalJob,
    phase: IAuditRecord['phase'],
    result: string,
  ): Promise<void> {
    const request = active.request!;
    return this.deps.runtime.audit.append({
      operation: `global-packages.${request.action}`,
      operationId: job.jobId,
      phase,
      targets:
        request.action === 'repair' && active.facts?.npm
          ? classifyNpmOverlay(active.facts.npm).repairTargets.map(
              (entry) => entry.path,
            )
          : [
              active.location?.globalRoot ??
                active.facts?.location.globalRoot ??
                '',
              request.package,
            ],
      method: `${request.manager}:${request.action}`,
      risk: { level: 'high', codes: ['MACHINE_WIDE'] },
      result,
    });
  }

  private async cancelAudit(
    active: IActiveGlobal,
    job: IGlobalJob,
  ): Promise<boolean> {
    if (!active.cancelRequested) return true;
    const base = {
      operation: 'global-packages.cancel',
      operationId: job.jobId,
      targets: [job.jobId],
      method: `${job.manager ?? 'global'}:cancel`,
      risk: { level: 'high' as const, codes: ['MACHINE_WIDE' as const] },
    };
    if (!active.cancelIntent) {
      try {
        await this.deps.runtime.audit.append({
          ...base,
          phase: 'intent',
          result: 'intent',
        });
        active.cancelIntent = true;
      } catch {
        /* Stop has already been requested; retain cleanup ownership. */
      }
    }
    const result = auditGlobalState(job);
    if (active.cancelResult !== result) {
      try {
        await this.deps.runtime.audit.append({
          ...base,
          phase: 'result',
          result,
        });
        active.cancelResult = result;
      } catch {
        active.cancelResult = null;
      }
    }
    return active.cancelIntent && active.cancelResult === result;
  }

  private async assertRepairTarget(
    npm: INpmSelfFacts,
    entry: INpmPathFacts,
    signal: AbortSignal,
  ): Promise<void> {
    const { runtime } = this.deps;
    try {
      await assertGlobalDirectory(npm.prefixReal, runtime.fs, signal);
      await assertGlobalDirectory(
        win32.join(npm.prefixReal, 'node_modules'),
        runtime.fs,
        signal,
      );
      signal.throwIfAborted();
      const stat = await runtime.fs.lstat(entry.path);
      const real = await runtime.fs.realpath(entry.path);
      signal.throwIfAborted();
      if (
        stat.isSymbolicLink() ||
        entry.reparse ||
        toWin32PathKey(real) !== toWin32PathKey(entry.path) ||
        // Retired names carry a case-sensitive hash: the stored name must match exactly (G3-2).
        (win32.basename(entry.path).startsWith('.') &&
          win32.basename(real) !== win32.basename(entry.path))
      ) {
        throw globalFail('PREVIEW_CHANGED');
      }
      if (entry.type === 'directory') {
        if (
          !stat.isDirectory?.() ||
          stat.isFile() ||
          stat.dev !== entry.identity.stat.dev ||
          stat.ino !== entry.identity.stat.ino
        ) {
          throw globalFail('PREVIEW_CHANGED');
        }
      } else {
        const data = await readRunnerFile(
          entry.path,
          64 * 1024,
          runtime.fs,
          signal,
          'win32',
          {
            checkParent: () =>
              assertGlobalDirectory(
                win32.dirname(entry.path),
                runtime.fs,
                signal,
              ),
          },
        );
        signal.throwIfAborted();
        if (
          !data ||
          !sameRunnerIdentity(retainedStat(entry.identity.stat), stat) ||
          !sameRunnerIdentity(
            retainedStat(entry.identity.stat),
            data.identity.stat,
          ) ||
          createHash('sha256').update(data.bytes).digest('hex') !== entry.sha256
        ) {
          throw globalFail('PREVIEW_CHANGED');
        }
      }
    } catch {
      signal.throwIfAborted();
      throw globalFail('PREVIEW_CHANGED');
    }
  }

  private async repairNpm(
    npm: INpmSelfFacts,
    activity: GlobalJob,
  ): Promise<void> {
    const { runtime } = this.deps;
    const targets = classifyNpmOverlay(npm).repairTargets;
    const progress = {
      deleted: [] as string[],
      failed: null as { path: string; code: GlobalReasonCode } | null,
      remaining: targets.map((entry) => entry.path),
    };
    activity.update({ npmRepair: progress });
    for (const entry of targets) {
      activity.checkpoint();
      try {
        await this.assertRepairTarget(npm, entry, activity.signal);
      } catch (error) {
        activity.checkpoint();
        progress.failed = { path: entry.path, code: globalReasonOf(error) };
        activity.update({ npmRepair: progress });
        throw error;
      }
      activity.checkpoint();
      await activity.executeInProcess(async () => {
        const outcome = await deleteTarget(
          { path: entry.path, kind: 'node_modules', apparentBytes: 0 },
          {
            rm: (path, options) => {
              if (!runtime.fs.rm) {
                return Promise.reject(globalFail('DELETE_FAILED'));
              }
              return runtime.fs.rm(path, options);
            },
            // kind node_modules always selects permanent rm; never recycle npm.
            recycleBin: {
              recycle: () => Promise.reject(globalFail('DELETE_FAILED')),
            },
          },
        );
        if (outcome.status === 'failed') {
          const code =
            outcome.errorCode === 'TARGET_GONE'
              ? 'PREVIEW_CHANGED'
              : outcome.errorCode;
          const reason =
            GLOBAL_REASON_CODES.find((item) => item === code) ??
            'DELETE_FAILED';
          progress.failed = { path: entry.path, code: reason };
          activity.update({ npmRepair: progress });
          throw globalFail(reason);
        }
        progress.deleted.push(entry.path);
        progress.remaining.shift();
        activity.update({ npmRepair: progress });
      });
    }
  }
}
