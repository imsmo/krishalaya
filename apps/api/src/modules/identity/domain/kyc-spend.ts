// modules/identity/domain/kyc-spend.ts · PC-56 KYC-1a (founder D-2, brief E-10) · WHAT AN IDENTITY CHECK MAY COST, AS PURE RULES.
//
// The platform pays for KYC checks at Stage 1. Every number is a DATABASE SETTING (0254, money_path, maker-checker in the admin realm):
//   • `kyc.max_ekyc_starts_per_user_per_day` (3) — how many verifications ONE person may start in one budget day (IST); the 4th is
//     refused EKYC_DAILY_LIMIT before any provider is called (a start is counted before the call: a call that then fails still cost);
//   • `kyc.daily_cap_paise` and `kyc.price_paise.<check>` — NULL until the founder enters his vendor contract. While a price or the cap
//     is NULL a PAID check is refused by name (kyc_price_unset / kyc_cap_unset) — never run on a guessed price. A free provider (the
//     dev/test sandbox) needs neither.
// The service (`services/kyc-spend.service.ts`) locks one row per (person, day) / (platform, day) in a short transaction of its own.

export const KYC_CHECKS = ['aadhaar_digilocker', 'pan', 'gstin', 'bank_validation'] as const;
export type KycCheck = (typeof KYC_CHECKS)[number];

export const KYC_SPEND_SETTING_KEYS = {
  cap: 'kyc.daily_cap_paise',
  maxStarts: 'kyc.max_ekyc_starts_per_user_per_day',
  timezone: 'kyc.budget_timezone',
  price: (c: KycCheck) => `kyc.price_paise.${c}`,
} as const;

export interface KycSpendSettings { capPaise: number | null; pricePaise: number | null; maxStartsPerDay: number; timezone: string }

/** The paid check an eKYC document type is (DigiLocker for Aadhaar from KYC-1b; PAN verify). */
export function checkForDocType(docType: 'aadhaar' | 'pan' | 'gstin'): KycCheck { return docType === 'aadhaar' ? 'aadhaar_digilocker' : docType; }

/** May this person start one more verification today? `startsSoFar` = the starts already counted for this person, this budget day. */
export function startAllowed(startsSoFar: number, maxStartsPerDay: number): boolean {
  return startsSoFar < Math.max(0, Math.floor(maxStartsPerDay));
}

export type SpendDecision = { kind: 'go'; paise: number } | { kind: 'refuse'; reason: 'kyc_price_unset' | 'kyc_cap_unset' | 'kyc_budget_exhausted' };

/** May a check run, and what does it cost? A free provider always goes (0). A paid one needs a price, a cap, and room under the cap. */
export function spendDecision(s: Pick<KycSpendSettings, 'capPaise' | 'pricePaise'>, spentTodayPaise: number, paid: boolean): SpendDecision {
  if (!paid) return { kind: 'go', paise: 0 };
  if (s.pricePaise == null) return { kind: 'refuse', reason: 'kyc_price_unset' };
  if (s.capPaise == null) return { kind: 'refuse', reason: 'kyc_cap_unset' };
  if (spentTodayPaise + s.pricePaise > s.capPaise) return { kind: 'refuse', reason: 'kyc_budget_exhausted' };
  return { kind: 'go', paise: s.pricePaise };
}

/** The budget day an instant belongs to, in the budget's zone (IST by setting): `YYYY-MM-DD`. */
export function kycBudgetDay(at: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** A setting value read through `kv_platform_setting` (jsonb): a non-negative integer, else NULL. */
export function intSettingOrNull(v: unknown): number | null {
  if (v == null || typeof v === 'object') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}
