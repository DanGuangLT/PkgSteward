import * as fs from 'node:fs/promises';
import type { IScanFs } from '@/scanner/interfaces/scanner.types';

export const SCAN_FS = Symbol('SCAN_FS');

/** Creates the default filesystem adapter used by ScannerService and its directory probes. */
export const createScanFs = (): IScanFs => ({
  readdir: (directory) => fs.readdir(directory, { withFileTypes: true }),
  lstat: (file) => fs.lstat(file),
  realpath: (file) => fs.realpath(file),
  readFile: (file, signal) => fs.readFile(file, { encoding: 'utf8', signal }),
});
