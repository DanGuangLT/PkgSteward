export const scanPaths = {
  start: "/scans",
  active: "/scans/active",
  latest: "/scans/latest",
  refreshProject: "/scans/refresh-project",
  verify: "/scans/verify",
  job: (id: string): string => `/scans/${encodeURIComponent(id)}`,
  cancel: (id: string): string => `/scans/${encodeURIComponent(id)}/cancel`,
}
