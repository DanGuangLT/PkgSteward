import { getTranslations } from "next-intl/server"

import { FilesPanel } from "@/components/features/file-ops/files-panel"
import { ProjectDriftBanner } from "@/components/features/project-detail/project-drift-banner"
import { Container } from "@/components/layout/container"
import { RetryRefreshButton } from "@/components/shared/retry-refresh-button"
import { ReturnLink } from "@/components/shared/return-link"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { extractApiReason, isDriftErrorCode } from "@/lib/api/error-reason"
import { getProjectDetail } from "@/lib/api/projects/projects"
import { ApiError } from "@/lib/api/response"
import { getLatestScan } from "@/lib/api/scans/scans"
import { fileManagerHref } from "@/lib/file-ops/file-ops-list"
import { resolveReturnTarget } from "@/lib/ui/navigation-targets"

async function findProject(path: string) {
  try {
    const result = await getLatestScan()
    const scanFinishedAt = result?.finishedAt ?? null
    const project = result?.projects.find((item) => item.path === path) ?? null
    if (!project) {
      return { project: null, scanFinishedAt, driftCode: null, failed: false }
    }
    try {
      await getProjectDetail(path)
      return { project, scanFinishedAt, driftCode: null, failed: false }
    } catch (error) {
      if (error instanceof ApiError) {
        const { code } = extractApiReason(error)
        if (isDriftErrorCode(code)) {
          return { project: null, scanFinishedAt, driftCode: code, failed: false }
        }
        return { project: null, scanFinishedAt, driftCode: null, failed: true }
      }
      throw error
    }
  } catch (error) {
    if (error instanceof ApiError) {
      return { project: null, scanFinishedAt: null, driftCode: null, failed: true }
    }
    throw error
  }
}

export default async function FilesPage({ searchParams }: {
  searchParams: Promise<{ path?: string | string[]; returnTo?: string | string[]; origin?: string | string[] }>
}) {
  const [query, t, tNav, tCommon] = await Promise.all([
    searchParams,
    getTranslations("fileOps"),
    getTranslations("navigationState"),
    getTranslations("common"),
  ])
  const path = typeof query.path === "string" ? query.path : ""
  const { project, scanFinishedAt, driftCode, failed } = path
    ? await findProject(path)
    : { project: null, scanFinishedAt: null, driftCode: null, failed: false }
  const message = failed ? "loadFailed" : path ? "missingProject" : "noProject"
  const backTarget = resolveReturnTarget(query, "/", path ? fileManagerHref(path) : "/files")
  const emptyBackLabel = backTarget.isFallback || backTarget.href === "/" || backTarget.href.startsWith("/?")
    ? t("actions.toProjects")
    : backTarget.href.startsWith("/projects")
      ? tNav("backToProject")
      : tCommon("back")

  return (
    <Container className="flex min-w-0 flex-1 flex-col gap-8 py-8 md:py-12 lg:py-16">
      <h1 className="text-heading-xl">{t("files.title")}</h1>
      {driftCode ? (
        <ProjectDriftBanner
          key={path}
          path={path}
          errorCode={driftCode}
          scanFinishedAt={scanFinishedAt}
          backHref={backTarget.href}
        />
      ) : project ? <FilesPanel key={project.path} project={project} backTarget={backTarget} /> : (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>{t(`files.${message}.title`)}</EmptyTitle>
            <EmptyDescription>{t(`files.${message}.description`)}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <div className="flex flex-wrap items-center justify-center gap-3">
              {failed ? <RetryRefreshButton /> : null}
              <ReturnLink href={backTarget.href} originId={backTarget.originId}>
                {emptyBackLabel}
              </ReturnLink>
            </div>
          </EmptyContent>
        </Empty>
      )}
    </Container>
  )
}
