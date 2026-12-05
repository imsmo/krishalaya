// core/auth/sms.msg91.ts · MSG91 SMS adapter (Indian DLT gateway). The OTP path uses MSG91's OTP API with a
// DLT-APPROVED template, passing OUR self-generated code (`otp` param) — so the code stays hashed-at-rest +
// single-use on our side while the SMS is DLT-compliant. Resilience-wrapped (timeout+retry+breaker); an OTP send
// failure THROWS (no silent fallback — the user must be able to retry, not believe a code was sent). The OTP code
// is NEVER logged.
import { Logger } from '@nestjs/common';
import { ResilienceService } from '../resilience/resilience.service';
import { SmsSender, SmsOtpContext, OtpPurpose, SmsTemplatedContext, SmsTemplatePurpose } from './otp.service';
import { msg91FlowSend } from './msg91-flow';
import type { SmsBudgetGate, SmsReservation } from '../notify/sms-budget';

const DEP = 'sms';

export interface Msg91Config {
  authKey: string;
  senderId: string;
  otpTemplateId: string;
  /** Optional per-locale DLT template ids (DLT approves each language's exact text separately). A locale not
   *  present here falls back to `otpTemplateId`. */
  otpTemplateIdByLocale?: Record<string, string>;
  /** PC-56 NOTIFY-1a (F-11) · the DLT template per OTP PURPOSE (`MSG91_TEMPLATE_ID_<PURPOSE>`). DLT scrubs the exact wording, so a parcel
   *  code sent under the sign-in template reads "your login code" to a villager at the door. A purpose present here wins over the
   *  sign-in template; see `resolveMsg91TemplateId`. */
  templateIdByPurpose?: Partial<Record<OtpPurpose, string>>;
  /** Outside production only: a purpose with no template of its own falls back to the sign-in template (so dev/staging keep working
   *  before the DLT registration exists). In production a missing purpose template REFUSES the send rather than send the wrong words. */
  allowLoginTemplateFallback?: boolean;
  /** PC-56 NOTIFY-1b (F-4) · the DLT template per TEMPLATED purpose (staff / partner invites — `MSG91_TEMPLATE_ID_<PURPOSE>`). No fallback:
   *  a templated SMS without its own registered template is refused (DLT would reject it anyway). */
  templateIdByTemplatePurpose?: Partial<Record<SmsTemplatePurpose, string>>;
  baseUrl: string;
}

/** The two purposes that ARE sign-in class: they go out under the sign-in template (per locale) by design. */
const LOGIN_CLASS: ReadonlySet<OtpPurpose> = new Set<OtpPurpose>(['login', 'change_phone']);

/** PURE · which DLT template id an OTP of this purpose and locale is sent under (F-11). Throws — naming the purpose, never the code or
 *  the phone — when production has no template for a non-sign-in purpose. */
export function resolveMsg91TemplateId(cfg: Pick<Msg91Config, 'otpTemplateId' | 'otpTemplateIdByLocale' | 'templateIdByPurpose' | 'allowLoginTemplateFallback'>, ctx: Pick<SmsOtpContext, 'purpose' | 'locale'>): string {
  const own = cfg.templateIdByPurpose?.[ctx.purpose];
  if (own) return own;
  if (!LOGIN_CLASS.has(ctx.purpose) && !cfg.allowLoginTemplateFallback) {
    throw new Error(`Msg91SmsSender: no DLT template configured for OTP purpose "${ctx.purpose}" (MSG91_TEMPLATE_ID_${ctx.purpose.toUpperCase()}) — refusing to send it under the sign-in wording`);
  }
  // DLT approves each language's exact SMS text as a SEPARATE template — the sign-in template for the caller's locale, else the default.
  return (ctx.locale && cfg.otpTemplateIdByLocale?.[ctx.locale]) || cfg.otpTemplateId;
}

/** MSG91 wants the mobile as countrycode+number with NO leading '+': "+919812345678" -> "919812345678". */
export function toMsg91Mobile(phoneE164: string): string {
  return phoneE164.replace(/[^\d]/g, '');
}

