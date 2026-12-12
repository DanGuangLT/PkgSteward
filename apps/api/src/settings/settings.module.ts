import { Module, RequestMethod } from '@nestjs/common';
import type {
  MiddlewareConsumer,
  NestModule,
  OnModuleInit,
} from '@nestjs/common';
import { noStoreMiddleware } from '@/common/middleware/no-store.middleware';
import { AppPathsModule } from '@/core/app-paths/app-paths.module';
import { AuditLogModule } from '@/core/audit-log/audit-log.module';
import { DomainEventsModule } from '@/core/events/domain-events.module';
import { MutationGateModule } from '@/core/mutation-gate/mutation-gate.module';
import { PathGuardModule } from '@/core/path-guard/path-guard.module';
import { RejectPrototypePollutionGuard } from '@/settings/guards/reject-prototype-pollution.guard';
import {
  defaultPluginDnsLookup,
  PLUGIN_INSTALLER_DNS_LOOKUP,
  PluginInstallerService,
} from '@/settings/plugins/plugin-installer.service';
import {
  createDefaultPluginRegistryFs,
  PLUGIN_REGISTRY_FS,
  PluginRegistryService,
} from '@/settings/plugins/plugin-registry.service';
import { SettingsController } from '@/settings/settings.controller';
import { SettingsService } from '@/settings/settings.service';
import { createSettingsFs, SETTINGS_FS } from '@/settings/storage/settings-fs';

@Module({
  imports: [
    AppPathsModule,
    AuditLogModule,
    DomainEventsModule,
    MutationGateModule,
    PathGuardModule,
  ],
  controllers: [SettingsController],
  providers: [
    RejectPrototypePollutionGuard,
    { provide: SETTINGS_FS, useFactory: createSettingsFs },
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
    SettingsService,
  ],
  exports: [SettingsService, PluginRegistryService, PluginInstallerService],
})
export class SettingsModule implements NestModule, OnModuleInit {
  constructor(private readonly settingsService: SettingsService) {}

  async onModuleInit(): Promise<void> {
    await this.settingsService.initializePreinstalledPlugins();
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(noStoreMiddleware)
      .forRoutes(
        { path: 'settings', method: RequestMethod.ALL },
        { path: 'settings{/*path}', method: RequestMethod.ALL },
      );
  }
}
