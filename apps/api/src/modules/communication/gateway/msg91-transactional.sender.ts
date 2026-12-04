// modules/communication/gateway/msg91-transactional.sender.ts · PC-56 NOTIFY-1b (N1-B1, F-4, F-12) · the SMS NOTICE sender: MSG91's
// transactional (flow) API on a DLT template.
//
// The template id is the template VERSION's `provider_template_ref` (the founder registers each wording on the DLT portal; an operator
// records the id); the variables are the template's own tokens, by name, in the order its words declare them — NEVER the body (DLT
// scrubs free text; `msg91FlowBody` is the one request shape, pinned by its unit spec). The phone is resolved by the dispatch job in its
// own transaction and never logged here, nor is a variable.
//
// Law 12: its own resilience policy `notify-msg91` — a SHORT timeout, NO in-call retry (the dispatch job's ladder is the retry, D-9) and a
// bulkhead so a slow MSG91 cannot drown the process. A timeout, a 5xx, a 429 or an open breaker is `retryable`; a 4xx / `type: error`
// is definitive.
import { Logger } from '@nestjs/common';
import { ResilienceService } from '../../../core/resilience/resilience.service';
import { Msg91FlowConfig, msg91FlowSend } from '../../../core/auth/msg91-flow';
import { OutboundSms, SendOutcome, SmsChannelSender } from './channel-router';

export const MSG91_NOTIFY_DEP = 'notify-msg91';
export const MSG91_NOTIFY_POLICY = {
  timeoutMs: 4000, retries: 0,
  circuit: { failureThreshold: 5, resetMs: 30_000, halfOpenMax: 2 },
  bulkhead: { maxConcurrent: 8, maxQueue: 64 },
};

export class Msg91TransactionalSender implements SmsChannelSender {
  readonly providerCode = 'msg91';
  readonly requiresTemplateRef = true;
  private readonly log = new Logger('Msg91TransactionalSender');
  constructor(private readonly cfg: Msg91FlowConfig, private readonly resilience: ResilienceService, private readonly fetchImpl: typeof fetch = fetch) {
    resilience.configure(MSG91_NOTIFY_DEP, MSG91_NOTIFY_POLICY);
  }

  async send(m: OutboundSms): Promise<SendOutcome> {
    try {
      const out = await this.resilience.run(MSG91_NOTIFY_DEP, () => msg91FlowSend(this.cfg, { templateId: m.templateRef, mobile: m.to, variables: m.variables, senderId: m.senderId }, this.fetchImpl), { retries: 0 });
      if (out.status === 'accepted') return { status: 'accepted', providerMsgRef: out.requestId };
      return { status: 'failed', reason: out.reason, retryable: false };
    } catch (e) {
      // timeout · 5xx · 429 · network · open breaker — the ladder decides; the message names no number and no variable
      this.log.warn(`msg91 notice send deferred: ${(e as Error)?.name ?? 'error'}`);
      return { status: 'failed', reason: 'notifier_unavailable', retryable: true };
    }
  }
}
