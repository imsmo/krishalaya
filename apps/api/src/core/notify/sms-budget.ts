// core/notify/sms-budget.ts · PC-56 NOTIFY-1b · THE PLATFORM'S DAILY SMS BUDGET (founder D-7 / D-8, survey F-9 / C-10).
//
// `SMS_DAILY_BUDGET_PAISE` was read by nothing: with transactional SMS on, a fan-out bug or a broadcast would have been a cost bomb.
// Now every SMS the platform sends — a notice (the notification dispatch job), a delivery / pickup code (logistics), an invite code
// (identity, partner-console) — asks THIS service first, and the answer is a database fact:
//
//   • the cap, the alert threshold, the price per segment and the zone that defines "a day" are PLATFORM SETTINGS (0252, Law 6 —
//     `kv_platform_setting`), changeable in the admin realm without a release;
//   • the day's estimated spend is ONE ROW in `sms_spend_daily`, locked and moved in a short transaction of its own (row lock —
//     two pods cannot both spend the last rupee), and given back (`release`) when the send fails;
//   • at the cap only `code` and `security` SMS still go (D-8); every other SMS is refused `budget`. While the price is NULL (the
//     founder has not entered his MSG91 contract price) a non-exempt SMS cannot be costed and is refused `price_unset` — by name,
//     never by guessing a price; exempt SMS still go (their segments are counted, their cost is unknown and recorded as 0);
//   • the ops alerts at the threshold (80 %) and at the cap fire ONCE per budget day: the day row's `alert_threshold_at` /
//     `alert_cap_at` are set in the same locked transaction, and the notice row (`platform_ops_notices`, the admin realm's queue) is
//     idempotent on (kind, a ref derived from the day).
//
// The estimate is segments × price (GSM-7 160 / 153 per segment; Unicode — every Hindi or Gujarati SMS — 70 / 67, MC:1544), from the
// RENDERED text. It is an estimate, never an invoice. Nothing here logs a phone number or a message.
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { UNIT_OF_WORK, UnitOfWork, TxContext } from '../database/unit-of-work';
import { METRICS, Metrics } from '../observability/metrics';
import { segmentsFor } from './sms-segments';

export const SMS_BUDGET = Symbol('SMS_BUDGET');

/** 0252's `notification_events.sms_budget_class`: what still goes at the cap. */
export type SmsBudgetClass = 'notice' | 'security' | 'code';
export const SMS_BUDGET_CLASSES: readonly SmsBudgetClass[] = ['notice', 'security', 'code'];
export const SMS_BUDGET_SETTING_KEYS = {
  cap: 'notify.sms_daily_cap_paise',
  threshold: 'notify.sms_alert_threshold_pct',
  price: 'notify.sms_price_paise_per_segment',
  timezone: 'notify.sms_budget_timezone',
} as const;

export interface BudgetSettings { capPaise: number; thresholdPct: number; pricePaisePerSegment: number | null; timezone: string }
export interface SmsReservation { day: string; paise: number; segments: number; exempt: boolean }
export type SmsBudgetDecision =
  | { kind: 'send'; reservation: SmsReservation }
  | { kind: 'refuse'; reason: 'budget' | 'price_unset' };

/** The gate the senders depend on (a port, so a module's own unit tests pass a fake). */
export interface SmsBudgetGate {
  reserve(i: { cls: SmsBudgetClass; text: string; at?: Date }): Promise<SmsBudgetDecision>;
  release(r: SmsReservation): Promise<void>;
}

/* ---------------------------------------------------------------------------------------------------------- */
/* PURE                                                                                                       */
/* ---------------------------------------------------------------------------------------------------------- */

export function isExempt(cls: SmsBudgetClass): boolean { return cls === 'code' || cls === 'security'; }

export function asBudgetClass(v: unknown): SmsBudgetClass {
  return (SMS_BUDGET_CLASSES as readonly unknown[]).includes(v) ? (v as SmsBudgetClass) : 'notice';
}

