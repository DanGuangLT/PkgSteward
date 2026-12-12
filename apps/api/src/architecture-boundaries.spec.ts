import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { ESLint, type Linter } from 'eslint';
import tseslint from 'typescript-eslint';

interface IBoundaryPolicyModule {
  INFRA_LAYERS: readonly string[];
  FEATURE_MODULES: readonly string[];
  ALLOWED_FEATURE_DEPS: Readonly<Record<string, readonly string[]>>;
  createBoundaryConfigs: () => Linter.Config[];
}

interface IEslintConfigExport {
  default: Linter.Config[];
}

const API_DIR = resolve(__dirname, '..');
const SRC_DIR = __dirname;
const localRequire = createRequire(__filename);
const loadModule = <T>(id: string): T => localRequire(id) as T;

const boundaryPolicy = loadModule<IBoundaryPolicyModule>(
  resolve(API_DIR, 'eslint-boundaries.mjs'),
);

function createBoundaryLinter(): ESLint {
  return new ESLint({
    cwd: API_DIR,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ['**/*.ts'],
        languageOptions: {
          parser: tseslint.parser,
        },
        plugins: {
          '@typescript-eslint': tseslint.plugin as unknown as ESLint.Plugin,
        },
      },
      ...boundaryPolicy.createBoundaryConfigs(),
    ],
  });
}

async function lintSnippet(
  eslint: ESLint,
  relFilePath: string,
  code: string,
): Promise<Linter.LintMessage[]> {
  const [result] = await eslint.lintText(code, {
    filePath: resolve(API_DIR, relFilePath),
  });
  return result.messages;
}

