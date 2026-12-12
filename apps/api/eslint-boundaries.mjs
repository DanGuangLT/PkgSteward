// @ts-check

/**
 * Architectural boundary policy for `apps/api/src/`.
 *
 * Enforce:
 * 1. Infrastructure layers (`common`, `config`, `core`, `platform`) never depend on features.
 * 2. Features only import from approved dependencies' public `@/<feature>` entrypoints.
 * 3. Features never import via their own public `@/<feature>` barrel (prevents circular init).
 * 4. Production backend code always uses `@/<path-from-src>` aliases instead of relative imports.
 */

export const INFRA_LAYERS = Object.freeze([
  'common',
  'config',
  'core',
  'platform',
]);

export const FEATURE_MODULES = Object.freeze([
  'disk-usage',
  'file-ops',
  'global-packages',
  'node-runtime',
  'npm-runner',
  'package-managers',
  'plugins',
  'projects',
  'scanner',
  'settings',
]);

/** @type {Readonly<Record<string, readonly string[]>>} */
export const ALLOWED_FEATURE_DEPS = Object.freeze({
  'disk-usage': [],
  settings: [],
  scanner: ['disk-usage'],
  plugins: ['settings'],
  projects: ['scanner', 'disk-usage'],
  'file-ops': ['scanner'],
  'npm-runner': ['scanner'],
  'global-packages': ['scanner'],
  'package-managers': ['scanner'],
  'node-runtime': ['scanner'],
});

export const TEST_IGNORES = Object.freeze([
  '**/*.spec.ts',
  '**/*.test.ts',
  '**/__tests__/**',
  '**/__fixtures__/**',
]);

const RELATIVE_IMPORT_PATTERN = {
  regex: '^\\.{1,2}(/|$)',
  message:
    'Use the @/<path-from-src> alias instead of relative imports in production backend code.',
};

/** @param {string} value */
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** @param {string} pattern */
const toSelectorRegex = (pattern) => `/${pattern.replaceAll('/', '\\/')}/`;

/**
 * @param {readonly { regex: string; message: string }[]} patterns
 */
function buildBoundaryRules(patterns) {
  return {
    'no-restricted-imports': 'off',
    '@typescript-eslint/no-restricted-imports': ['error', { patterns }],
    'no-restricted-syntax': [
      'error',
      ...patterns.flatMap(({ regex, message }) => [
        {
          selector: `ImportExpression[source.value=${toSelectorRegex(regex)}]`,
          message,
        },
        {
          selector: `TSImportType[source.value=${toSelectorRegex(regex)}]`,
          message,
        },
      ]),
    ],
  };
}

export function createBoundaryConfigs() {
  const allFeaturesAlt = FEATURE_MODULES.map(escapeRegex).join('|');
  const testIgnores = [...TEST_IGNORES];

  /** @type {import('eslint').Linter.Config[]} */
  const configs = [
    {
      name: 'pkgsteward/api-root-boundaries',
      files: ['src/*.ts'],
      ignores: testIgnores,
      rules: buildBoundaryRules([
        RELATIVE_IMPORT_PATTERN,
        {
          regex: `^@/(?:${allFeaturesAlt})/.+$`,
          message:
            'Import feature modules through their public @/<feature> entrypoint instead of deep internal paths.',
        },
      ]),
    },
    {
      name: 'pkgsteward/api-infra-boundaries',
      files: INFRA_LAYERS.map((layer) => `src/${layer}/**/*.ts`),
      ignores: testIgnores,
      rules: buildBoundaryRules([
        RELATIVE_IMPORT_PATTERN,
        {
          regex: `^@/(?:${allFeaturesAlt})(?:/.*)?$`,
          message:
            'Infrastructure layers (common, config, core, platform) must not depend on feature modules.',
        },
      ]),
    },
  ];

  for (const feature of FEATURE_MODULES) {
    const allowed = ALLOWED_FEATURE_DEPS[feature] ?? [];
    const disallowed = FEATURE_MODULES.filter(
      (candidate) => candidate !== feature && !allowed.includes(candidate),
    );
    const patterns = [
      RELATIVE_IMPORT_PATTERN,
      {
        regex: `^@/${escapeRegex(feature)}(?:/index)?$`,
        message: `Do not import '${feature}' via its own public barrel '@/${feature}'; import internal files directly to prevent circular dependencies.`,
      },
    ];

    if (allowed.length > 0) {
      const allowedAlt = allowed.map(escapeRegex).join('|');
      patterns.push({
        regex: `^@/(?:${allowedAlt})/.+$`,
        message:
          "Cross-feature deep imports are forbidden. Import from the target feature's public @/<feature> entrypoint instead.",
      });
    }

    if (disallowed.length > 0) {
      const disallowedAlt = disallowed.map(escapeRegex).join('|');
      patterns.push({
        regex: `^@/(?:${disallowedAlt})(?:/.*)?$`,
        message: `Feature '${feature}' is not allowed to depend on that feature module. Communicate via core/events or shared core primitives, or review ALLOWED_FEATURE_DEPS in eslint-boundaries.mjs.`,
      });
    }

    configs.push({
      name: `pkgsteward/api-feature-boundaries/${feature}`,
      files: [`src/${feature}/**/*.ts`],
      ignores: testIgnores,
      rules: buildBoundaryRules(patterns),
    });
  }

  return configs;
}
