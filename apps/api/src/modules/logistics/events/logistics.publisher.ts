// modules/logistics/events/logistics.publisher.ts
// Logistics does NOT use a separate publisher: integration events are written to the outbox in the
// SAME db transaction as the state change (Law 4), inside ShipmentService.flush(). This module
// re-exports the event-type catalogue for downstream consumers (e.g. orders' ShipmentDeliveredHandler). The delivery / pickup codes are
// texted by this module's own handler (events/handlers/shipment-code-sms.handler.ts, PC-56 NOTIFY-1a) — the events carry no code.
export { ShipmentEventType } from '../domain/logistics.events';
