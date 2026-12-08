export interface BeforeUnloadRegistry {
  acquire(): () => void
  getActiveCount(): number
  hasActiveGuards(): boolean
  subscribe(listener: () => void): () => void
}

/** Evaluates whether the browser `beforeunload` confirmation prompt should be armed. */
export function shouldBlockBeforeUnload(enabled: boolean, activeGuardCount: number): boolean {
  return enabled && activeGuardCount > 0
}

/** Reference-counted registry tracking active foreground jobs or unsaved Settings drafts. */
export function createBeforeUnloadRegistry(): BeforeUnloadRegistry {
  let count = 0
  const listeners = new Set<() => void>()

  const notify = () => {
    for (const listener of listeners) {
      listener()
    }
  }

  return {
    acquire() {
      count += 1
      notify()
      let released = false
      return () => {
        if (released) return
        released = true
        count = Math.max(0, count - 1)
        notify()
      }
    },
    getActiveCount() {
      return count
    },
    hasActiveGuards() {
      return count > 0
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

const defaultBeforeUnloadRegistry = createBeforeUnloadRegistry()

export function getDefaultBeforeUnloadRegistry(): BeforeUnloadRegistry {
  return defaultBeforeUnloadRegistry
}
