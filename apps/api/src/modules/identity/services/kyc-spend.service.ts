// modules/identity/services/kyc-spend.service.ts · PC-56 KYC-1a (D-2, E-10) · the per-person daily start limit and the platform's daily
// spend cap on PAID checks — the enforcement point the vendor adapter (KYC-1b) runs through. Each reservation is ONE short transaction
// of its own on one locked row (`kyc_ekyc_daily_starts` per person-day, `kyc_spend_daily` per platform-day), committed BEFORE the
// provider is called, so two pods cannot both take the last start or the last rupee. The decisions are pure (`domain/kyc-spend.ts`).
// No identity number, phone or name is read or written here.
import { Inject, Injectable } from '@nestjs/common';
import { UNIT_OF_WORK, UnitOfWork, TxContext } from '../../../core/database/unit-of-work';
import { KYC_SPEND_SETTING_KEYS, KycCheck, intSettingOrNull, kycBudgetDay, spendDecision, startAllowed } from '../domain/kyc-spend';
import { EkycDailyLimitError, KycSpendRefusedError } from '../domain/identity.errors';

export const KYC_SPEND_GATE = Symbol('KYC_SPEND_GATE');

/** The port the eKYC service depends on (a module's unit tests pass a fake). Both THROW the typed refusal. */
export interface KycSpendGate {
  reserveStart(tenantId: string, userId: string, at?: Date): Promise<void>;
  reserveSpend(tenantId: string, check: KycCheck, paid: boolean, at?: Date): Promise<{ paise: number }>;
}

@Injectable()
export class KycSpendService implements KycSpendGate {
  constructor(@Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork) {}

  private async setting(tx: TxContext, key: string): Promise<unknown> {
    const r = await tx.query<{ v: unknown }>(`SELECT kv_platform_setting($1) AS v`, [key]);
    return r.rows[0]?.v ?? null;
  }
  private async zone(tx: TxContext): Promise<string> {
    const tz = await this.setting(tx, KYC_SPEND_SETTING_KEYS.timezone);
    return typeof tz === 'string' && tz.length > 0 ? tz : 'Asia/Kolkata';
  }

  /** Count one eKYC start for this person today, or refuse EKYC_DAILY_LIMIT (the refusal is counted too). */
  async reserveStart(tenantId: string, userId: string, at: Date = new Date()): Promise<void> {
    const out = await this.uow.run(tenantId, async (tx) => {
      // A missing limit row means 0254 is not applied: FAIL CLOSED (a limit of 0 refuses every start).
      const max = intSettingOrNull(await this.setting(tx, KYC_SPEND_SETTING_KEYS.maxStarts)) ?? 0;
      const day = kycBudgetDay(at, await this.zone(tx));
      await tx.query(`INSERT INTO kyc_ekyc_daily_starts (user_id, day) VALUES ($1, $2::date) ON CONFLICT (user_id, day) DO NOTHING`, [userId, day]);
      const r = await tx.query<{ starts: number }>(`SELECT starts FROM kyc_ekyc_daily_starts WHERE user_id = $1 AND day = $2::date FOR UPDATE`, [userId, day]);
      const starts = Number(r.rows[0]?.starts ?? 0);
      if (!startAllowed(starts, max)) {
        await tx.query(`UPDATE kyc_ekyc_daily_starts SET refused = refused + 1, updated_at = now() WHERE user_id = $1 AND day = $2::date`, [userId, day]);
        return { ok: false as const, max };
      }
      await tx.query(`UPDATE kyc_ekyc_daily_starts SET starts = starts + 1, updated_at = now() WHERE user_id = $1 AND day = $2::date`, [userId, day]);
      return { ok: true as const, max };
    }, { userId });
    if (!out.ok) throw new EkycDailyLimitError(out.max);
  }

  /** Reserve the cost of one check against the platform's day, or refuse by name. A free provider reserves nothing. */
  async reserveSpend(tenantId: string, check: KycCheck, paid: boolean, at: Date = new Date()): Promise<{ paise: number }> {
    if (!paid) return { paise: 0 };
    const out = await this.uow.run(tenantId, async (tx) => {
      const capPaise = intSettingOrNull(await this.setting(tx, KYC_SPEND_SETTING_KEYS.cap));
      const pricePaise = intSettingOrNull(await this.setting(tx, KYC_SPEND_SETTING_KEYS.price(check)));
      const day = kycBudgetDay(at, await this.zone(tx));
      await tx.query(`INSERT INTO kyc_spend_daily (day) VALUES ($1::date) ON CONFLICT (day, scope) DO NOTHING`, [day]);
      const r = await tx.query<{ estimated_paise: string }>(`SELECT estimated_paise FROM kyc_spend_daily WHERE day = $1::date AND scope = 'platform' FOR UPDATE`, [day]);
      const d = spendDecision({ capPaise, pricePaise }, Number(r.rows[0]?.estimated_paise ?? 0), true);
      if (d.kind === 'refuse') {
        await tx.query(`UPDATE kyc_spend_daily SET refused = refused + 1, updated_at = now() WHERE day = $1::date AND scope = 'platform'`, [day]);
        return d;
      }
      await tx.query(`UPDATE kyc_spend_daily SET checks = checks + 1, estimated_paise = estimated_paise + $2, updated_at = now() WHERE day = $1::date AND scope = 'platform'`, [day, d.paise]);
      return d;
    });
    if (out.kind === 'refuse') throw new KycSpendRefusedError(out.reason);
    return { paise: out.paise };
  }
}
