import 'reflect-metadata';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import path, { join } from 'path';
import {
  loadAppConfig,
  mergeConfigSources,
  readRawSettingsOverrides,
  readSettingsFile,
  STARTUP_CORRUPT_SETTINGS_BACKUP_KEY,
} from '@/config/config-loader';
import {
  findPackageRoot,
  findSourceCheckoutDir,
} from '@/core/app-paths/app-paths.util';

describe('mergeConfigSources', () => {
  it('applies CLI over settings.json over env', () => {
    expect(
      mergeConfigSources({
        env: { A: 'env', B: 'env', C: 'env' },
        settings: { B: 'settings', C: 'settings' },
        cli: { C: 'cli' },
      }),
    ).toEqual({ A: 'env', B: 'settings', C: 'cli' });
  });
  it('never lets an undefined value erase a lower source', () => {
    expect(
      mergeConfigSources({
        env: { A: 'env' },
        settings: { A: undefined },
        cli: {},
      }),
    ).toEqual({ A: 'env' });
  });
});

describe('readSettingsFile', () => {
  const file = 'C:\\data\\settings.json';
  const from = (content: string) => () => content;

  it('returns {} when the file does not exist', () => {
    const missing = () => {
      throw Object.assign(new Error('nope'), { code: 'ENOENT' });
    };
    expect(readSettingsFile(file, missing)).toEqual({});
  });
  it('reads a flat JSON object', () =>
    expect(
      readSettingsFile(file, from('{"MAX_SCAN_DEPTH": 3, "HOST": "::1"}')),
    ).toEqual({
      MAX_SCAN_DEPTH: 3,
      HOST: '::1',
    }));
  it('accepts a UTF-8 BOM (Notepad)', () =>
    expect(readSettingsFile(file, from('\uFEFF{"PORT": 25000}'))).toEqual({
      PORT: 25000,
    }));
  it.each([
    ['{oops', /Invalid JSON in settings file C:\\data\\settings\.json/],
    ['[1]', /must contain a flat JSON object/],
    ['null', /must contain a flat JSON object/],
    ['{"PORT": {"x": 1}}', /"PORT" must be a string, number or boolean/],
    ['{"SCAN_ROOT_PATH": "D:\\\\x"}', /unknown key "SCAN_ROOT_PATH"/],
    [
      '{"PKGSTEWARD_DATA_DIR": "D:\\\\x"}',
      /PKGSTEWARD_DATA_DIR cannot be set in settings\.json/,
    ],
  ])('rejects %s and names the file', (content, message) =>
    expect(() => readSettingsFile(file, from(content))).toThrow(message),
  );
  it('reports unreadable files with their path', () => {
    const denied = () => {
      throw Object.assign(new Error('EACCES: permission denied'), {
        code: 'EACCES',
      });
    };
    expect(() => readSettingsFile(file, denied)).toThrow(
      /Cannot read settings file C:\\data\\settings\.json/,
    );
  });
});

