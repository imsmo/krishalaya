// modules/identity/events/handlers/fund-account-validation.webhook.ts · PC-56 KYC-1b (E-3) · fund_account.validation.completed / .failed.
// Registered into core's RazorpayX event registry: the payments webhook handler verifies the HMAC over the RAW body FIRST (the existing
// RazorpayX signing — RAZORPAYX_WEBHOOK_SECRET) and only then hands the parsed body here. The documented payload is
// `payload["fund_account.validation"].entity`; anything else is ignored. The answer names no person and no bank name.
import { BankValidationService } from '../../services/bank-validation.service';
import { mapFavEntity } from '../../gateway/fund-account-validation.port';

export const FAV_WEBHOOK_EVENTS = ['fund_account.validation.completed', 'fund_account.validation.failed'] as const;

export function favWebhookDelegate(svc: BankValidationService) {
  return async (body: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const entity = (body?.payload as Record<string, any> | undefined)?.['fund_account.validation']?.entity;
    const fav = mapFavEntity(entity);
    if (!fav) return { ignored: true };
    const out = await svc.applyWebhook(fav);
    return out.outcome === 'ignored' ? { ignored: true } : { validation: out.outcome, status: out.status };
  };
}