describe('apps/api architectural boundaries', () => {
  const {
    INFRA_LAYERS,
    FEATURE_MODULES,
    ALLOWED_FEATURE_DEPS,
    createBoundaryConfigs,
  } = boundaryPolicy;

  describe('structural and DAG invariants', () => {
    it('classifies every top-level src directory into INFRA_LAYERS or FEATURE_MODULES without overlap', () => {
      const actualDirs = readdirSync(SRC_DIR, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();

      const infraSet = new Set(INFRA_LAYERS);
      const featureSet = new Set(FEATURE_MODULES);
      const overlap = INFRA_LAYERS.filter((layer) => featureSet.has(layer));
      expect(overlap).toEqual([]);
      expect(infraSet.size).toBe(INFRA_LAYERS.length);
      expect(featureSet.size).toBe(FEATURE_MODULES.length);

      const configuredDirs = [...INFRA_LAYERS, ...FEATURE_MODULES].sort();
      expect(configuredDirs).toEqual(actualDirs);
    });

    it('provides an explicit public index.ts entrypoint for every feature module', () => {
      for (const feature of FEATURE_MODULES) {
        const entrypoint = resolve(SRC_DIR, feature, 'index.ts');
        expect(existsSync(entrypoint)).toBe(true);
      }
    });

    it('defines ALLOWED_FEATURE_DEPS with exact feature keys and an acyclic DAG', () => {
      const featureSet = new Set(FEATURE_MODULES);
      expect(Object.keys(ALLOWED_FEATURE_DEPS).sort()).toEqual(
        [...FEATURE_MODULES].sort(),
      );

      for (const [feature, deps] of Object.entries(ALLOWED_FEATURE_DEPS)) {
        for (const dep of deps) {
          expect(dep).not.toBe(feature);
          expect(featureSet.has(dep)).toBe(true);
        }
      }

      const state = new Map<string, 'visiting' | 'visited'>();
      const visit = (node: string) => {
        const current = state.get(node);
        if (current === 'visiting') {
          throw new Error(`Cycle detected involving feature '${node}'`);
        }
        if (current === 'visited') return;
        state.set(node, 'visiting');
        for (const dep of ALLOWED_FEATURE_DEPS[node] ?? []) {
          visit(dep);
        }
        state.set(node, 'visited');
      };

      for (const feature of FEATURE_MODULES) {
        visit(feature);
      }
    });

    it('wires createBoundaryConfigs into eslint.config.mjs', () => {
      const configExport = loadModule<IEslintConfigExport>(
        resolve(API_DIR, 'eslint.config.mjs'),
      );
      const configs = Array.isArray(configExport.default)
        ? configExport.default
        : [];
      const expectedCount = createBoundaryConfigs().length;
      expect(expectedCount).toBe(2 + FEATURE_MODULES.length);

      const hasCoreRule = configs.some(
        (cfg) =>
          Array.isArray(cfg.files) &&
          cfg.files.includes('src/core/**/*.ts') &&
          Boolean(cfg.rules?.['@typescript-eslint/no-restricted-imports']),
      );
      const hasSettingsRule = configs.some(
        (cfg) =>
          Array.isArray(cfg.files) &&
          cfg.files.includes('src/settings/**/*.ts') &&
          Boolean(cfg.rules?.['@typescript-eslint/no-restricted-imports']),
      );

      expect(hasCoreRule).toBe(true);
      expect(hasSettingsRule).toBe(true);
    });
  });

  describe('ESLint boundary rule enforcement', () => {
    const eslint = createBoundaryLinter();

    it.each([
      {
        label: 'infra -> feature (@/scanner) in core',
        file: 'src/core/probe.ts',
        code: "import { ScannerService } from '@/scanner';",
      },
      {
        label: 'infra -> feature deep (@/scanner/scanner.service) in core',
        file: 'src/core/probe.ts',
        code: "import { ScannerService } from '@/scanner/scanner.service';",
      },
      {
        label: 'infra -> feature (@/settings) in config',
        file: 'src/config/probe.ts',
        code: "import { SettingsService } from '@/settings';",
      },
      {
        label: 'infra -> feature (@/npm-runner) in platform',
        file: 'src/platform/probe.ts',
        code: "import { NpmRunnerModule } from '@/npm-runner';",
      },
      {
        label: 'infra -> feature (@/plugins) in common',
        file: 'src/common/probe.ts',
        code: "import { PluginsModule } from '@/plugins';",
      },
      {
        label:
          'cross-feature deep import in projects (@/scanner/scanner.service)',
        file: 'src/projects/probe.ts',
        code: "import { ScannerService } from '@/scanner/scanner.service';",
      },
      {
        label:
          'cross-feature deep import in file-ops (@/scanner/discovery/project-metadata)',
        file: 'src/file-ops/probe.ts',
        code: "import { inspectScanDirectory } from '@/scanner/discovery/project-metadata';",
      },
      {
        label:
          'cross-feature deep type import in file-ops (@/scanner/interfaces/scanner.types)',
        file: 'src/file-ops/probe.ts',
        code: "import type { IStoredScanResult } from '@/scanner/interfaces/scanner.types';",
      },
      {
        label:
          'cross-feature deep explicit /index import in file-ops (@/scanner/index)',
        file: 'src/file-ops/probe.ts',
        code: "import type { IStoredScanResult } from '@/scanner/index';",
      },
      {
        label:
          'cross-feature deep import in plugins (@/settings/settings.service)',
        file: 'src/plugins/probe.ts',
        code: "import { SettingsService } from '@/settings/settings.service';",
      },
      {
        label:
          'cross-feature deep import in scanner (@/disk-usage/cache/disk-usage-cache)',
        file: 'src/scanner/probe.ts',
        code: "import { DiskUsageCache } from '@/disk-usage/cache/disk-usage-cache';",
      },
      {
        label: 'disallowed feature edge settings -> plugins',
        file: 'src/settings/probe.ts',
        code: "import { PluginsModule } from '@/plugins';",
      },
      {
        label: 'disallowed feature edge disk-usage -> scanner',
        file: 'src/disk-usage/probe.ts',
        code: "import { ScannerService } from '@/scanner';",
      },
      {
        label: 'disallowed feature edge file-ops -> disk-usage',
        file: 'src/file-ops/probe.ts',
        code: "import { DiskUsageService } from '@/disk-usage';",
      },
      {
        label: 'disallowed feature edge npm-runner -> projects',
        file: 'src/npm-runner/probe.ts',
        code: "import { ProjectsModule } from '@/projects';",
      },
      {
        label: 'root deep feature import in src/app.module.ts',
        file: 'src/app.module.ts',
        code: "import { ScannerModule } from '@/scanner/scanner.module';",
      },
      {
        label: 'self-barrel import @/scanner inside scanner',
        file: 'src/scanner/probe.ts',
        code: "import { ScannerService } from '@/scanner';",
      },
      {
        label: 'self-barrel import @/scanner/index inside scanner',
        file: 'src/scanner/probe.ts',
        code: "import { ScannerService } from '@/scanner/index';",
      },
      {
        label: 'relative same-dir import in production',
        file: 'src/projects/probe.ts',
        code: "import { ProjectsModule } from './projects.module';",
      },
      {
        label: 'relative parent-dir import in production',
        file: 'src/projects/probe.ts',
        code: "import { ScannerService } from '../scanner';",
      },
      {
        label: 'dynamic import() deep cross-feature bypass in file-ops',
        file: 'src/file-ops/probe.ts',
        code: "export const load = () => import('@/scanner/scanner.service');",
      },
      {
        label: 'TSImportType import().T deep cross-feature bypass in file-ops',
        file: 'src/file-ops/probe.ts',
        code: "export type X = import('@/scanner/interfaces/scanner.types').IScanResult;",
      },
      {
        label: 'dynamic import() infra -> feature bypass in core',
        file: 'src/core/probe.ts',
        code: "export const load = () => import('@/settings');",
      },
    ])('rejects $label', async ({ file, code }) => {
      const messages = await lintSnippet(eslint, file, code);
      expect(messages.length).toBeGreaterThan(0);
    });

    it.each([
      {
        label:
          'allowed public entrypoints in projects (@/scanner and @/disk-usage)',
        file: 'src/projects/projects.module.ts',
        code: [
          "import { ScannerModule, ScannerService } from '@/scanner';",
          "import { DiskUsageModule, DiskUsageService } from '@/disk-usage';",
          'export { ScannerModule, ScannerService, DiskUsageModule, DiskUsageService };',
        ].join('\n'),
      },
      {
        label: 'allowed public entrypoint in plugins (@/settings)',
        file: 'src/plugins/plugins.service.ts',
        code: "import { PLUGIN_SETTINGS_STORE, type IPluginSettingsStore } from '@/settings';\nexport type Store = IPluginSettingsStore;\nexport { PLUGIN_SETTINGS_STORE };",
      },
      {
        label: 'allowed public entrypoint in file-ops (@/scanner)',
        file: 'src/file-ops/assessment/file-ops-risk.ts',
        code: "import { inspectScanDirectory, type IScanFs } from '@/scanner';\nexport type Fs = IScanFs;\nexport { inspectScanDirectory };",
      },
      {
        label:
          'root composition importing feature public entrypoint (@/plugins)',
        file: 'src/app.module.ts',
        code: "import { PluginsModule } from '@/plugins';\nexport { PluginsModule };",
      },
      {
        label: 'same-feature internal import in scanner',
        file: 'src/scanner/scanner.service.ts',
        code: "import { ScannerCache } from '@/scanner/cache/scanner-cache';\nexport { ScannerCache };",
      },
      {
        label: 'same-feature barrel re-export in scanner/index.ts',
        file: 'src/scanner/index.ts',
        code: "export { ScannerModule } from '@/scanner/scanner.module';",
      },
      {
        label: 'infra -> infra import (core -> common)',
        file: 'src/core/probe.ts',
        code: "import { AppException } from '@/common/exceptions/app.exception';\nexport { AppException };",
      },
      {
        label: 'feature -> infra import (settings -> core)',
        file: 'src/settings/probe.ts',
        code: "import { PluginCatalogRegistry } from '@/core/plugins/plugin-catalog.registry';\nexport { PluginCatalogRegistry };",
      },
      {
        label: 'test exemption in infra integration spec',
        file: 'src/core/events/mutation-gate-events.integration.spec.ts',
        code: "import { ScannerService } from '@/scanner/scanner.service';\nexport { ScannerService };",
      },
      {
        label: 'test exemption in feature spec',
        file: 'src/file-ops/file-ops.module.spec.ts',
        code: "import { DiskUsageModule } from '@/disk-usage/disk-usage.module';\nexport { DiskUsageModule };",
      },
      {
        label: 'fixture exemption in __fixtures__',
        file: 'src/package-managers/__fixtures__/pm-io.fixture.ts',
        code: "import { root } from '@/npm-runner/__fixtures__/runner-test.fixture';\nexport { root };",
      },
      {
        label: 'test exemption for relative import in root spec',
        file: 'src/app.controller.spec.ts',
        code: "import { AppController } from './app.controller';\nexport { AppController };",
      },
    ])('allows $label', async ({ file, code }) => {
      const messages = await lintSnippet(eslint, file, code);
      expect(messages).toEqual([]);
    });
  });
});
