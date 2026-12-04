// modules/communication/controllers/v1/provider-receipts.controller.ts · PC-56 NOTIFY-1b (N1-B4, F-10) · THE REAL PROVIDERS' RECEIPTS.
//
// PUBLIC, UNAUTHENTICATED sinks — trust is established per provider, fail-closed:
//   • POST /v1/notifications/receipts/msg91 — MSG91's delivery report (DLR). MSG91 signs nothing, so the DLR URL the founder registers
//     carries a shared secret in a header (`x-msg91-dlr-secret`, constant-time compare against MSG91_DLR_WEBHOOK_SECRET; ≥ 32 chars in
//     production, boot-enforced). Status 1 = delivered; 2 / 9 / 16 / 17 / 25 / 26 = failed (failed · rejected · NDNC · blocked …);
//     anything else (submitted, pending) is not a final state and is ignored.
//   • POST /v1/notifications/receipts/ses   — SES events through SNS. The SNS SIGNATURE is verified (certificate only from
//     sns.<region>.amazonaws.com, the configured topic only); a bad signature is refused 403 and changes nothing. A Bounce
//     (Permanent / Undetermined) or Complaint suppresses the address (its HMAC only) and fails the row `bounced`; a Delivery delivers it.
//     A SubscriptionConfirmation is recorded, NOT auto-confirmed: an operator confirms the subscription once (ops owed, the report).
// Every receipt is recorded in the inbound-webhook ledger as a REDACTED summary — no phone number and no email address is stored or
// logged. A receipt is applied under its row's own tenant (`applyProviderReceipt`); a replay finds the row past `sent` → `unchanged`.
import { Controller, Headers, HttpCode, Inject, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { timingSafeEqual, createHash } from 'node:crypto';
import { AppConfig } from '../../../../core/config/app-config';
import { BadRequestError, ForbiddenError } from '../../../../shared/errors/app-error';
import { NotificationService } from '../../services/notification.service';
import { INBOUND_WEBHOOK_SINK, InboundWebhookSink } from '../../../../core/webhooks/inbound-webhook.recorder';
import { SNS_CERT_FETCHER, SnsCertFetcher, SnsVerifier, parseSns } from '../../gateway/sns-signature';

export const MSG91_DELIVERED = new Set(['1']);
export const MSG91_FAILED = new Set(['2', '9', '16', '17', '25', '26']);

function sameSecret(expected: string, got: string): boolean {
  // hash both first: equal-length buffers, and the compare leaks nothing about the length of either
  const a = createHash('sha256').update(expected).digest(); const b = createHash('sha256').update(got).digest();
  return timingSafeEqual(a, b);
}

@Controller({ path: 'notifications/receipts', version: '1' })
export class ProviderReceiptsController {
  private sns: SnsVerifier | null = null;
  constructor(
    private readonly svc: NotificationService,
    private readonly config: AppConfig,
    @Inject(INBOUND_WEBHOOK_SINK) private readonly receipts: InboundWebhookSink,
    @Inject(SNS_CERT_FETCHER) private readonly fetchCert: SnsCertFetcher,
  ) {}

  @Post('msg91')
  @HttpCode(200)
  async msg91(@Req() req: Request, @Headers('x-msg91-dlr-secret') secretHeader: string) {
    const body = (typeof req.body === 'string' ? safeJson(req.body) : req.body) as { data?: unknown } | null;
    const reports = flattenDlr(body);
    const receipt = await this.receipts.record({
      providerCode: 'msg91', eventType: 'sms.dlr', raw: JSON.stringify({ reports: reports.map((r) => ({ requestId: r.requestId, status: r.status })) }),
      sourceIp: req.ip ?? null, requestId: (req.headers['x-request-id'] as string) || null,
    });
    const secret = this.config.sms.msg91.dlrWebhookSecret;
    if (!secret) { await this.receipts.settle(receipt, { signatureOk: false, reason: 'secret_unconfigured', status: 'ignored' }); throw new ForbiddenError('dlr webhook not configured'); }
    if (!secretHeader) { await this.receipts.settle(receipt, { signatureOk: false, reason: 'absent', status: 'ignored' }); throw new ForbiddenError('bad signature'); }
    if (!sameSecret(secret, secretHeader)) { await this.receipts.settle(receipt, { signatureOk: false, reason: 'mismatch', status: 'ignored' }); throw new ForbiddenError('bad signature'); }
    if (reports.length === 0) {
      await this.receipts.settle(receipt, { signatureOk: true, reason: 'ok', status: 'failed', error: 'no reports' });
      throw new BadRequestError('data[].requestId + report[].status required');
    }
    const outcomes: string[] = [];
    for (const r of reports) {
      if (MSG91_DELIVERED.has(r.status)) outcomes.push(await this.svc.applyProviderReceipt(r.requestId, 'delivered'));
      else if (MSG91_FAILED.has(r.status)) outcomes.push(await this.svc.applyProviderReceipt(r.requestId, 'failed', r.status === '16' || r.status === '17' ? 'dnd_registered' : 'unreachable'));
      else outcomes.push('ignored');
    }
    await this.receipts.settle(receipt, { signatureOk: true, reason: 'ok', status: 'processed' });
    return { data: { outcomes } };
  }

  @Post('ses')
  @HttpCode(200)
  async ses(@Req() req: Request & { rawBody?: Buffer }) {
    const m = parseSns(typeof req.body === 'string' ? req.body : (req.body && Object.keys(req.body).length > 0 ? req.body : req.rawBody?.toString('utf8') ?? ''));
    const event = m && m.Type === 'Notification' ? safeJson(m.Message) as SesEvent | null : null;
    const kind = event ? (event.eventType ?? event.notificationType ?? 'unknown') : (m?.Type ?? 'unparseable');
    const receipt = await this.receipts.record({
      providerCode: 'ses', eventType: `sns.${String(kind).toLowerCase()}`,
      raw: JSON.stringify({ type: m?.Type ?? null, messageId: m?.MessageId ?? null, topicArn: m?.TopicArn ?? null, kind, sesMessageId: event?.mail?.messageId ?? null }),
      sourceIp: req.ip ?? null, requestId: (req.headers['x-request-id'] as string) || null,
    });
    if (!m) { await this.receipts.settle(receipt, { signatureOk: false, reason: 'unparseable', status: 'ignored' }); throw new BadRequestError('not an SNS message'); }
    const verdict = await this.verifier().verify(m);
    if (!verdict.ok) {
      await this.receipts.settle(receipt, { signatureOk: false, reason: !this.config.email.eventsTopicArn ? 'secret_unconfigured' : 'mismatch', status: 'ignored', error: verdict.reason });
      throw new ForbiddenError('bad signature');
    }
    if (m.Type !== 'Notification') {
      // SubscriptionConfirmation / UnsubscribeConfirmation: recorded, never auto-followed (an operator confirms the topic once).
      await this.receipts.settle(receipt, { signatureOk: true, reason: 'ok', status: 'processed' });
      return { data: { outcome: 'recorded', type: m.Type } };
    }
    const ref = event?.mail?.messageId;
    if (!event || !ref) { await this.receipts.settle(receipt, { signatureOk: true, reason: 'ok', status: 'failed', error: 'no mail.messageId' }); return { data: { outcome: 'ignored' } }; }
    let outcome: string = 'ignored';
    if (kind === 'Bounce') {
      const permanent = event.bounce?.bounceType !== 'Transient';
      if (permanent) for (const r of event.bounce?.bouncedRecipients ?? []) if (r?.emailAddress) await this.svc.suppressEmailAddress(r.emailAddress, 'bounce');
      outcome = await this.svc.applyProviderReceipt(ref, 'failed', 'bounced');
    } else if (kind === 'Complaint') {
      for (const r of event.complaint?.complainedRecipients ?? []) if (r?.emailAddress) await this.svc.suppressEmailAddress(r.emailAddress, 'complaint');
      outcome = 'suppressed';
    } else if (kind === 'Delivery') {
      outcome = await this.svc.applyProviderReceipt(ref, 'delivered');
    } else if (kind === 'Reject' || kind === 'Rendering Failure') {
      outcome = await this.svc.applyProviderReceipt(ref, 'failed', 'provider_rejected');
    }
    await this.receipts.settle(receipt, { signatureOk: true, reason: 'ok', status: 'processed' });
    return { data: { outcome } };
  }

  private verifier(): SnsVerifier {
    if (!this.sns) this.sns = new SnsVerifier(this.config.email.eventsTopicArn || null, this.fetchCert);
    return this.sns;
  }
}

interface SesEvent {
  eventType?: string; notificationType?: string;
  mail?: { messageId?: string };
  bounce?: { bounceType?: string; bouncedRecipients?: Array<{ emailAddress?: string }> };
  complaint?: { complainedRecipients?: Array<{ emailAddress?: string }> };
}

function safeJson(s: string): unknown { try { return JSON.parse(s); } catch { return null; } }

/** MSG91's DLR shape: `{ data: [{ requestId, report: [{ status, … }] }] }` (one entry per request, one report per number). */
export function flattenDlr(body: unknown): Array<{ requestId: string; status: string }> {
  const out: Array<{ requestId: string; status: string }> = [];
  const data = (body as { data?: unknown })?.data;
  if (!Array.isArray(data)) return out;
  for (const d of data) {
    const requestId = typeof d?.requestId === 'string' ? d.requestId : null;
    if (!requestId || !Array.isArray(d?.report)) continue;
    for (const r of d.report) if (r && (typeof r.status === 'string' || typeof r.status === 'number')) out.push({ requestId, status: String(r.status) });
  }
  return out;
}
