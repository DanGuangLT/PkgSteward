export interface DomainEventMap {
  'file-ops.paths-deleted': {
    readonly deletedPaths: readonly string[];
  };
  'settings.scan-scope-changed': Record<string, never>;
  'scanner.project-drifted': {
    readonly path: string;
  };
  'package-managers.pin-mutated': {
    readonly path: string;
  };
  'npm-runner.refresh-project': {
    readonly path: string;
  };
  'npm-runner.clear-disk-usage': Record<string, never>;
  'npm-runner.stale-analysis':
    | { readonly scope: 'project'; readonly path: string }
    | { readonly scope: 'all' };
}

export type DomainEventName = keyof DomainEventMap;

export type DomainEventHandler<K extends DomainEventName> = (
  payload: DomainEventMap[K],
) => void | Promise<void>;

export interface IDomainEventDispatchResult {
  readonly handlerCount: number;
  readonly errors: readonly unknown[];
}
