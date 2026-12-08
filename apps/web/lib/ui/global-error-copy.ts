export interface GlobalErrorCopy {
  lang: "vi" | "en"
  title: string
  description: string
  retryLabel: string
  goHomeLabel: string
}

const VI_COPY: GlobalErrorCopy = {
  lang: "vi",
  title: "Ứng dụng gặp sự cố hiển thị",
  description:
    "Đã xảy ra lỗi không mong muốn ở lớp giao diện gốc. Bạn có thể thử tải lại trang hoặc quay về danh sách dự án.",
  retryLabel: "Thử lại",
  goHomeLabel: "Về danh sách dự án",
}

const EN_COPY: GlobalErrorCopy = {
  lang: "en",
  title: "Something went wrong",
  description:
    "An unexpected rendering error occurred at the root application boundary. You can retry loading or return to the projects list.",
  retryLabel: "Try again",
  goHomeLabel: "Back to Projects",
}

function readCookieLocale(cookieSource: string | null | undefined): "vi" | "en" {
  if (!cookieSource) return "vi"
  for (const part of cookieSource.split(";")) {
    const trimmed = part.trim()
    if (!trimmed.startsWith("NEXT_LOCALE=")) continue
    const val = trimmed.slice("NEXT_LOCALE=".length).trim()
    if (val === "en") return "en"
    if (val === "vi") return "vi"
  }
  return "vi"
}

/** Resolves localized root boundary copy from NEXT_LOCALE without depending on NextIntlClientProvider. */
export function resolveGlobalErrorCopy(cookieSource: string | null | undefined): GlobalErrorCopy {
  return readCookieLocale(cookieSource) === "en" ? EN_COPY : VI_COPY
}
