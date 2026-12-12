import { Module, RequestMethod } from '@nestjs/common';
import type { MiddlewareConsumer, NestModule } from '@nestjs/common';
import { RejectPrototypePollutionGuard } from '@/common/guards/reject-prototype-pollution.guard';
import { noStoreMiddleware } from '@/common/middleware/no-store.middleware';
import { AppPathsModule } from '@/core/app-paths/app-paths.module';
import { AuditLogModule } from '@/core/audit-log/audit-log.module';
import { DomainEventsModule } from '@/core/events/domain-events.module';
import { MutationGateModule } from '@/core/mutation-gate/mutation-gate.module';
import { PathGuardModule } from '@/core/path-guard/path-guard.module';
import { PluginCatalogModule } from '@/core/plugins/plugin-catalog.module';
import { PLUGIN_SETTINGS_STORE } from '@/settings/interfaces/plugin-settings-store.interface';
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
    PluginCatalogModule,
  ],
  controllers: [SettingsController],
  providers: [
    RejectPrototypePollutionGuard,
    { provide: SETTINGS_FS, useFactory: createSettingsFs },
    SettingsService,
    { provide: PLUGIN_SETTINGS_STORE, useExisting: SettingsService },
  ],
  exports: [SettingsService, PLUGIN_SETTINGS_STORE],
})
export class SettingsModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(noStoreMiddleware)
      .forRoutes(
        { path: 'settings', method: RequestMethod.ALL },
        { path: 'settings{/*path}', method: RequestMethod.ALL },
      );
  }
}
