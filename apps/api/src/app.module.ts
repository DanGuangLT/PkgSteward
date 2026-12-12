import { Module, ClassSerializerInterceptor } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AppController } from '@/app.controller';
import { AppService } from '@/app.service';
import { LoggingInterceptor } from '@/common/interceptors/logging.interceptor';
import { TransformInterceptor } from '@/common/interceptors/transform.interceptor';
import { AllExceptionsFilter } from '@/common/filters/all-exceptions.filter';
import { ThrottlerGuard } from '@nestjs/throttler';
import { EnvConfigModule } from '@/core/env-config.module';
import { RuntimeConfigModule } from '@/core/runtime-config/runtime-config.module';
import { ThrottlerConfigModule } from '@/core/throttler-config.module';
import { AppPathsModule } from '@/core/app-paths/app-paths.module';
import { AuditLogModule } from '@/core/audit-log/audit-log.module';
import { MutationGateModule } from '@/core/mutation-gate/mutation-gate.module';
import { DomainEventsModule } from '@/core/events/domain-events.module';
import { PluginCatalogModule } from '@/core/plugins/plugin-catalog.module';
import { PlatformModule } from '@/platform/platform.module';
import { PathGuardModule } from '@/core/path-guard/path-guard.module';
import { DiskFsModule } from '@/core/fs/disk-fs.module';
import { ScannerModule } from '@/scanner';
import { DiskUsageModule } from '@/disk-usage';
import { FileOpsModule } from '@/file-ops';
import { ProjectsModule } from '@/projects';
import { NpmRunnerModule } from '@/npm-runner';
import { GlobalPackagesModule } from '@/global-packages';
import { PackageManagersModule } from '@/package-managers';
import { PluginsModule } from '@/plugins';
import { SettingsModule } from '@/settings';
import { NodeRuntimeModule } from '@/node-runtime';

@Module({
  imports: [
    EnvConfigModule,
    RuntimeConfigModule,
    ThrottlerConfigModule,
    AppPathsModule,
    AuditLogModule,
    MutationGateModule,
    DomainEventsModule,
    PluginCatalogModule,
    PlatformModule,
    PathGuardModule,
    DiskFsModule,
    ScannerModule,
    DiskUsageModule,
    FileOpsModule,
    ProjectsModule,
    NpmRunnerModule,
    GlobalPackagesModule,
    PackageManagersModule,
    SettingsModule,
    PluginsModule,
    NodeRuntimeModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    { provide: APP_INTERCEPTOR, useClass: LoggingInterceptor },
    { provide: APP_INTERCEPTOR, useClass: ClassSerializerInterceptor },
    { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class AppModule {}
