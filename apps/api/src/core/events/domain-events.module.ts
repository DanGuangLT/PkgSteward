import { Global, Module } from '@nestjs/common';
import { DomainEventsService } from '@/core/events/domain-events.service';

@Global()
@Module({
  providers: [DomainEventsService],
  exports: [DomainEventsService],
})
export class DomainEventsModule {}
