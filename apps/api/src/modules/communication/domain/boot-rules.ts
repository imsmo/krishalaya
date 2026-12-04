// modules/communication/domain/boot-rules.ts · PC-56 NOTIFY-1b (E-9) · WHAT PRODUCTION REFUSES TO START WITH.
//
// Configuration-only rules live in AppConfig (secrets, SES keys, the DLR secret). These three need the DATABASE, so CommunicationModule
// asks at boot and this pure function decides (unit-pinned):
//   • an ACTIVE, SERVING platform EMAIL template exists and no SES sender is configured → REFUSE: every such notice would be written
//     `failed · channel_unavailable` in production and nobody would know why;
//   • an active, serving platform SMS NOTICE template exists and no MSG91 transactional sender is configured → REFUSE, the same reason;
//   • `notify.sms_price_paise_per_segment` is unset → LOUD (log.error), not a refusal: every non-exempt SMS is `suppressed · price_unset`
//     until the founder enters the price (the codes still go), which is the safe state, not a broken one.
// Outside production nothing is refused (the legacy inline gateway carries dev and test).
export interface BootFacts { isProd: boolean; servingEmailTemplates: number; servingSmsNoticeTemplates: number; hasEmailSender: boolean; hasSmsSender: boolean; smsPriceSet: boolean }
export interface BootVerdict { refuse: string[]; warn: string[] }

export function notifyBootVerdict(f: BootFacts): BootVerdict {
  const v: BootVerdict = { refuse: [], warn: [] };
  if (!f.isProd) return v;
  if (f.servingEmailTemplates > 0 && !f.hasEmailSender) v.refuse.push(`${f.servingEmailTemplates} active email template(s) serve and EMAIL_PROVIDER is not ses (with SES_FROM_ADDRESS) — every email notice would fail channel_unavailable`);
  if (f.servingSmsNoticeTemplates > 0 && !f.hasSmsSender) v.refuse.push(`${f.servingSmsNoticeTemplates} active SMS notice template(s) serve and no MSG91 transactional sender is configured (SMS_PROVIDER=msg91 + MSG91_AUTH_KEY)`);
  if (!f.smsPriceSet) v.warn.push('notify.sms_price_paise_per_segment is unset: every non-exempt SMS notice is suppressed · price_unset until the founder sets it (codes and security notices still send)');
  return v;
}
