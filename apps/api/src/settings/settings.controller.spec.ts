import type { Request } from 'express';
import { ValidationException } from '@/common/exceptions/app.exception';
import {
  MAX_PLUGIN_BINARY_UPLOAD_BYTES,
  SettingsController,
} from '@/settings/settings.controller';
import type { SettingsService } from '@/settings/settings.service';

const createMockRequest = (body: unknown, fileName = 'demo.zip'): Request =>
  ({
    body,
    header: (name: string) =>
      name.toLowerCase() === 'x-plugin-filename' ? fileName : undefined,
  }) as unknown as Request;

describe('SettingsController binary upload guard', () => {
  let controller: SettingsController;
  let settingsService: {
    previewPluginInstallFromFile: jest.Mock;
    uploadWallpaperMedia: jest.Mock;
  };

  beforeEach(() => {
    settingsService = {
      previewPluginInstallFromFile: jest.fn().mockResolvedValue({}),
      uploadWallpaperMedia: jest.fn().mockResolvedValue({}),
    };
    controller = new SettingsController(
      settingsService as unknown as SettingsService,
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
    expect(settingsService.previewPluginInstallFromFile).not.toHaveBeenCalled();
  });

  it.each<[string, unknown]>([
    ['string body', 'tampered-string'],
    ['array body', ['a', 'b']],
    ['null body', null],
  ])('rejects tampered %s on uploadWallpaperMedia', async (_label, body) => {
    await expect(
      controller.uploadWallpaperMedia(createMockRequest(body, 'bg.png')),
    ).rejects.toThrow(ValidationException);
    expect(settingsService.uploadWallpaperMedia).not.toHaveBeenCalled();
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

  it('forwards valid Buffer uploads and decoded filenames to SettingsService', async () => {
    const payload = Buffer.from('plugin-zip-bytes');

    await controller.previewPluginInstall(
      createMockRequest(payload, 'my%20plugin.zip'),
    );
    expect(settingsService.previewPluginInstallFromFile).toHaveBeenCalledWith(
      'my plugin.zip',
      payload,
    );

    const imageBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    await controller.uploadWallpaperMedia(
      createMockRequest(imageBytes, 'wall%20paper.png'),
    );
    expect(settingsService.uploadWallpaperMedia).toHaveBeenCalledWith(
      'wall paper.png',
      imageBytes,
    );
  });
});
