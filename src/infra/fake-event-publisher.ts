// Infra layer (stands in for Service Bus in every environment for the MVP)
// shortcut: writes each event to the structured log instead of a queue; swap in a Service Bus adapter
// when the Notification Service is built
import type { EventPublisher, LoanEvent } from '../app/events';
import type { Logger } from '../app/logger';

export class FakeEventPublisher implements EventPublisher {
  constructor(private readonly log: Logger) {}

  async publish(event: LoanEvent): Promise<void> {
    this.log.info('event.published', { ...event });
  }
}
