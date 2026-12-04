// modules/communication/gateway/channel-router.ts · PC-56 NOTIFY-1b (N1-B3) · ONE SENDER PER CHANNEL, instead of one "external notification
// product" for all of them.
//
// The single `NOTIFICATION_GATEWAY` binding pointed every SMS, email, WhatsApp and IVR notice at a contract no vendor implements (survey
// C-3 / F-1): in production that was the noop and every such row was `failed · notifier_not_configured`. The router answers, per channel,
// HOW a queued row goes out:
//
//   • `deferred`    — a REAL provider (MSG91 transactional for sms, Amazon SES for email). The fan-out (inside the relay transaction)
//                     only writes the row `queued` with `next_attempt_at = now()`; the dispatch job sends it OUTSIDE the relay transaction
//                     (F-7, Law 12 — a hung provider never holds an outbox claim) and owns the retry ladder (D-9);
//   • `inline`      — the legacy gateway (noop / http), DEV AND TEST ONLY: kept so a laptop and the older suites work without a provider;
//                     production never routes here (`legacyInline` is false there, and boot refuses an active email template without SES);
//   • `unavailable` — nothing can carry it (WhatsApp / IVR in production today, or a channel whose provider is not configured):
//                     recorded `failed · channel_unavailable`, never silently dropped.
// Push and in-app never ask: push has its own first-party sender (Expo, P0-10), in-app is the row itself.
import { NotifChannel } from '../domain/communication.events';

export const CHANNEL_ROUTER = Symbol('CHANNEL_ROUTER');

/** What one provider attempt came to. `retryable` = a transient failure the ladder may retry (5xx, timeout, throttling, open breaker);
 *  a definitive rejection (4xx, an invalid number, an unverified sender) is never retried. `reason` is a failure-reason CODE (0176/0252). */
export type SendOutcome =
  | { status: 'accepted'; providerMsgRef: string | null }
  | { status: 'failed'; reason: string; retryable: boolean };

export interface OutboundSms {
  idempotencyKey: string;
  /** E.164; resolved in the dispatching transaction and never stored or logged by the sender (Q-P2). */
  to: string;
  /** The DLT template id (the template version's `provider_template_ref`). */
  templateRef: string;
  /** The template's variables BY NAME, in the order its words declare them (DLT `{#var#}` order). Never the body. */
  variables: ReadonlyArray<{ name: string; value: string }>;
  /** PC-56 NOTIFY-1c (D-12): the tenant's OWN verified DLT header — only when its sender is verified AND `tenant_own_sender` is on. */
  senderId?: string;
}
export interface OutboundEmail {
  idempotencyKey: string;
  /** A VERIFIED address, resolved in the dispatching transaction (never stored by the sender). */
  to: string;
  fromName: string;
  subject: string;
  body: string;
  /** Tags the provider echoes back on its events (never PII). */
  tags?: Record<string, string>;
  /** PC-56 NOTIFY-1c (D-12): the tenant's OWN verified From address — only when its domain is verified AND `tenant_own_sender` is on;
   *  absent = the platform address (D-2). */
  fromAddress?: string;
  /** PC-56 NOTIFY-1c (D-11): extra message headers — `List-Unsubscribe` + `List-Unsubscribe-Post` on a PROMOTIONAL email only. */
  headers?: ReadonlyArray<{ name: string; value: string }>;
}

export interface SmsChannelSender {
  readonly providerCode: string;
  /** A DLT sender cannot send a template that has no registered id: such a row is refused `failed · no_template`. */
  readonly requiresTemplateRef: boolean;
  send(m: OutboundSms): Promise<SendOutcome>;
}
export interface EmailChannelSender {
  readonly providerCode: string;
  send(m: OutboundEmail): Promise<SendOutcome>;
}

export type ChannelRoute =
  | { kind: 'deferred'; channel: 'sms'; sender: SmsChannelSender }
  | { kind: 'deferred'; channel: 'email'; sender: EmailChannelSender }
  | { kind: 'inline' }
  | { kind: 'unavailable' };

export interface ChannelRouterOptions {
  sms: SmsChannelSender | null;
  email: EmailChannelSender | null;
  /** Dev / test only: channels with no real sender fall back to the legacy NOTIFICATION_GATEWAY, synchronously (the pre-1b behaviour). */
  legacyInline: boolean;
  /** HMAC of a normalised email address (the suppression list's key) — the address itself is never stored. */
  hashEmail: (address: string) => string;
  /** D-2: the From name — `{tenant}` replaced by the tenant's display name; a platform notice uses `platformFromName`. */
  fromNameFormat: string;
  platformFromName: string;
}

export class ChannelRouter {
  constructor(private readonly o: ChannelRouterOptions) {}

  routeFor(channel: NotifChannel): ChannelRoute {
    if (channel === 'sms' && this.o.sms) return { kind: 'deferred', channel: 'sms', sender: this.o.sms };
    if (channel === 'email' && this.o.email) return { kind: 'deferred', channel: 'email', sender: this.o.email };
    return this.o.legacyInline ? { kind: 'inline' } : { kind: 'unavailable' };
  }

  hashEmail(address: string): string { return this.o.hashEmail(address); }

  /** "<Tenant display name> via Krishalaya" (founder D-2, the words from config); a platform notice or a nameless tenant → the platform name. */
  fromName(tenantDisplayName: string | null): string {
    const name = (tenantDisplayName ?? '').replace(/[\r\n"<>]/g, ' ').trim();
    return name ? this.o.fromNameFormat.replace('{tenant}', name) : this.o.platformFromName;
  }

  /** For the boot rule: which channels have a real sender. */
  hasRealSender(channel: 'sms' | 'email'): boolean { return channel === 'sms' ? !!this.o.sms : !!this.o.email; }
}
