// apps/worker/src/jobs/pending-plan-change.job.ts · the day a scheduled downgrade actually happens (PC-56 TENANT-1d-2).
//
// **0126 CREATED THE POINTER AND NOTHING EVER FOLLOWED IT.** The migration added `pending_plan_id`,
// `pending_effective_date`, `pending_price_minor`, `pending_reason` and an index whose own comment reads "the worker's
// sweep: which subscriptions have a change due today". There was no worker. So a downgrade a tenant was SHOWN a date for
// ("Downgrade takes effect 01 Aug") would have sat on the row for ever — still on Growth in October, still charged Growth's
// price, with a console cheerfully repeating the August date.
//
// That is the "status column recording an act no code performs" shape again, and it is worse here than usual because the
// tenant was given a date and a price.
//
// **THIS IS A WORKER JOB, NOT AN api-SIDE ONE, BECAUSE THE api-SIDE JOBS DO NOT RUN.** `apps/api/src/modules/tenancy/jobs/`
// holds four classes — trial expiry, grace period, renewal invoices, usage alerts — and none of them is registered
// anywhere: this runtime deliberately takes only pg-native jobs (see WORKER-RUNTIME.md "Deferred: domain-handler jobs").
// Writing a fifth unregistered class would have produced a scheduled downgrade that still never applied, which is exactly
// the defect being fixed. The trade is real and stated: this job speaks SQL rather than reusing the repository.
//
// PC-56 FOLLOW-10b P-1 · BUILT, DARK, BEHIND `plan_downgrade_apply` (0267, seeded OFF). MONEY-ADJACENT: a downgrade lowers the price
// every later invoice is raised at, so the day it applies is the founder's (Law 9 list). Until FOLLOW-10b this job raised a swallowed
// 42501 every hour (kv_relay held nothing on subscription_plan_changes: FOLLOW-6 M-1), so no scheduled downgrade has ever applied.
// 0267 grants exactly what the statements below need. The FLAG IS READ FIRST, before any other statement: while it is OFF the job
// touches no subscription and no plan-change row, raises nothing, and says so by name (gauge `kv_plan_downgrade_switched_off` = 1,
// counter `worker_plan_changes_skipped_total{reason="plan_downgrade_apply_off"}`, and a log line "skipped: plan_downgrade_apply OFF"),
// which is strictly quieter than the hourly refusal it replaces. HOW a downgrade applies is unchanged — that is the founder's call.
// Before switching it ON: run `node db/scripts/report-pending-plan-changes.js` (read-only) and review the backlog it lists; credits for
// past over-charges are a separate founder decision (docs/production-backlog/LAUNCH-FLAGS.md).
//
// PC-56 FOLLOW-14 F13-3 · THE NOTICE REACHES THE TENANT'S OWNERS. `tenancy.plan_change_applied` named no person, so it reached nobody.
// Additively, inside the same transaction as the move, the payload now carries:
//   • `recipientUserIds` — the tenant's owners: its active, unsuspended `tenant_admin` holders (the setting-governance definition, 0192),
//     read on this kv_relay client through the SELECT it already holds on user_tenant_roles / roles / tenant_member_suspensions (0149);
//   • `fromPlanName`, `toPlanName` — plans.default_name for the plan left and the plan taken (0271 grants kv_relay SELECT on exactly
//     plans (id, default_name): the worker holds no other role, so the names could not be read without it; never a price column);
//   • `fromPlanId`, `effectiveOn` (DD/MM/YYYY, the copy's date).
// The notification map routes it to `tenant.plan_change_applied` (catalogue 0271, push + in-app × en / hi / gu in seed core/0007). The
// copy names the old plan, the new plan and the date; it never shows a price. Still dark: nothing runs while the flag is OFF.
import { Job, JobCtx } from './index';

/** Subscriptions per tick. Bounded so a backlog cannot hold the leader lock. */
const CLAIM_LIMIT = 200;

