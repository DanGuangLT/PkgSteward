import {
  findWin32InvalidSegmentReason,
  hasTraversalSegment,
  isFullyQualifiedPath,
  isSameOrInside,
  stripWin32ExtendedPrefix,
  toComparable,
  toPathPlatform,
} from '@/common/utils/path.util';

describe('isFullyQualifiedPath', () => {
  it.each(['C:\\', 'D:\\Coding', 'd:/coding/app'])('win32 accepts %s', (p) =>
    expect(isFullyQualifiedPath(p, 'win32')).toBe(true),
  );
  it.each([
    'projects',
    'C:foo',
    '\\Windows',
    '\\\\server\\share',
    '\\\\?\\C:\\Windows',
    '/home/a',
    '',
  ])('win32 rejects %s', (p) =>
    expect(isFullyQualifiedPath(p, 'win32')).toBe(false),
  );
  it('posix accepts only paths starting with /', () => {
    expect(isFullyQualifiedPath('/home/a', 'posix')).toBe(true);
    expect(isFullyQualifiedPath('home/a', 'posix')).toBe(false);
    expect(isFullyQualifiedPath('D:\\a', 'posix')).toBe(false);
  });
  it('toPathPlatform maps win32 and everything else', () => {
    expect(toPathPlatform('win32')).toBe('win32');
    expect(toPathPlatform('linux')).toBe('posix');
  });
});

describe('hasTraversalSegment', () => {
  it.each(['D:\\a\\..\\b', 'D:/a/../b', '..\\x'])('flags %s', (p) =>
    expect(hasTraversalSegment(p)).toBe(true),
  );
  it.each(['D:\\a\\..b', 'D:\\a\\b..', 'D:\\a\\.\\b'])('allows %s', (p) =>
    expect(hasTraversalSegment(p)).toBe(false),
  );
});

describe('toComparable', () => {
  it('lower-cases and normalises Windows paths', () => {
    expect(toComparable('D:/Scan/App/', 'win32')).toBe('d:\\scan\\app');
    expect(toComparable('D:\\', 'win32')).toBe('d:\\');
  });
  it('strips leading \\\\?\\ only for drive roots on win32 and never strips \\\\?\\UNC\\', () => {
    expect(stripWin32ExtendedPrefix('\\\\?\\C:\\Users\\Alice')).toBe(
      'C:\\Users\\Alice',
    );
    expect(stripWin32ExtendedPrefix('\\\\?\\UNC\\server\\share')).toBe(
      '\\\\?\\UNC\\server\\share',
    );
    expect(toComparable('\\\\?\\C:\\Users\\Alice\\', 'win32')).toBe(
      'c:\\users\\alice',
    );
    expect(toComparable('\\\\?\\D:\\', 'win32')).toBe('d:\\');
    expect(toComparable('\\\\?\\UNC\\Server\\Share', 'win32')).toBe(
      '\\\\?\\unc\\server\\share',
    );
  });
  it('keeps case on POSIX', () =>
    expect(toComparable('/Home/A/', 'posix')).toBe('/Home/A'));
});

describe('findWin32InvalidSegmentReason', () => {
  it.each([
    'D:\\Scan\\app',
    'D:\\Scan\\.\\app',
    'D:\\Scan\\..\\app',
    'D:\\Scan\\console\\file.txt',
    'D:\\Scan\\..b',
    'C:\\',
  ])('returns null for valid path segments in %s', (p) =>
    expect(findWin32InvalidSegmentReason(p)).toBeNull(),
  );

  it.each(['D:\\Scan\\file.txt:stream', 'D:\\Scan\\dir:ads\\file'])(
    'rejects Alternate Data Stream syntax in %s',
    (p) =>
      expect(findWin32InvalidSegmentReason(p)).toBe(
        'Alternate Data Stream syntax is not allowed',
      ),
  );

  it.each([
    'D:\\Scan\\a<b',
    'D:\\Scan\\a>b',
    'D:\\Scan\\a"b',
    'D:\\Scan\\a|b',
    'D:\\Scan\\a?b',
    'D:\\Scan\\a*b',
    'D:\\Scan\\a\x01b',
    'D:\\Scan\\a\x1fb',
  ])('rejects illegal Windows filename characters in %p', (p) =>
    expect(findWin32InvalidSegmentReason(p)).toBe(
      'Path contains illegal Windows filename characters',
    ),
  );

  it.each(['D:\\Scan\\foo.', 'D:\\Scan\\foo ', 'D:\\Scan\\dir.\\file'])(
    'rejects trailing dots or spaces in %p',
    (p) =>
      expect(findWin32InvalidSegmentReason(p)).toBe(
        'Path segments must not end with trailing dots or spaces',
      ),
  );

  it.each([
    'D:\\Scan\\CON',
    'D:\\Scan\\prn',
    'D:\\Scan\\Aux',
    'D:\\Scan\\nul',
    'D:\\Scan\\COM1',
    'D:\\Scan\\lpt9',
    'D:\\Scan\\con.txt',
    'D:\\Scan\\NUL.json',
  ])('rejects reserved Windows device name in %s', (p) =>
    expect(findWin32InvalidSegmentReason(p)).toBe(
      'Path contains a reserved Windows device name',
    ),
  );
});

describe('isSameOrInside', () => {
  it('matches the same folder and its children', () => {
    expect(isSameOrInside('d:\\a', 'd:\\a', 'win32')).toBe(true);
    expect(isSameOrInside('d:\\a\\b', 'd:\\a', 'win32')).toBe(true);
    expect(isSameOrInside('c:\\x', 'c:\\', 'win32')).toBe(true);
  });
  it('does not treat a sibling with a common prefix as inside', () =>
    expect(isSameOrInside('d:\\ab', 'd:\\a', 'win32')).toBe(false));
});