describe('loadAppConfig', () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'pkgsteward-config-'));
  });
  afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

  const writeSettings = (content: object | string) =>
    writeFileSync(
      join(dataDir, 'settings.json'),
      typeof content === 'string' ? content : JSON.stringify(content),
    );

  it('fills defaults when no source sets a value', () => {
    const config = loadAppConfig({ env: { PKGSTEWARD_DATA_DIR: dataDir } });
    expect(config.SCAN_TIMEOUT_MS).toBeUndefined();
    expect(config.NPM_COMMAND_TIMEOUT_MS).toBeUndefined();
    expect(config.SCAN_ROOT_PATHS).toBe('*');
  });
  it.each(['', '  '])(
    'lets a blank settings.json timeout %p remove an env time limit',
    (timeout) => {
      writeSettings({ SCAN_TIMEOUT_MS: timeout });
      const config = loadAppConfig({
        env: { PKGSTEWARD_DATA_DIR: dataDir, SCAN_TIMEOUT_MS: '1000' },
      });
      expect(config.SCAN_TIMEOUT_MS).toBeUndefined();
    },
  );
  it('accepts a numeric timeout from settings.json', () => {
    writeSettings({ SCAN_TIMEOUT_MS: 1000 });
    const config = loadAppConfig({ env: { PKGSTEWARD_DATA_DIR: dataDir } });
    expect(config.SCAN_TIMEOUT_MS).toBe(1000);
  });
  it.each(['', '  '])(
    'lets a blank settings.json command timeout %p remove an env time limit',
    (timeout) => {
      writeSettings({ NPM_COMMAND_TIMEOUT_MS: timeout });
      const config = loadAppConfig({
        env: { PKGSTEWARD_DATA_DIR: dataDir, NPM_COMMAND_TIMEOUT_MS: '1000' },
      });
      expect(config.NPM_COMMAND_TIMEOUT_MS).toBeUndefined();
    },
  );
  it('accepts a numeric command timeout from settings.json', () => {
    writeSettings({ NPM_COMMAND_TIMEOUT_MS: 1000 });
    const config = loadAppConfig({ env: { PKGSTEWARD_DATA_DIR: dataDir } });
    expect(config.NPM_COMMAND_TIMEOUT_MS).toBe(1000);
  });
  it('lets settings.json override env', () => {
    writeSettings({ MAX_SCAN_DEPTH: 3, PORT: 25000 });
    const config = loadAppConfig({
      env: { PKGSTEWARD_DATA_DIR: dataDir, MAX_SCAN_DEPTH: '7' },
    });
    expect(config.MAX_SCAN_DEPTH).toBe(3);
    expect(config.PORT).toBe(25000);
  });
  it('lets CLI override settings.json', () => {
    writeSettings({ MAX_SCAN_DEPTH: 3 });
    const config = loadAppConfig({
      env: { PKGSTEWARD_DATA_DIR: dataDir },
      cli: { MAX_SCAN_DEPTH: 5 },
    });
    expect(config.MAX_SCAN_DEPTH).toBe(5);
  });
  it('quarantines corrupt settings.json to .corrupt.<ts>.bak and continues boot with defaults/env', () => {
    writeSettings('{oops');
    const config = loadAppConfig({
      env: { PKGSTEWARD_DATA_DIR: dataDir, MAX_SCAN_DEPTH: '5' },
      now: () => 1733550000000,
    }) as unknown as Record<string, unknown>;
    const expectedBackup = join(
      dataDir,
      'settings.json.corrupt.1733550000000.bak',
    );
    expect(existsSync(join(dataDir, 'settings.json'))).toBe(false);
    expect(existsSync(expectedBackup)).toBe(true);
    expect(readFileSync(expectedBackup, 'utf8')).toBe('{oops');
    expect(config.MAX_SCAN_DEPTH).toBe(5);
    expect(config[STARTUP_CORRUPT_SETTINGS_BACKUP_KEY]).toBe(expectedBackup);
  });
  it('quarantines invalid settings.json values while still rejecting invalid env values', () => {
    writeSettings({ MAX_SCAN_DEPTH: -1 });
    const config = loadAppConfig({
      env: { PKGSTEWARD_DATA_DIR: dataDir, MAX_SCAN_DEPTH: '4' },
      now: () => 1733550001234,
    }) as unknown as Record<string, unknown>;
    const expectedBackup = join(
      dataDir,
      'settings.json.corrupt.1733550001234.bak',
    );
    expect(existsSync(expectedBackup)).toBe(true);
    expect(config.MAX_SCAN_DEPTH).toBe(4);
    expect(config[STARTUP_CORRUPT_SETTINGS_BACKUP_KEY]).toBe(expectedBackup);

    // Valid settings.json must NOT be quarantined when env itself is invalid
    writeSettings({ MAX_SCAN_DEPTH: 3 });
    expect(() =>
      loadAppConfig({
        env: { PKGSTEWARD_DATA_DIR: dataDir, PORT: 'not-a-port' },
        now: () => 1733550009999,
      }),
    ).toThrow(/PORT/);
    expect(existsSync(join(dataDir, 'settings.json'))).toBe(true);
    expect(
      existsSync(join(dataDir, 'settings.json.corrupt.1733550009999.bak')),
    ).toBe(false);
  });
  it('reads settings.json from %LOCALAPPDATA%\\PkgSteward when no override is set', () => {
    const readFile = jest.fn(() => {
      throw Object.assign(new Error('nope'), { code: 'ENOENT' });
    });
    loadAppConfig({
      env: { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' },
      projectDir: null,
      platform: 'win32',
      homeDir: 'C:\\Users\\a',
      readFile,
    });
    expect(readFile).toHaveBeenCalledWith(
      'C:\\Users\\a\\AppData\\Local\\PkgSteward\\settings.json',
    );
  });

  describe('PKGSTEWARD_DATA_DIR resolution', () => {
    const projectDir = 'D:\\Coding\\PkgSteward';
    const enoent = () =>
      jest.fn(() => {
        throw Object.assign(new Error('nope'), { code: 'ENOENT' });
      });
    const winOptions = { platform: 'win32' as const, homeDir: 'C:\\Users\\a' };

    it('resolves a relative PKGSTEWARD_DATA_DIR against the project folder', () => {
      const readFile = enoent();
      const config = loadAppConfig({
        env: { PKGSTEWARD_DATA_DIR: '../PkgStewardLog' },
        projectDir,
        readFile,
        ...winOptions,
      });
      expect(readFile).toHaveBeenCalledWith(
        'D:\\Coding\\PkgStewardLog\\settings.json',
      );
      expect(config.PKGSTEWARD_DATA_DIR).toBe('D:\\Coding\\PkgStewardLog');
    });
    it.each([undefined, '', '   '])(
      'defaults %p to a PkgStewardLog folder inside the project folder',
      (value) => {
        const readFile = enoent();
        const config = loadAppConfig({
          env: value === undefined ? {} : { PKGSTEWARD_DATA_DIR: value },
          projectDir,
          readFile,
          ...winOptions,
        });
        expect(readFile).toHaveBeenCalledWith(
          'D:\\Coding\\PkgSteward\\PkgStewardLog\\settings.json',
        );
        expect(config.PKGSTEWARD_DATA_DIR).toBe(
          'D:\\Coding\\PkgSteward\\PkgStewardLog',
        );
      },
    );
    it('keeps an absolute PKGSTEWARD_DATA_DIR', () => {
      const config = loadAppConfig({
        env: { PKGSTEWARD_DATA_DIR: 'E:\\pkg-data' },
        projectDir,
        readFile: enoent(),
        ...winOptions,
      });
      expect(config.PKGSTEWARD_DATA_DIR).toBe('E:\\pkg-data');
    });
    it.each(['C:data', '\\data', '/data', '\\\\server\\share'])(
      'rejects %s before touching the disk',
      (value) => {
        const readFile = jest.fn();
        expect(() =>
          loadAppConfig({
            env: { PKGSTEWARD_DATA_DIR: value },
            projectDir,
            readFile,
            ...winOptions,
          }),
        ).toThrow(
          /must be an absolute path .* or a path relative to the project folder/,
        );
        expect(readFile).not.toHaveBeenCalled();
      },
    );
    it('rejects a relative PKGSTEWARD_DATA_DIR when there is no project folder', () => {
      const readFile = jest.fn();
      expect(() =>
        loadAppConfig({
          env: { PKGSTEWARD_DATA_DIR: 'logs' },
          projectDir: null,
          readFile,
          ...winOptions,
        }),
      ).toThrow(/no project folder/);
      expect(readFile).not.toHaveBeenCalled();
    });
    it('derives the project folder from the backend package location, not the cwd', () => {
      const base = findSourceCheckoutDir(findPackageRoot(__dirname));
      expect(base).not.toBeNull();
      const readFile = enoent();
      loadAppConfig({ env: { PKGSTEWARD_DATA_DIR: 'x-data' }, readFile });
      expect(readFile).toHaveBeenCalledWith(
        path.join(path.resolve(base as string, 'x-data'), 'settings.json'),
      );
    });

    it('uses CLI PKGSTEWARD_DATA_DIR over env PKGSTEWARD_DATA_DIR', () => {
      const config = loadAppConfig({
        env: { PKGSTEWARD_DATA_DIR: 'E:\\env-data' },
        cli: { PKGSTEWARD_DATA_DIR: 'E:\\cli-data' },
        projectDir,
        readFile: enoent(),
        ...winOptions,
      });
      expect(config.PKGSTEWARD_DATA_DIR).toBe('E:\\cli-data');
    });

    it('resolves portable mode via PORTABLE_EXECUTABLE_DIR and portable.flag when outside a checkout', () => {
      const envPortable = loadAppConfig({
        env: { PORTABLE_EXECUTABLE_DIR: 'F:\\PortableApp' },
        projectDir: null,
        appInstallDir: 'C:\\Program Files\\PkgSteward',
        appRootDir: 'C:\\Program Files\\PkgSteward',
        exists: () => false,
        readFile: enoent(),
        ...winOptions,
      });
      expect(envPortable.PKGSTEWARD_DATA_DIR).toBe(
        'F:\\PortableApp\\PkgStewardLog',
      );

      const flagPortable = loadAppConfig({
        env: {},
        projectDir: null,
        appInstallDir: 'E:\\USB\\PkgSteward',
        appRootDir: 'E:\\USB\\PkgSteward',
        exists: (p) => p === 'E:\\USB\\PkgSteward\\portable.flag',
        readFile: enoent(),
        ...winOptions,
      });
      expect(flagPortable.PKGSTEWARD_DATA_DIR).toBe(
        'E:\\USB\\PkgSteward\\PkgStewardLog',
      );
    });

    it('fails closed on invalid PORTABLE_EXECUTABLE_DIR', () => {
      expect(() =>
        loadAppConfig({
          env: { PORTABLE_EXECUTABLE_DIR: 'relative\\dir' },
          projectDir: null,
          readFile: enoent(),
          ...winOptions,
        }),
      ).toThrow(/PORTABLE_EXECUTABLE_DIR/);
    });

    it('uses OS user data directories across Windows APPDATA, macOS, and Linux XDG_DATA_HOME in Tier 3', () => {
      const winAppData = loadAppConfig({
        env: { APPDATA: 'C:\\Users\\a\\AppData\\Roaming' },
        projectDir: null,
        appInstallDir: 'C:\\Program Files\\PkgSteward',
        appRootDir: 'C:\\Program Files\\PkgSteward',
        exists: () => false,
        readFile: enoent(),
        ...winOptions,
      });
      expect(winAppData.PKGSTEWARD_DATA_DIR).toBe(
        'C:\\Users\\a\\AppData\\Roaming\\PkgSteward',
      );

      const mac = loadAppConfig({
        env: {},
        projectDir: null,
        appInstallDir: '/Applications/PkgSteward',
        appRootDir: '/Applications/PkgSteward',
        exists: () => false,
        readFile: enoent(),
        platform: 'darwin',
        homeDir: '/Users/a',
      });
      expect(mac.PKGSTEWARD_DATA_DIR).toBe(
        '/Users/a/Library/Application Support/PkgSteward',
      );

      const linuxXdg = loadAppConfig({
        env: { XDG_DATA_HOME: '/custom/xdg' },
        projectDir: null,
        appInstallDir: '/opt/pkgsteward',
        appRootDir: '/opt/pkgsteward',
        exists: () => false,
        readFile: enoent(),
        platform: 'linux',
        homeDir: '/home/a',
      });
      expect(linuxXdg.PKGSTEWARD_DATA_DIR).toBe('/custom/xdg/PkgSteward');
    });
  });

  describe('structured v1 settings.json', () => {
    it('loads structured v1 runtime/server overrides above env while leaving unset fields to env', () => {
      const scanRoot = join(dataDir, 'work');
      writeSettings({
        schemaVersion: 1,
        runtime: {
          maxScanDepth: 4,
          scanTimeoutMs: null,
        },
        appearance: {
          themePreset: 'ocean',
          fontScale: 105,
        },
      });
      const config = loadAppConfig({
        env: {
          PKGSTEWARD_DATA_DIR: dataDir,
          SCAN_ROOT_PATHS: scanRoot,
          MAX_SCAN_DEPTH: '9',
          SCAN_TIMEOUT_MS: '5000',
        },
      });
      expect(config.SCAN_ROOT_PATHS).toBe(scanRoot);
      expect(config.MAX_SCAN_DEPTH).toBe(4);
      expect(config.SCAN_TIMEOUT_MS).toBeUndefined();
    });

    it('rejects unknown nested keys and prototype pollution in structured v1 files and quarantines on loadAppConfig', () => {
      const settingsPath = join(dataDir, 'settings.json');
      writeSettings('{"schemaVersion":1,"appearance":{"badKey":true}}');
      expect(() => readSettingsFile(settingsPath)).toThrow(
        /unknown key "badKey"/,
      );
      const c1 = loadAppConfig({
        env: { PKGSTEWARD_DATA_DIR: dataDir },
        now: () => 1733550002001,
      }) as unknown as Record<string, unknown>;
      expect(
        existsSync(join(dataDir, 'settings.json.corrupt.1733550002001.bak')),
      ).toBe(true);
      expect(c1[STARTUP_CORRUPT_SETTINGS_BACKUP_KEY]).toBe(
        join(dataDir, 'settings.json.corrupt.1733550002001.bak'),
      );

      writeSettings('{"schemaVersion":1,"__proto__":{"polluted":true}}');
      expect(() => readSettingsFile(settingsPath)).toThrow(
        /forbidden key "__proto__"/,
      );
      const c2 = loadAppConfig({
        env: { PKGSTEWARD_DATA_DIR: dataDir },
        now: () => 1733550002002,
      }) as unknown as Record<string, unknown>;
      expect(
        existsSync(join(dataDir, 'settings.json.corrupt.1733550002002.bak')),
      ).toBe(true);
      expect(c2[STARTUP_CORRUPT_SETTINGS_BACKUP_KEY]).toBe(
        join(dataDir, 'settings.json.corrupt.1733550002002.bak'),
      );
    });

    it('normalizes both legacy flat and structured v1 files via readRawSettingsOverrides', () => {
      writeSettings('\uFEFF{"MAX_SCAN_DEPTH": 3, "PORT": 24690}');
      expect(
        readRawSettingsOverrides(
          join(dataDir, 'settings.json'),
          undefined,
          'win32',
        ),
      ).toEqual({
        schemaVersion: 1,
        runtime: { maxScanDepth: 3 },
        server: { port: 24690 },
      });
    });
  });
});