/** The budget day an instant belongs to, in the budget's zone (IST by setting): `YYYY-MM-DD`. */
export function budgetDayOf(at: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Billable segments for a rendered SMS (at least one — a send is never free). */
export function billableSegments(text: string): number { return Math.max(1, segmentsFor(text).segments); }

/** May this SMS go, and what does it cost? Exempt classes always go (D-8); a notice needs a price and room under the cap. */
export function decide(s: BudgetSettings, spentPaise: number, cls: SmsBudgetClass, segments: number):
  { kind: 'send'; paise: number } | { kind: 'refuse'; reason: 'budget' | 'price_unset' } {
  const exempt = isExempt(cls);
  if (s.pricePaisePerSegment == null) return exempt ? { kind: 'send', paise: 0 } : { kind: 'refuse', reason: 'price_unset' };
  const paise = segments * s.pricePaisePerSegment;
  if (!exempt && spentPaise + paise > s.capPaise) return { kind: 'refuse', reason: 'budget' };
  return { kind: 'send', paise };
}

/** Which alerts this spend crosses (each fires once per day — the caller holds the day row's two timestamps). */
export function crossings(s: BudgetSettings, afterPaise: number, already: { threshold: boolean; cap: boolean }, refusedAtCap = false): { threshold: boolean; cap: boolean } {
  const thresholdPaise = Math.floor((s.capPaise * s.thresholdPct) / 100);
  const cap = !already.cap && (afterPaise >= s.capPaise || refusedAtCap);
  const threshold = !already.threshold && (afterPaise >= thresholdPaise || cap);
  return { threshold, cap };
}

/** A stable uuid-shaped ref for "this kind of notice, this day" — the notice queue is idempotent on (kind, ref_id). */
export function derivedRef(seed: string): string {
  const h = createHash('sha256').update(seed).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function intOrNull(v: unknown): number | null {
  if (v == null) return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

/* ---------------------------------------------------------------------------------------------------------- */
/* THE SERVICE                                                                                                */
/* ---------------------------------------------------------------------------------------------------------- */

@Injectable()
export class SmsBudgetService implements SmsBudgetGate {
  private readonly log = new Logger('SmsBudget');
  constructor(
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(METRICS) private readonly metrics: Metrics,
    @Optional() private readonly clock?: () => Date,
  ) {}

  async settings(tx: TxContext): Promise<BudgetSettings> {
    const r = await tx.query<{ cap: unknown; pct: unknown; price: unknown; tz: unknown }>(
      `SELECT kv_platform_setting($1) AS cap, kv_platform_setting($2) AS pct, kv_platform_setting($3) AS price, kv_platform_setting($4) AS tz`,
      [SMS_BUDGET_SETTING_KEYS.cap, SMS_BUDGET_SETTING_KEYS.threshold, SMS_BUDGET_SETTING_KEYS.price, SMS_BUDGET_SETTING_KEYS.timezone]);
    const row = r.rows[0] ?? { cap: null, pct: null, price: null, tz: null };
    const cap = intOrNull(row.cap);
    // A missing cap row means 0252 is not applied: FAIL CLOSED — a cap of zero refuses every notice (codes still go).
    return {
      capPaise: cap ?? 0,
      thresholdPct: intOrNull(row.pct) ?? 80,
      pricePaisePerSegment: intOrNull(row.price),
      timezone: typeof row.tz === 'string' && row.tz.length > 0 ? row.tz : 'Asia/Kolkata',
    };
  }

  async reserve(i: { cls: SmsBudgetClass; text: string; at?: Date }): Promise<SmsBudgetDecision> {
    const at = i.at ?? (this.clock ? this.clock() : new Date());
    const segments = billableSegments(i.text);
    const exempt = isExempt(i.cls);
    const out = await this.uow.run('', async (tx) => {
      const s = await this.settings(tx);
      const day = budgetDayOf(at, s.timezone);
      await tx.query(`INSERT INTO sms_spend_daily (day, scope) VALUES ($1::date, 'platform') ON CONFLICT (day, scope) DO NOTHING`, [day]);
      const row = (await tx.query<{ spent: string; t: Date | null; c: Date | null }>(
        `SELECT estimated_paise::text AS spent, alert_threshold_at AS t, alert_cap_at AS c FROM sms_spend_daily WHERE day = $1::date AND scope = 'platform' FOR UPDATE`, [day])).rows[0];
      const spent = Number(row?.spent ?? 0);
      const already = { threshold: !!row?.t, cap: !!row?.c };
      const d = decide(s, spent, i.cls, segments);
      if (d.kind === 'refuse') {
        await tx.query(`UPDATE sms_spend_daily SET refused = refused + 1, updated_at = now() WHERE day = $1::date AND scope = 'platform'`, [day]);
        if (d.reason === 'budget') await this.alerts(tx, s, day, spent, crossings(s, spent, already, true));
        return { kind: 'refuse', reason: d.reason } as SmsBudgetDecision;
      }
      const after = spent + d.paise;
      await tx.query(
        `UPDATE sms_spend_daily SET estimated_paise = estimated_paise + $2, segments = segments + $3, sends = sends + 1,
                exempt_sends = exempt_sends + $4, updated_at = now() WHERE day = $1::date AND scope = 'platform'`,
        [day, d.paise, segments, exempt ? 1 : 0]);
      await this.alerts(tx, s, day, after, crossings(s, after, already));
      return { kind: 'send', reservation: { day, paise: d.paise, segments, exempt } } as SmsBudgetDecision;
    }, { userId: undefined });
    this.metrics.inc('notify.sms_budget', { cls: i.cls, outcome: out.kind === 'send' ? 'send' : out.reason });
    return out;
  }

  /** A send that did not happen gives its estimate back (a transient failure re-reserves on its next attempt). */
  async release(r: SmsReservation): Promise<void> {
    await this.uow.run('', (tx) => tx.query(
      `UPDATE sms_spend_daily SET estimated_paise = GREATEST(0, estimated_paise - $2), segments = GREATEST(0, segments - $3),
              sends = GREATEST(0, sends - 1), exempt_sends = GREATEST(0, exempt_sends - $4), updated_at = now()
        WHERE day = $1::date AND scope = 'platform'`, [r.day, r.paise, r.segments, r.exempt ? 1 : 0]), { userId: undefined });
  }

  private async alerts(tx: TxContext, s: BudgetSettings, day: string, spentPaise: number, x: { threshold: boolean; cap: boolean }): Promise<void> {
    const fire = async (kind: 'sms_budget_80' | 'sms_budget_100', column: 'alert_threshold_at' | 'alert_cap_at') => {
      // the day row is locked: the timestamp makes "once per day" a fact; the notice is idempotent on (kind, ref) besides
      const moved = await tx.query(`UPDATE sms_spend_daily SET ${column} = now() WHERE day = $1::date AND scope = 'platform' AND ${column} IS NULL`, [day]);
      if (moved.rowCount !== 1) return;
      // a plain insert under a savepoint (ON CONFLICT would apply the SELECT policy kv_app does not hold — see ops-notice.ts); the day row's
      // timestamp above already makes it once per day, the unique (kind, ref_id) is the backstop and its 23505 never rolls the reservation back
      await tx.query('SAVEPOINT sms_budget_notice');
      try {
        await tx.query(
          `INSERT INTO platform_ops_notices (tenant_id, kind, ref_id, summary) VALUES (NULL, $1, $2::uuid, $3::jsonb)`,
          [kind, derivedRef(`${kind}:${day}`), JSON.stringify({ day, spentPaise, capPaise: s.capPaise, thresholdPct: s.thresholdPct })]);
        await tx.query('RELEASE SAVEPOINT sms_budget_notice');
      } catch (e) {
        await tx.query('ROLLBACK TO SAVEPOINT sms_budget_notice');
        if ((e as { code?: string })?.code !== '23505') throw e;
      }
      this.metrics.inc('notify.sms_budget_alert', { kind });
      this.log.error(`SMS budget ${kind === 'sms_budget_80' ? `reached ${s.thresholdPct}%` : 'reached the cap'} for ${day}: ~${spentPaise} of ${s.capPaise} paise (ops notice raised)`);
    };
    if (x.threshold) await fire('sms_budget_80', 'alert_threshold_at');
    if (x.cap) await fire('sms_budget_100', 'alert_cap_at');
  }
}
