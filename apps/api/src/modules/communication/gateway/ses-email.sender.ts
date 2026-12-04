// modules/communication/gateway/ses-email.sender.ts · PC-56 NOTIFY-1b (N1-B2, F-10) · the EMAIL sender: Amazon SES v2 `SendEmail`
// (founder D-1: ap-south-1; D-2: "<Tenant> via Krishalaya" from the platform's verified domain).
//
//   • credentials: the AWS SDK's default chain — in production the IRSA role (boot refuses static keys, the S3 rule); a static pair only
//     outside production (a local stub);
//   • every send names the CONFIGURATION SET, whose event destination is the SNS topic the platform verifies (bounces and complaints
//     reach `email_suppressions`);
//   • only a VERIFIED address reaches this class (the dispatch job checks `email_verified_at` and the suppression list first); the
//     address is never logged here;
//   • the SDK's own retries are OFF (`maxAttempts: 1`): the dispatch job's ladder is the retry (D-9). Law 12: resilience policy
//     `notify-ses` — a short timeout and a bulkhead. Throttling, 5xx, a timeout, an open breaker or a paused account are `retryable`;
//     any other 4xx (a rejected message, an unverified sender) is definitive.
import { Logger } from '@nestjs/common';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { ResilienceService } from '../../../core/resilience/resilience.service';
import { EmailChannelSender, OutboundEmail, SendOutcome } from './channel-router';

export const SES_NOTIFY_DEP = 'notify-ses';
export const SES_NOTIFY_POLICY = {
  timeoutMs: 5000, retries: 0,
  circuit: { failureThreshold: 5, resetMs: 30_000, halfOpenMax: 2 },
  bulkhead: { maxConcurrent: 8, maxQueue: 64 },
};

export interface SesConfig {
  region: string;
  fromAddress: string;
  configurationSet: string;
  endpoint?: string;
  staticCredentials?: { accessKeyId: string; secretAccessKey: string } | null;
}

const RETRYABLE_NAMES = new Set(['TooManyRequestsException', 'ThrottlingException', 'LimitExceededException', 'SendingPausedException', 'AccountSuspendedException', 'InternalFailure', 'ServiceUnavailable']);

/** RFC 2047 for a non-ASCII display name (a Gujarati cooperative's name), RFC 5322 quoting otherwise. */
export function formatFrom(name: string, address: string): string {
  const clean = name.replace(/[\r\n"\\<>]/g, ' ').trim();
  if (!clean) return address;
  // eslint-disable-next-line no-control-regex
  const ascii = /^[\x20-\x7e]*$/.test(clean);
  const display = ascii ? `"${clean}"` : `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
  return `${display} <${address}>`;
}

/** The SESv2 command input — pure, so the unit test pins the shape (from, to, subject, body, configuration set). */
export function sesSendInput(cfg: Pick<SesConfig, 'fromAddress' | 'configurationSet'>, m: OutboundEmail) {
  return {
    FromEmailAddress: formatFrom(m.fromName, m.fromAddress || cfg.fromAddress),
    Destination: { ToAddresses: [m.to] },
    Content: { Simple: {
      Subject: { Data: m.subject, Charset: 'UTF-8' }, Body: { Text: { Data: m.body, Charset: 'UTF-8' } },
      // PC-56 NOTIFY-1c (D-11): List-Unsubscribe / List-Unsubscribe-Post on a promotional email only (the caller decides; none otherwise)
      ...(m.headers && m.headers.length > 0 ? { Headers: m.headers.map((h) => ({ Name: h.name, Value: h.value.replace(/[\r\n]/g, ' ') })) } : {}),
    } },
    ConfigurationSetName: cfg.configurationSet,
    EmailTags: Object.entries(m.tags ?? {}).map(([Name, Value]) => ({ Name, Value: Value.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 256) })),
  };
}

export function classifySesError(e: unknown): SendOutcome {
  const err = e as { name?: string; $metadata?: { httpStatusCode?: number } };
  const status = err?.$metadata?.httpStatusCode;
  if (!status || status >= 500 || status === 429 || RETRYABLE_NAMES.has(err?.name ?? '')) return { status: 'failed', reason: 'notifier_unavailable', retryable: true };
  return { status: 'failed', reason: 'provider_rejected', retryable: false };
}

export class SesEmailSender implements EmailChannelSender {
  readonly providerCode = 'ses';
  private readonly log = new Logger('SesEmailSender');
  constructor(private readonly cfg: SesConfig, private readonly resilience: ResilienceService, private readonly client: SESv2Client = buildSesClient(cfg)) {
    resilience.configure(SES_NOTIFY_DEP, SES_NOTIFY_POLICY);
  }

  async send(m: OutboundEmail): Promise<SendOutcome> {
    try {
      const out = await this.resilience.run(SES_NOTIFY_DEP, async () => {
        try {
          return { ok: true as const, id: (await this.client.send(new SendEmailCommand(sesSendInput(this.cfg, m)))).MessageId ?? null };
        } catch (e) {
          const c = classifySesError(e);
          if (c.status === 'failed' && !c.retryable) return { ok: false as const, outcome: c };   // definitive: no breaker trip, no retry
          throw e;
        }
      }, { retries: 0 });
      if (out.ok) return { status: 'accepted', providerMsgRef: out.id };
      return out.outcome;
    } catch (e) {
      this.log.warn(`ses send deferred: ${(e as Error)?.name ?? 'error'}`);   // never the address
      // only transient failures reach here (timeout, 5xx, throttling, an open breaker or a full bulkhead): the ladder decides
      return { status: 'failed', reason: 'notifier_unavailable', retryable: true };
    }
  }
}

export function buildSesClient(cfg: SesConfig): SESv2Client {
  return new SESv2Client({
    region: cfg.region,
    maxAttempts: 1,
    ...(cfg.endpoint ? { endpoint: cfg.endpoint } : {}),
    ...(cfg.staticCredentials ? { credentials: cfg.staticCredentials } : {}),
  });
}
