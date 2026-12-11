import type {
  IRecycleBin,
  RecycleFailureCode,
} from '@/platform/interfaces/recycle-bin.interface';

export type DeleteTargetKind =
  | 'project'
  | 'node_modules'
  | 'orphan_node_modules'
  | 'build_cache'
  | 'project_content';

export type DeleteTargetMethod = 'recycle' | 'permanent';

export type DeleteErrorCode =
  | RecycleFailureCode
  | 'FILE_IN_USE'
  | 'ACCESS_DENIED'
  | 'TARGET_GONE'
  | 'PATH_TOO_LONG'
  | 'DELETE_FAILED';

export type DeleteOutcome =
  | { method: DeleteTargetMethod; status: 'success' }
  | {
      method: DeleteTargetMethod;
      status: 'failed';
      errorCode: DeleteErrorCode;
      mayBePartial: boolean;
    };

export function methodForDeleteKind(
  kind: DeleteTargetKind,
): DeleteTargetMethod {
  switch (kind) {
    case 'project':
    case 'project_content':
      return 'recycle';
    case 'node_modules':
    case 'orphan_node_modules':
    case 'build_cache':
      return 'permanent';
  }
}

const errnoCode = (error: unknown): unknown =>
  error !== null && typeof error === 'object' && 'code' in error
    ? error.code
    : undefined;

/** Q8: do not follow junctions, retry, or silently accept a missing target. */
export const PERMANENT_RM_OPTIONS = Object.freeze({
  recursive: true,
  force: false,
  maxRetries: 0,
} as const);

export interface IFileDeleterDeps {
  rm(path: string, options: typeof PERMANENT_RM_OPTIONS): Promise<void>;
  recycleBin: IRecycleBin;
}

export interface IDeleteTargetInput {
  /** Guarded path with identity checked by execute immediately before deletion. */
  path: string;
  kind: DeleteTargetKind;
  /** Preview measurement; used only for recycling. */
  apparentBytes: number;
}

/** Deletes exactly one target. Never throws or retries. */
export async function deleteTarget(
  input: IDeleteTargetInput,
  deps: IFileDeleterDeps,
): Promise<DeleteOutcome> {
  const method = methodForDeleteKind(input.kind);
  if (method === 'recycle') {
    const failed = {
      method,
      status: 'failed',
      errorCode: 'RECYCLE_FAILED',
      mayBePartial: false,
    } as const;
    if (!Number.isSafeInteger(input.apparentBytes) || input.apparentBytes < 0) {
      return failed;
    }
    try {
      const result = await deps.recycleBin.recycle(
        input.path,
        input.apparentBytes,
      );
      return result.status === 'recycled'
        ? { method, status: 'success' }
        : { ...failed, errorCode: result.code };
    } catch {
      // A broken adapter contract must never trigger permanent deletion.
      return failed;
    }
  }

  try {
    await deps.rm(input.path, PERMANENT_RM_OPTIONS);
    return { method, status: 'success' };
  } catch (error: unknown) {
    let code: DeleteErrorCode;
    switch (errnoCode(error)) {
      case 'EBUSY':
        code = 'FILE_IN_USE';
        break;
      case 'EPERM':
      case 'EACCES':
        code = 'ACCESS_DENIED';
        break;
      case 'ENOENT':
        code = 'TARGET_GONE';
        break;
      case 'ENAMETOOLONG':
        code = 'PATH_TOO_LONG';
        break;
      default:
        code = 'DELETE_FAILED';
    }
    return {
      method,
      status: 'failed',
      errorCode: code,
      mayBePartial: code !== 'TARGET_GONE',
    };
  }
}