export class Msg91SmsSender extends SmsSender {
  private readonly log = new Logger('SmsSender');
  /** PC-56 NOTIFY-1b (D-7/D-8) · every SMS this sender sends is a CODE (sign-in, delivery, pickup, invite) — exempt at the daily cap, but
   *  metered: its segments count toward the day's spend. Optional (older unit specs build the sender bare); a meter failure never blocks a
   *  code (it is logged and the code still goes). */
  constructor(private readonly cfg: Msg91Config, private readonly resilience: ResilienceService, private readonly meter?: SmsBudgetGate) { super(); }

  private async metered<T>(text: string, send: () => Promise<T>): Promise<T> {
    let held: SmsReservation | null = null;
    if (this.meter) {
      try {
        const d = await this.meter.reserve({ cls: 'code', text });
        if (d.kind === 'send') held = d.reservation;
      } catch { this.log.warn('sms budget meter unavailable; the code is sent unmetered'); }
    }
    try {
      return await send();
    } catch (e) {
      if (held && this.meter) await this.meter.release(held).catch(() => undefined);
      throw e;
    }
  }

  /** Generic free-text SMS is not DLT-permissible — OTP is the only SMS path. Fail loudly if misused. */
  send(phone: string, message: string): Promise<void>; // the SmsSender contract; raw text is refused whatever is passed
  async send(): Promise<void> {
    throw new Error('Msg91SmsSender: raw-text SMS is not DLT-permitted; use sendOtp (templated)');
  }

  async sendOtp(phone: string, ctx: SmsOtpContext, renderedMessage: string): Promise<void> {
    const mobile = toMsg91Mobile(phone);
    // The template for this PURPOSE (F-11), else — sign-in class, or outside production — the sign-in template for the caller's locale.
    const templateId = resolveMsg91TemplateId(this.cfg, ctx);
    await this.metered(renderedMessage, () => this.resilience.run<void>(DEP, async () => {
      const url = `${this.cfg.baseUrl.replace(/\/$/, '')}/api/v5/otp`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authkey: this.cfg.authKey },
        body: JSON.stringify({
          template_id: templateId,
          sender: this.cfg.senderId,
          mobile,
          otp: ctx.code,                       // our code; the DLT template renders it
          otp_expiry: String(ctx.ttlMin),
        }),
      });
      const out = (await res.json().catch(() => ({}))) as { type?: string; message?: string };
      // MSG91 returns 200 with {type:'success'|'error'}. Treat non-success as a failure (retryable by breaker).
      if (!res.ok || out?.type === 'error') {
        // never include the code; `out.message` is provider status text, not PII
        throw new Error(`msg91 otp send failed (${res.status}): ${out?.message ?? 'unknown'}`);
      }
    }, { retries: 1 })); // idempotent enough (provider de-dupes per mobile window); no fallback → throws on failure
    this.log.debug(`otp dispatched via msg91 (${ctx.purpose})`); // no phone, no code
  }

  /**
   * PC-56 NOTIFY-1b (F-4) · THE INVITE SMS, ON A DLT TEMPLATE. `send()` refuses free text (above), so before this wave every staff and partner
   * invite under MSG91 was recorded `sms_failed`. Now it goes through MSG91's transactional (flow) API: the purpose's own registered template
   * id, the variables by name — never the rendered words. No template id configured ⇒ refused by name (thrown; the invite records it).
   */
  async sendTemplated(phone: string, ctx: SmsTemplatedContext, renderedMessage: string): Promise<void> {
    const templateId = this.cfg.templateIdByTemplatePurpose?.[ctx.purpose];
    if (!templateId) throw Object.assign(new Error(`Msg91SmsSender: no DLT template configured for "${ctx.purpose}" (MSG91_TEMPLATE_ID_${ctx.purpose.toUpperCase()})`), { code: 'no_template' });
    await this.metered(renderedMessage, () => this.resilience.run<void>(DEP, async () => {
      const out = await msg91FlowSend({ authKey: this.cfg.authKey, senderId: this.cfg.senderId, baseUrl: this.cfg.baseUrl }, { templateId, mobile: phone, variables: ctx.variables });
      if (out.status !== 'accepted') throw Object.assign(new Error(`msg91 template send rejected (${out.httpStatus}): ${out.reason}`), { code: out.reason });
    }, { retries: 1 }));
    this.log.debug(`templated sms dispatched via msg91 (${ctx.purpose})`); // no phone, no variables
  }
}
