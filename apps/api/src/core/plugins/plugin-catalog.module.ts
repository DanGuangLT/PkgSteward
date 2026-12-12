import { Global, Module } from '@nestjs/common';
import { PluginCatalogRegistry } from '@/core/plugins/plugin-catalog.registry';

@Global()
@Module({
  providers: [PluginCatalogRegistry],
  exports: [PluginCatalogRegistry],
})
export class PluginCatalogModule {}
