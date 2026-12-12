import { SettingsController } from '@/settings/settings.controller';
import type { SettingsService } from '@/settings/settings.service';

describe('SettingsController', () => {
  let controller: SettingsController;
  let settingsService: {
    getSnapshot: jest.Mock;
    updatePreferences: jest.Mock;
    previewUpdate: jest.Mock;
    executePreviewedAction: jest.Mock;
    exportSettings: jest.Mock;
    previewImport: jest.Mock;
    previewReset: jest.Mock;
  };

  beforeEach(() => {
    settingsService = {
      getSnapshot: jest.fn().mockResolvedValue({ ok: true }),
      updatePreferences: jest.fn().mockResolvedValue({ pref: true }),
      previewUpdate: jest.fn().mockResolvedValue({ previewId: 'p1' }),
      executePreviewedAction: jest.fn().mockResolvedValue({ applied: true }),
      exportSettings: jest.fn().mockResolvedValue({ document: {} }),
      previewImport: jest.fn().mockResolvedValue({ previewId: 'p2' }),
      previewReset: jest.fn().mockResolvedValue({ previewId: 'p3' }),
    };
    controller = new SettingsController(
      settingsService as unknown as SettingsService,
    );
  });

  it('delegates settings read, preference update, preview, apply, export, import, and reset', async () => {
    await expect(controller.getSettings()).resolves.toMatchObject({
      statusCode: 200,
      data: { ok: true },
    });
    await controller.updatePreferences({ appearance: { fontScale: 105 } });
    expect(settingsService.updatePreferences).toHaveBeenCalledWith({
      appearance: { fontScale: 105 },
    });
    await controller.previewUpdate({ runtime: { maxScanDepth: 3 } });
    expect(settingsService.previewUpdate).toHaveBeenCalledWith({
      runtime: { maxScanDepth: 3 },
    });
    await controller.executeUpdate({ previewId: 'p1', confirm: true });
    expect(settingsService.executePreviewedAction).toHaveBeenCalledWith(
      'update',
      { previewId: 'p1', confirm: true },
    );
    await controller.exportSettings();
    await controller.previewImport({ document: { schemaVersion: 1 } });
    await controller.executeImport({ previewId: 'p2', confirm: true });
    expect(settingsService.executePreviewedAction).toHaveBeenCalledWith(
      'import',
      { previewId: 'p2', confirm: true },
    );
    await controller.previewReset({ scope: 'appearance' });
    await controller.executeReset({ previewId: 'p3', confirm: true });
    expect(settingsService.executePreviewedAction).toHaveBeenCalledWith(
      'reset',
      { previewId: 'p3', confirm: true },
    );
  });
});
