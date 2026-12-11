import {
  matchesWorkspacePattern,
  parseWorkspacePatterns,
} from '@/core/toolchain/workspace-patterns';

describe('workspace-patterns', () => {
  it('parses package.json workspaces array and { packages } object forms', () => {
    expect(
      parseWorkspacePatterns({ workspaces: ['apps/*', 'packages/**'] }, null),
    ).toEqual(['apps/*', 'packages/**']);
    expect(
      parseWorkspacePatterns(
        { workspaces: { packages: ['apps/*', '!apps/ignored'] } },
        null,
      ),
    ).toEqual(['apps/*', '!apps/ignored']);
  });

  it('parses pnpm-workspace.yaml packages safely and merges with package.json declarations', () => {
    expect(
      parseWorkspacePatterns({}, 'packages:\n  - "apps/*"\n  - "!apps/test"\n'),
    ).toEqual(['apps/*', '!apps/test']);
    expect(
      parseWorkspacePatterns(
        { workspaces: ['tools/*'] },
        'packages:\n  - "apps/*"\n',
      ),
    ).toEqual(['tools/*', 'apps/*']);
  });

  it('fails closed (returns null) on malformed YAML, YAML aliases, or unsafe patterns', () => {
    expect(
      parseWorkspacePatterns({ workspaces: ['../escape'] }, null),
    ).toBeNull();
    expect(
      parseWorkspacePatterns({ workspaces: ['C:\\absolute'] }, null),
    ).toBeNull();
    expect(
      parseWorkspacePatterns({ workspaces: ['/rooted'] }, null),
    ).toBeNull();
    expect(
      parseWorkspacePatterns({ workspaces: ['apps/{a,b}'] }, null),
    ).toBeNull();
    expect(parseWorkspacePatterns({ workspaces: 'apps/*' }, null)).toBeNull();
    expect(
      parseWorkspacePatterns({ workspaces: { other: ['apps/*'] } }, null),
    ).toBeNull();
    expect(
      parseWorkspacePatterns({}, 'base: &a\n  - "apps/*"\npackages: *a\n'),
    ).toBeNull();
    expect(parseWorkspacePatterns({}, '[[invalid yaml')).toBeNull();
  });

  it('matches relative paths across glob wildcards and exclusions', () => {
    const patterns = [
      'apps/*',
      'packages/**',
      '!apps/legacy',
      '!packages/**/fixtures/**',
    ];
    expect(matchesWorkspacePattern('apps/web', patterns)).toBe(true);
    expect(matchesWorkspacePattern('apps\\api', patterns)).toBe(true);
    expect(matchesWorkspacePattern('apps/legacy', patterns)).toBe(false);
    expect(matchesWorkspacePattern('packages/core/utils', patterns)).toBe(true);
    expect(
      matchesWorkspacePattern('packages/core/fixtures/demo', patterns),
    ).toBe(false);
    expect(matchesWorkspacePattern('other/pkg', patterns)).toBe(false);
  });
});
