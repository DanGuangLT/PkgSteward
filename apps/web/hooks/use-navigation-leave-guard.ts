"use client"

import { useEffect } from "react"

import { getDefaultBeforeUnloadRegistry } from "@/lib/ui/before-unload-guard"

/** Registers an active leave-guard token while `active` is true and releases cleanly on unmount. */
export function useNavigationLeaveGuard(active: boolean): void {
  useEffect(() => {
    if (!active) return
    return getDefaultBeforeUnloadRegistry().acquire()
  }, [active])
}
