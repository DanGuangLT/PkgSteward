export interface IMutationGateService {
  isBusy(): boolean;
  tryEnter(): symbol | null;
  leave(token: symbol): void;
  assertIdle(): void;
  enterRead(): symbol;
  leaveRead(token: symbol): void;
  hasActiveReaders(): boolean;
}