/** PC-56 FOLLOW-10b P-1: the kill-switch (0267, OFF). Platform-wide, like `media_storage_purge`: ON only when enabled at 100 % with no
 *  targeting rules — a downgrade sweep has no tenant to target, so a partial rollout reads as OFF rather than as a lottery. */
export const PLAN_DOWNGRADE_APPLY_FLAG = 'plan_downgrade_apply';

export type PendingPlanChangeReport =
  | { status: 'switched_off'; reason: 'plan_downgrade_apply_off' }
  | { status: 'ran'; applied: number; failed: number };

/** One tick. Exported (and returning a report) so the kv_relay spec can read what it did. */
export async function runPendingPlanChange({ client, metrics }: JobCtx): Promise<PendingPlanChangeReport> {
  const flag = await client.query<{ on: boolean }>(
    `SELECT (is_enabled AND rollout_pct >= 100 AND rules = '{}'::jsonb) AS on
       FROM feature_flags WHERE key = $1 AND deleted_at IS NULL`, [PLAN_DOWNGRADE_APPLY_FLAG]);
  if (flag.rows[0]?.on !== true) {
    metrics.setGauge('kv_plan_downgrade_switched_off', 1);
    metrics.inc('worker_plan_changes_skipped_total', { reason: 'plan_downgrade_apply_off' });
    console.info('[pending-plan-change] skipped: plan_downgrade_apply OFF');
    return { status: 'switched_off', reason: 'plan_downgrade_apply_off' };
  }
  metrics.setGauge('kv_plan_downgrade_switched_off', 0);
  return applyDue({ client, metrics });
}

export const pendingPlanChangeJob: Job = {
  name: 'pending-plan-change',
  // Hourly. The unit of a scheduled change is a DAY, so a few minutes' latency on the first of the month is invisible to
  // the tenant, while a per-minute sweep would run 1,440 times a day to do nothing 1,439 of them.
  intervalSec: 3600,

  async run(ctx: JobCtx): Promise<void> { await runPendingPlanChange(ctx); },
};

