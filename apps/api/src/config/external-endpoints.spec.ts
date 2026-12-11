import {
  EXTERNAL_ENDPOINTS,
  isAllowedAdvisoryHost,
  isPublicNpmAuthKey,
  isPublicNpmRegistryUrl,
  isPublicYarnAuthKey,
  isPublicYarnRegistryUrl,
  loadDefaultExternalEndpoints,
  resolveExternalEndpoints,
} from '@/config/external-endpoints';

describe('external-endpoints', () => {
  it('loads valid frozen defaults from external-endpoints.json', () => {
    const defaults = loadDefaultExternalEndpoints();
    expect(defaults.npmRegistryOrigin).toBe('https://registry.npmjs.org');
    expect(defaults.yarnRegistryOrigin).toBe('https://registry.yarnpkg.com');
    expect(defaults.githubCodeloadOrigin).toBe('https://codeload.github.com');
    expect(defaults.advisoryAllowedHosts).toEqual([
      'github.com',
      'www.npmjs.com',
    ]);
    expect(Object.isFrozen(EXTERNAL_ENDPOINTS)).toBe(true);
    expect(EXTERNAL_ENDPOINTS.npmRegistryAuthPrefix).toBe(
      '//registry.npmjs.org/:',
    );
    expect(EXTERNAL_ENDPOINTS.yarnRegistryAuthPrefix).toBe(
      '//registry.yarnpkg.com/:',
    );
  });

  it('supports optional env overrides while deriving hosts and auth prefixes', () => {
    const resolved = resolveExternalEndpoints({
      NPM_REGISTRY_URL: 'https://npm.corp.example/',
      YARN_REGISTRY_URL: 'https://yarn.corp.example:8443',
      GITHUB_CODELOAD_URL: 'https://codeload.mirror.example',
      ADVISORY_ALLOWED_HOSTS: 'GitHub.Enterprise.Example, npm.corp.example ',
    });
    expect(resolved.npmRegistryOrigin).toBe('https://npm.corp.example');
    expect(resolved.npmRegistryHost).toBe('npm.corp.example');
    expect(resolved.npmRegistryAuthPrefix).toBe('//npm.corp.example/:');
    expect(resolved.yarnRegistryOrigin).toBe('https://yarn.corp.example:8443');
    expect(resolved.yarnRegistryAuthPrefix).toBe('//yarn.corp.example:8443/:');
    expect(resolved.githubCodeloadOrigin).toBe(
      'https://codeload.mirror.example',
    );
    expect(resolved.advisoryAllowedHosts).toEqual([
      'github.enterprise.example',
      'npm.corp.example',
    ]);
  });

  it('ignores blank env overrides and falls back to JSON defaults', () => {
    const resolved = resolveExternalEndpoints({
      NPM_REGISTRY_URL: '   ',
      YARN_REGISTRY_URL: '',
      GITHUB_CODELOAD_URL: undefined,
      ADVISORY_ALLOWED_HOSTS: ' ',
    });
    expect(resolved.npmRegistryOrigin).toBe(
      EXTERNAL_ENDPOINTS.npmRegistryOrigin,
    );
    expect(resolved.advisoryAllowedHosts).toEqual(
      EXTERNAL_ENDPOINTS.advisoryAllowedHosts,
    );
  });

  it.each([
    ['non-https protocol', { NPM_REGISTRY_URL: 'http://registry.npmjs.org' }],
    [
      'embedded credentials',
      { NPM_REGISTRY_URL: 'https://user:pass@registry.npmjs.org' },
    ],
    [
      'non-root path',
      { NPM_REGISTRY_URL: 'https://registry.npmjs.org/subpath' },
    ],
    [
      'query string',
      { YARN_REGISTRY_URL: 'https://registry.yarnpkg.com?foo=1' },
    ],
    ['invalid url', { GITHUB_CODELOAD_URL: 'not-a-url' }],
    ['invalid advisory host', { ADVISORY_ALLOWED_HOSTS: 'github.com/evil' }],
  ])('rejects invalid override (%s)', (_label, env) => {
    expect(() => resolveExternalEndpoints(env)).toThrow(/Invalid/i);
  });

  it('matches public registry URLs, auth keys, and advisory hosts accurately', () => {
    expect(isPublicNpmRegistryUrl('https://registry.npmjs.org')).toBe(true);
    expect(isPublicNpmRegistryUrl('https://registry.npmjs.org/')).toBe(true);
    expect(isPublicNpmRegistryUrl('https://evil.example')).toBe(false);
    expect(isPublicYarnRegistryUrl('https://registry.yarnpkg.com/')).toBe(true);
    expect(isPublicNpmAuthKey('//registry.npmjs.org/:_authToken')).toBe(true);
    expect(isPublicNpmAuthKey('//private.example/:_authToken')).toBe(false);
    expect(isPublicYarnAuthKey('//registry.yarnpkg.com/:_authToken')).toBe(
      true,
    );
    expect(isAllowedAdvisoryHost('github.com')).toBe(true);
    expect(isAllowedAdvisoryHost('www.npmjs.com')).toBe(true);
    expect(isAllowedAdvisoryHost('evil.example')).toBe(false);
  });
});
