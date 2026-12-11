"use client"

import { CopyIcon, PlayIcon } from "lucide-react"
import { useMemo, useRef, useState } from "react"
import { useLocale, useTranslations } from "next-intl"
import { toast } from "sonner"
import { DiscoveryControls, DiscoveryEmpty } from "@/components/shared/list-discovery"
import { DisabledTooltip } from "@/components/shared/disabled-tooltip"
import { ListPagination, useListPagination } from "@/components/shared/list-pagination"
import { Button } from "@/components/ui/button"
import { useViewState } from "@/hooks/use-navigation-continuity"
import { makeViewStateKey } from "@/lib/ui/navigation-targets"
import { TEXT_DISCOVERY, textDiscoveryCodec } from "@/lib/ui/discovery-state"
import { initialRunnerState, runnerEligibility, type RunnerSelection } from "@/lib/npm-runner/runner-policy"
import { selectScripts } from "@/lib/projects/detail-filters"
import { formatScriptCopyCommand } from "@/lib/projects/project-runner-handoff"

import type { ProjectManager, ProjectScript, RunnerContext } from "@/lib/api/types"
import type messages from "@/messages/vi.json"

export function ProjectScripts({
  scripts,
  resourceKey,
  manager = "npm",
  runnerContext = null,
  contextError = null,
  runnerBusy = false,
  onSelectRunnerAction,
}: {
  scripts: readonly ProjectScript[]
  resourceKey?: string
  manager?: ProjectManager
  runnerContext?: RunnerContext | null
  contextError?: string | null
  runnerBusy?: boolean
  onSelectRunnerAction?: (selection: Omit<RunnerSelection, "consoleShell">, focusTarget?: "run" | "package") => void
}) {
  const t = useTranslations("projectDetail")
  const tRunner = useTranslations("npmRunner")
  const locale = useLocale()
  const persisted = useViewState(makeViewStateKey("project-scripts", resourceKey), textDiscoveryCodec, TEXT_DISCOVERY)
  const [local, setLocal] = useState(TEXT_DISCOVERY)
  const [view, setView, reset] = resourceKey ? persisted : [local, setLocal, () => setLocal(TEXT_DISCOVERY)] as const
  const visible = selectScripts(scripts, view.query, locale)
  const listAnchorRef = useRef<HTMLDivElement | null>(null)
  const scriptsResetKey = useMemo(() => JSON.stringify([resourceKey ?? "", view]), [resourceKey, view])
  const scriptsPagination = useListPagination(visible, {
    resetKey: scriptsResetKey,
    scrollTargetRef: listAnchorRef,
  })

  function scriptRunDisabledReason(scriptName: string): string | null {
    const code = runnerBusy
      ? "RUNNING"
      : runnerEligibility(
          {
            ...initialRunnerState(runnerContext),
            contextError,
          },
          { action: "script", script: scriptName },
        )
    if (!code) return null
    const key = `errors.${code}` as `errors.${keyof typeof messages.npmRunner.errors}`
    return tRunner.has(key) ? tRunner(key) : tRunner("errors.UNKNOWN")
  }

  async function handleCopyScript(scriptName: string) {
    const command = formatScriptCopyCommand(manager, scriptName)
    try {
      await navigator.clipboard.writeText(command)
      toast.success(t("scripts.copiedToast", { command }))
    } catch {
      toast.error(t("scripts.copyFailed"))
    }
  }

  return (
    <section id="project-scripts" className="min-w-0 space-y-4" aria-label={t("scripts.title")}>
      <h2 className="text-heading-md">{t("scripts.title")}</h2>
      <p className="text-body-sm text-muted-foreground">{t("scripts.readOnly")}</p>
      <DiscoveryControls query={view.query} onQueryChange={query => setView({ query })} count={visible.length} total={scripts.length} onReset={reset} />
      {visible.length === 0 ? <DiscoveryEmpty total={scripts.length} /> : (
        <div ref={listAnchorRef} className="min-w-0 scroll-mt-20 space-y-4">
          <dl className="min-w-0 space-y-3">{scriptsPagination.items.map(script => {
            const disabledReason = scriptRunDisabledReason(script.name)
            return (
              <div key={script.name} className="min-w-0 rounded-md bg-muted p-4 text-body-sm [overflow-wrap:anywhere]">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <dt className="font-mono font-semibold">{script.name}</dt>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {onSelectRunnerAction ? (
                      <DisabledTooltip reason={disabledReason}>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={disabledReason !== null}
                          onClick={() => onSelectRunnerAction({ action: "script", script: script.name })}
                        >
                          <PlayIcon data-icon="inline-start" aria-hidden="true" />
                          {t("scripts.runInRunner")}
                        </Button>
                      </DisabledTooltip>
                    ) : null}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => { void handleCopyScript(script.name) }}
                    >
                      <CopyIcon data-icon="inline-start" aria-hidden="true" />
                      {t("scripts.copyCommand")}
                    </Button>
                  </div>
                </div>
                <dd className="mt-2 font-mono whitespace-pre-wrap">{script.command}</dd>
              </div>
            )
          })}</dl>
          <ListPagination
            meta={scriptsPagination.meta}
            pageSize={scriptsPagination.pageSize}
            showPageSizeSelector={scriptsPagination.showPageSizeSelector}
            onPageChange={scriptsPagination.setPage}
            onPageSizeChange={scriptsPagination.setPageSize}
          />
        </div>
      )}
    </section>
  )
}
