import { Injectable } from '@nestjs/common';
import type { IPluginsSettings } from '@/config/settings-schema';
import {
  createEmptyPluginsCatalog,
  type IPluginCatalogProvider,
  type IPluginsCatalog,
} from '@/core/plugins/plugin-catalog.types';

/**
 * In-process registry bridging Settings snapshots to an optional PluginsModule provider.
 */
@Injectable()
export class PluginCatalogRegistry {
  private provider: IPluginCatalogProvider | null = null;

  register(provider: IPluginCatalogProvider): void {
    this.provider = provider;
  }

  unregister(provider: IPluginCatalogProvider): void {
    if (this.provider === provider) {
      this.provider = null;
    }
  }

  hasProvider(): boolean {
    return this.provider !== null;
  }

  async discover(
    settings: IPluginsSettings,
    defaultPluginsDir: string,
  ): Promise<IPluginsCatalog> {
    if (!this.provider) {
      return createEmptyPluginsCatalog(settings, defaultPluginsDir);
    }
    return this.provider.discover(settings);
  }
}
