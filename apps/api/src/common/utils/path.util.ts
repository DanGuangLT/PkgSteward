import * as path from 'path';

export type PathPlatform = 'win32' | 'posix';

export const toPathPlatform = (
  platform: NodeJS.Platform = process.platform,
): PathPlatform => (platform === 'win32' ? 'win32' : 'posix');

export const pathApi = (platform: PathPlatform): path.PlatformPath =>
  platform === 'win32' ? path.win32 : path.posix;

// Windows: chỉ nhận "X:\..." — từ chối "C:foo" (theo cwd của ổ), "\foo" (theo ổ hiện tại),
// UNC "\\server\share" và device path "\\?\" (ngoài phạm vi ổ cố định).
const WIN32_DRIVE_ABSOLUTE = /^[A-Za-z]:[\\/]/;

export const isFullyQualifiedPath = (
  value: string,
  platform: PathPlatform,
): boolean =>
  platform === 'win32'
    ? WIN32_DRIVE_ABSOLUTE.test(value)
    : value.startsWith('/');

// D10: chặn traversal — có đoạn ".." là từ chối luôn (không client hợp lệ nào gửi).
export const hasTraversalSegment = (value: string): boolean =>
  value.split(/[\\/]+/).some((segment) => segment === '..');

const WIN32_EXTENDED_DRIVE_PREFIX = /^\\\\\?\\([A-Za-z]:)(?:\\|$)/;
const WIN32_ILLEGAL_CHARS = /[<>"|?*]/;
const WIN32_TRAILING_DOT_OR_SPACE = /[. ]$/;
const WIN32_RESERVED_DEVICE_NAME =
  /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

const hasAsciiControlChar = (segment: string): boolean => {
  for (let i = 0; i < segment.length; i += 1) {
    if (segment.charCodeAt(i) <= 0x1f) return true;
  }
  return false;
};

export const stripWin32ExtendedPrefix = (value: string): string =>
  value.replace(
    WIN32_EXTENDED_DRIVE_PREFIX,
    (_match, drive: string) => `${drive}\\`,
  );

export const findWin32InvalidSegmentReason = (value: string): string | null => {
  const afterDrive = value.slice(2);
  if (afterDrive.includes(':')) {
    return 'Alternate Data Stream syntax is not allowed';
  }
  for (const segment of afterDrive.split(/[\\/]+/)) {
    if (!segment) continue;
    if (hasAsciiControlChar(segment) || WIN32_ILLEGAL_CHARS.test(segment)) {
      return 'Path contains illegal Windows filename characters';
    }
    if (segment !== '.' && segment !== '..') {
      if (WIN32_TRAILING_DOT_OR_SPACE.test(segment)) {
        return 'Path segments must not end with trailing dots or spaces';
      }
      if (WIN32_RESERVED_DEVICE_NAME.test(segment)) {
        return 'Path contains a reserved Windows device name';
      }
    }
  }
  return null;
};

/** Dạng để so sánh: resolve (bỏ "." và dấu "\" cuối), Windows thì chữ thường. Input phải tuyệt đối. */
export const toComparable = (
  absolutePath: string,
  platform: PathPlatform,
): string => {
  const resolved = pathApi(platform).resolve(absolutePath);
  return platform === 'win32'
    ? stripWin32ExtendedPrefix(resolved).toLowerCase()
    : resolved;
};

/** Chuẩn hóa khóa đường dẫn Win32 (resolve + lowercase, giữ nguyên tiền tố nếu có). */
export const toWin32PathKey = (value: string): string =>
  path.win32.resolve(value).toLowerCase();

/** true nếu `child` trùng hoặc nằm trong `parent` (cả hai đã qua toComparable). */
export const isSameOrInside = (
  child: string,
  parent: string,
  platform: PathPlatform,
): boolean => {
  if (child === parent) return true;
  const sep = pathApi(platform).sep;
  const prefix = parent.endsWith(sep) ? parent : parent + sep;
  return child.startsWith(prefix);
};
