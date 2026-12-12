import {
  Module,
  RequestMethod,
  type MiddlewareConsumer,
  type NestModule,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { RejectPrototypePollutionGuard } from '@/common/guards/reject-prototype-pollution.guard';
import { noStoreMiddleware } from '@/common/middleware/no-store.middleware';
import { AppPathsModule } from '@/core/app-paths/app-paths.module';
import { AuditLogModule } from '@/core/audit-log/audit-log.module';
import { DomainEventsModule } from '@/core/events/domain-events.module';
import { DomainEventsService } from '@/core/events/domain-events.service';
import { MutationGateModule } from '@/core/mutation-gate/mutation-gate.module';
import { PathGuardModule } from '@/core/path-guard/path-guard.module';
import { PluginCatalogModule } from '@/core/plugins/plugin-catalog.module';
import { PluginCatalogRegistry } from '@/core/plugins/plugin-catalog.registry';
import {
  defaultPluginDnsLookup,
  PLUGIN_INSTALLER_DNS_LOOKUP,
  PluginInstallerService,
} from '@/plugins/plugin-installer.service';
import {
  createDefaultPluginRegistryFs,
  PLUGIN_REGISTRY_FS,
  PluginRegistryService,
} from '@/plugins/plugin-registry.service';
import { PluginsController } from '@/plugins/plugins.controller';
import { PluginsService } from '@/plugins/plugins.service';
import { SettingsModule } from '@/settings/settings.module';

@Module({
  imports: [
    AppPathsModule,
    AuditLogModule,
    DomainEventsModule,
    MutationGateModule,
    PathGuardModule,
    PluginCatalogModule,
    SettingsModule,
  ],
  controllers: [PluginsController],
  providers: [
    RejectPrototypePollutionGuard,
    {
      provide: PLUGIN_REGISTRY_FS,
      useFactory: createDefaultPluginRegistryFs,
    },
    {
      provide: PLUGIN_INSTALLER_DNS_LOOKUP,
      useValue: defaultPluginDnsLookup,
    },
    PluginRegistryService,
    PluginInstallerService,
    PluginsService,
  ],
  exports: [PluginsService, PluginRegistryService, PluginInstallerService],
})
export class PluginsModule
  implements NestModule, OnModuleInit, OnModuleDestroy
{
  private unsubscribePluginsReset: (() => void) | null = null;

  constructor(
    private readonly catalogRegistry: PluginCatalogRegistry,
    private readonly pluginRegistry: PluginRegistryService,
    private readonly pluginInstaller: PluginInstallerService,
    private readonly pluginsService: PluginsService,
    private readonly events: DomainEventsService,
  ) {}

  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(noStoreMiddleware)
      .forRoutes(
        { path: 'settings/plugins', method: RequestMethod.ALL },
        { path: 'settings/plugins{/*path}', method: RequestMethod.ALL },
      );
  }

  async onModuleInit(): Promise<void> {
    this.catalogRegistry.register(this.pluginRegistry);
    this.unsubscribePluginsReset = this.events.on(
      'settings.plugins-reset',
      ({ plugins }) => this.pluginInstaller.ensurePreinstalled(plugins),
    );
    await this.pluginsService.initializePreinstalledPlugins();
  }

  onModuleDestroy(): void {
    this.unsubscribePluginsReset?.();
    this.unsubscribePluginsReset = null;
    this.catalogRegistry.unregister(this.pluginRegistry);
  }
}
