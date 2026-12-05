// modules/catalogue/repositories/regulated-rule.repository.ts · READ-ONLY regulated-input rules (GLOBAL master,
// no tenant_id — WRITTEN in apps/admin-api, Law 11). Replica reads (CQRS). Resolves the rules applying to a
// product OR its category branch (incl. inherited ancestors via ltree), filtered to the effective window + region
// in SQL; the domain entity re-checks effectiveness/region (defence in depth). Bounded LIMIT.
import { Inject, Injectable } from '@nestjs/common';
import { READ_REPLICA, ReadReplicaProvider } from '../../../core/database/read-replica.provider';
import { RegulatedRule, RuleType } from '../domain/regulated-rule.entity';
import { pgDate } from '../../../core/database/pg-date';
import { civilDay, civilDaySql, INDIA_ZONE } from '../../../core/time/civil-day';
// [PC-56 TENANT-6b-1] `date` columns are read through core/database/pg-date. The shape this file used —
// `String(row.some_date).slice(0, 10)` — yields "Mon Jul 13" for the JS Date node-pg hands back for a `date`
// (oid 1082), in EVERY timezone. Verified against the live schema: every column it was applied to here is a
// `date`. `pgDate` returns the calendar day PostgreSQL holds and passes an already-formatted string through.

const COLS = `id, product_id, category_id, rule_type, region_id, payload, effective_from, effective_to`;
const toDomain = (r: any): RegulatedRule => new RegulatedRule({
  id: r.id, productId: r.product_id ?? null, categoryId: r.category_id ?? null, ruleType: r.rule_type as RuleType,
  regionId: r.region_id ?? null, payload: r.payload ?? {}, effectiveFrom: pgDate(r.effective_from), effectiveTo: r.effective_to ? pgDate(r.effective_to) : null,
});
const MAX = 200;
/** Only reached when no rule matched, so nothing is judged on it; it keeps the return shape total. */
const civilDayFallback = () => civilDay(INDIA_ZONE);

@Injectable()
export class RegulatedRuleRepository {
  constructor(@Inject(READ_REPLICA) private readonly replica: ReadReplicaProvider) {}

  /** Rules for a product and/or its category branch (ancestors included via ltree), in force on TODAY'S INDIAN CALENDAR DAY, for a
   *  region. Returns the rules AND the day they were judged on, so the entity's re-check uses the very same day (never a second clock).
   *
   *  PC-56 FOLLOW-1d (D-2, F-8): "today" was `new Date().toISOString().slice(0, 10)` — the day in Greenwich, one behind India from
   *  00:00 to 05:30 IST, so a national rule effective today was not enforced for 5.5 hours a day. It is now the DATABASE clock read in
   *  Asia/Kolkata, `(now() AT TIME ZONE 'Asia/Kolkata')::date`: independent of the process TZ and of the session's `timezone`.
   *  Why IST and not a per-tenant zone: there is no `tenants.timezone` column (0157's header), and these rules carry no country —
   *  they are Indian regulations (region_id → Indian states) — so the jurisdiction's day is India's. */
  async resolve(tenantId: string, q: { productId?: string; categoryId?: string; regionId?: string }): Promise<{ day: string; rules: RegulatedRule[] }> {
    const ex = this.replica.forTenant(tenantId);
    const r = await ex.query(
      `SELECT ${COLS}, to_char(${civilDaySql(INDIA_ZONE)}, 'YYYY-MM-DD') AS civil_day FROM regulated_product_rules
        WHERE deleted_at IS NULL
          AND effective_from <= ${civilDaySql(INDIA_ZONE)} AND (effective_to IS NULL OR effective_to >= ${civilDaySql(INDIA_ZONE)})
          AND ($3::uuid IS NULL OR region_id IS NULL OR region_id = $3)
          AND (
            ($1::uuid IS NOT NULL AND product_id = $1)
            OR ($2::uuid IS NOT NULL AND category_id IN (
              SELECT anc.id FROM categories anc
              WHERE anc.path @> (SELECT path FROM categories WHERE id = $2) AND anc.deleted_at IS NULL))
          )
        ORDER BY rule_type ASC, id ASC LIMIT ${MAX}`,
      [q.productId ?? null, q.categoryId ?? null, q.regionId ?? null]);
    // now() is the transaction's start instant, so every occurrence above (and civil_day) is ONE day. No rows → no day needed.
    const day = r.rows.length ? String(r.rows[0].civil_day) : civilDayFallback();
    return { day, rules: r.rows.map(toDomain) };
  }
}
