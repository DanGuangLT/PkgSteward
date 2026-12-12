import { StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Readable } from 'node:stream';
import { ValidationException } from '@/common/exceptions/app.exception';
import {
  MAX_PLUGIN_BINARY_UPLOAD_BYTES,
  PluginsController,
} from '@/plugins/plugins.controller';
import type { PluginsService } from '@/plugins/plugins.service';

const createMockRequest = (body: unknown, fileName = 'demo.zip'): Request =>
  ({
    body,
    header: (name: string) =>
      name.toLowerCase() === 'x-plugin-filename' ? fileName : undefined,
  }) as unknown as Request;

describe('PluginsController binary upload guard', () => {
  let controller: PluginsController;
  let pluginsService: {
    previewPluginInstallFromFile: jest.Mock;
    uploadWallpaperMedia: jest.Mock;
    getPluginAsset: jest.Mock;
  };

  beforeEach(() => {
    pluginsService = {
      previewPluginInstallFromFile: jest.fn().mockResolvedValue({}),
      uploadWallpaperMedia: jest.fn().mockResolvedValue({}),
      getPluginAsset: jest.fn(),
    };
    controller = new PluginsController(
      pluginsService as unknown as PluginsService,
    );
  });

  it.each<[string, unknown]>([
    ['string body', 'tampered-string'],
    ['array body', ['a', 'b']],
    ['null body', null],
  ])('rejects tampered %s on previewPluginInstall', async (_label, body) => {
    await expect(
      controller.previewPluginInstall(createMockRequest(body)),
    ).rejects.toThrow(ValidationException);
    expect(pluginsService.previewPluginInstallFromFile).not.toHaveBeenCalled();
  });

  it.each<[string, unknown]>([
    ['string body', 'tampered-string'],
    ['array body', ['a', 'b']],
    ['null body', null],
  ])('rejects tampered %s on uploadWallpaperMedia', async (_label, body) => {
    await expect(
      controller.uploadWallpaperMedia(createMockRequest(body, 'bg.png')),
    ).rejects.toThrow(ValidationException);
    expect(pluginsService.uploadWallpaperMedia).not.toHaveBeenCalled();
  });

  it('rejects oversized Buffer payloads on previewPluginInstall and uploadWallpaperMedia', async () => {
    const oversized = Buffer.allocUnsafe(MAX_PLUGIN_BINARY_UPLOAD_BYTES + 1);

    await expect(
      controller.previewPluginInstall(createMockRequest(oversized)),
    ).rejects.toThrow(/Binary upload exceeds/);
    await expect(
      controller.uploadWallpaperMedia(createMockRequest(oversized, 'bg.png')),
    ).rejects.toThrow(/Binary upload exceeds/);
  });

  it('forwards valid Buffer uploads and decoded filenames to PluginsService', async () => {
    const payload = Buffer.from('plugin-zip-bytes');

    await controller.previewPluginInstall(
      createMockRequest(payload, 'my%20plugin.zip'),
    );
    expect(pluginsService.previewPluginInstallFromFile).toHaveBeenCalledWith(
      'my plugin.zip',
      payload,
    );

    const imageBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    await controller.uploadWallpaperMedia(
      createMockRequest(imageBytes, 'wall%20paper.png'),
    );
    expect(pluginsService.uploadWallpaperMedia).toHaveBeenCalledWith(
      'wall paper.png',
      imageBytes,
    );
  });

  it('streams plugin assets returned by PluginsService with security headers', async () => {
    const headers: Record<string, string> = {};
    const response = {
      setHeader: (name: string, value: string) => {
        headers[name] = value;
      },
    } as unknown as Response;

    const svgStream = Readable.from(['<svg/>']);
    pluginsService.getPluginAsset.mockResolvedValueOnce({
      stream: svgStream,
      contentType: 'image/svg+xml',
    });

    const svgFile = await controller.getPluginAsset(
      'sample-plugin',
      ['icons', 'badge.svg'],
      response,
    );
    expect(pluginsService.getPluginAsset).toHaveBeenCalledWith(
      'sample-plugin',
      'icons/badge.svg',
    );
    expect(svgFile).toBeInstanceOf(StreamableFile);
    expect(svgFile.getStream()).toBe(svgStream);
    expect(headers).toEqual({
      'Content-Type': 'image/svg+xml',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });

    const pngHeaders: Record<string, string> = {};
    const pngStream = Readable.from([Buffer.from([0x89, 0x50])]);
    pluginsService.getPluginAsset.mockResolvedValueOnce({
      stream: pngStream,
      contentType: 'image/png',
    });
    const pngFile = await controller.getPluginAsset('sample-plugin', 'bg.png', {
      setHeader: (name: string, value: string) => {
        pngHeaders[name] = value;
      },
    } as unknown as Response);
    expect(pngFile.getStream()).toBe(pngStream);
    expect(pngHeaders).toEqual({
      'Content-Type': 'image/png',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
  });
});
