import { createReadStream, type Stats } from 'node:fs';
import * as fs from 'node:fs/promises';
import type { Readable } from 'node:stream';

export const SETTINGS_FS = Symbol('SETTINGS_FS');

/** Filesystem and stream port for persisted settings and plugin assets. */
export interface ISettingsFs {
  readFile(filePath: string): Promise<string>;
  writeFile(filePath: string, content: string): Promise<void>;
  mkdir(dirPath: string): Promise<void>;
  rename(oldPath: string, newPath: string): Promise<void>;
  unlink(filePath: string): Promise<void>;
  lstat(targetPath: string): Promise<Pick<Stats, 'isSymbolicLink'>>;
  realpath(targetPath: string): Promise<string>;
  createReadStream(filePath: string): Readable;
}

/** Creates the default Node.js filesystem implementation for SettingsService. */
export const createSettingsFs = (): ISettingsFs => ({
  readFile: (filePath) => fs.readFile(filePath, 'utf8'),
  writeFile: (filePath, content) => fs.writeFile(filePath, content, 'utf8'),
  mkdir: async (dirPath) => {
    await fs.mkdir(dirPath, { recursive: true });
  },
  rename: (oldPath, newPath) => fs.rename(oldPath, newPath),
  unlink: (filePath) => fs.unlink(filePath),
  lstat: (targetPath) => fs.lstat(targetPath),
  realpath: (targetPath) => fs.realpath(targetPath),
  createReadStream: (filePath) => createReadStream(filePath),
});