async function applyDue({ client, metrics }: JobCtx): Promise<PendingPlanChangeReport> {
  const today = new Date().toISOString().slice(0, 10);

  // The partial index 0126 created is exactly this predicate, so the scan costs nothing on the 99.9% of subscriptions
  // with nothing scheduled.
  const due = await client.query<{ id: string; tenant_id: string; plan_id: string; pending_plan_id: string; price: string; eff: string }>(
    `SELECT id, tenant_id, plan_id, pending_plan_id, pending_price_minor::text AS price,
            pending_effective_date::text AS eff
       FROM subscriptions
      WHERE pending_plan_id IS NOT NULL
        AND pending_effective_date <= $1::date
        AND deleted_at IS NULL
      ORDER BY pending_effective_date
      LIMIT $2`, [today, CLAIM_LIMIT]);

  let applied = 0; let failed = 0;

  for (const d of due.rows) {
    try {
      await client.query('BEGIN');

      // **THE MOVE AND THE CLEARING ARE ONE STATEMENT.** If the plan moved and the pointer survived, the next tick would
      // apply it again and stamp a second audit row telling the tenant it happened twice. If the pointer cleared and the
      // plan did not move, the downgrade is lost silently — the failure a tenant finds in their next invoice. And
      // `pending_plan_id IS NOT NULL` in the WHERE is what makes two overlapping ticks safe: the loser updates nothing.
      const moved = await client.query(
        `UPDATE subscriptions
            SET plan_id = pending_plan_id,
                price_minor = pending_price_minor,
                pending_plan_id = NULL, pending_price_minor = NULL,
                pending_effective_date = NULL, pending_reason = NULL,
                updated_at = now()
          WHERE id = $1 AND pending_plan_id IS NOT NULL AND pending_effective_date <= $2::date`,
        [d.id, today]);

      if ((moved.rowCount ?? 0) === 0) { await client.query('ROLLBACK'); continue; }

      // The change row stops being "waiting" and becomes "applied, on this date". Scoped to `applied_at IS NULL` so a
      // re-run cannot re-stamp it, and to `downgrade` because an upgrade was stamped applied when it was invoiced.
      await client.query(
        `UPDATE subscription_plan_changes
            SET applied_at = now()
          WHERE tenant_id = $1 AND subscription_id = $2 AND applied_at IS NULL AND direction = 'downgrade'`,
        [d.tenant_id, d.id]);

      // Law 4: the audit row is inside the same transaction as the act. `actor_user_id` is NULL and `actor_role` is
      // 'system' — the honest answer, because nobody was at a keyboard. The tenant's own decision is in the earlier
      // `subscription.plan_change_scheduled` row, with the reason they were shown.
      await client.query(
        `INSERT INTO audit_log (tenant_id, actor_user_id, actor_role, action, entity_type, entity_id, old_value, new_value, reason)
         VALUES ($1, NULL, 'system', 'subscription.plan_change_applied', 'subscription', $2, $3::jsonb, $4::jsonb, $5)`,
        [d.tenant_id, d.id,
          JSON.stringify({ pendingPlanId: d.pending_plan_id, effectiveDate: d.eff }),
          JSON.stringify({ planId: d.pending_plan_id, priceMinor: d.price }),
          'scheduled plan change reached its effective date']);

      // **THE TENANT IS TOLD.** A plan whose capabilities change overnight is how an FPO discovers on Monday morning that
      // auctions are gone. The event is the notification plane's input; this job sends nothing itself and claims nothing
      // about delivery. FOLLOW-14 F13-3: it names its readers (the tenant's owners) and both plans, additively.
      const owners = await client.query<{ user_id: string }>(
        `SELECT DISTINCT utr.user_id::text AS user_id FROM user_tenant_roles utr JOIN roles ro ON ro.id = utr.role_id
          WHERE utr.tenant_id = $1 AND ro.code = 'tenant_admin' AND utr.is_active AND utr.deleted_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM tenant_member_suspensions s WHERE s.tenant_id = utr.tenant_id AND s.user_id = utr.user_id AND s.lifted_at IS NULL AND s.deleted_at IS NULL)
          ORDER BY 1`, [d.tenant_id]);
      const names = await client.query<{ id: string; default_name: string }>(
        `SELECT id::text AS id, default_name FROM plans WHERE id = ANY($1::uuid[])`, [[d.plan_id, d.pending_plan_id]]);
      const nameOf = (id: string) => names.rows.find((p) => p.id === id)?.default_name ?? null;
      await client.query(
        `INSERT INTO outbox_events (tenant_id, aggregate_type, aggregate_id, event_type, payload)
         VALUES ($1,'subscription',$2,'tenancy.plan_change_applied',$3::jsonb)`,
        [d.tenant_id, d.id, JSON.stringify({
          v: 1, subscriptionId: d.id, tenantId: d.tenant_id, planId: d.pending_plan_id,
          priceMinor: d.price, effectiveDate: d.eff,
          dedupeKey: `plan_change_applied:${d.id}:${d.eff}`,
          fromPlanId: d.plan_id, fromPlanName: nameOf(d.plan_id), toPlanName: nameOf(d.pending_plan_id),
          effectiveOn: d.eff.split('-').reverse().join('/'),
          recipientUserIds: owners.rows.map((o) => o.user_id),
        })]);

      await client.query('COMMIT');
      applied++;
    } catch {
      // One tenant's failure must not strand the other 199 (Law 12). Counted for the metric, never rethrown: the sweep
      // runs again in an hour, and the pointer is still there because the transaction rolled back.
      await client.query('ROLLBACK').catch(() => undefined);
      failed++;
    }
  }

  metrics.inc('worker_plan_changes_applied_total', undefined, applied);
  // A non-zero value here means a scheduled downgrade did NOT happen on the day the tenant was told it would.
  metrics.inc('worker_plan_changes_failed_total', undefined, failed);
  return { status: 'ran', applied, failed };
}
