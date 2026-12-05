#!/usr/bin/env node
// db/scripts/report-pending-plan-changes.js
// PC-56 FOLLOW-10b P-1 · THE PRE-CHECK BEFORE `plan_downgrade_apply` IS SWITCHED ON. READ-ONLY.
//
// Until FOLLOW-10b no scheduled plan downgrade ever applied (FOLLOW-6 M-1: kv_relay was refused on subscription_plan_changes, every
// hour, silently). Migration 0267 makes the worker's `pending-plan-change` job able to apply them, behind the flag
// `plan_downgrade_apply`, seeded OFF. The FIRST tick after the flag goes ON applies every downgrade whose date has passed — all at once,
// with today's audit row and today's tenant notice. This script lists that backlog first, so a person reviews it before the switch:
//   per overdue scheduled downgrade — tenant id, subscription id, from-plan, to-plan (codes), the scheduled date, days overdue, the two
//   prices (minor units + currency), and whether the waiting `subscription_plan_changes` row exists.
// "Overdue" is exactly the job's own predicate: `pending_plan_id IS NOT NULL AND pending_effective_date <= <as-of> AND deleted_at IS NULL`
// (a date of today is listed with 0 days overdue: the first tick would apply it too).
//
// IT NEVER WRITES. Everything runs inside `BEGIN READ ONLY … ROLLBACK` (PostgreSQL refuses any write in a read-only transaction), and
// db/scripts/__tests__/report-pending-plan-changes.test.js pins that shape. Credits for past over-charges are a separate founder
// decision; this report gives the inputs (dates and both prices) and computes no money.
//
// Usage: node db/scripts/report-pending-plan-changes.js [--as-of YYYY-MM-DD] [--json]
// Connection: MIGRATION_DATABASE_URL or DATABASE_URL (lib/db.js), like every script here. Exit 0 = report printed (even when empty).
'use strict';
const { withClient } = require('./lib/db');
const { parse, helpAndExit } = require('./lib/args');
const { makeLogger } = require('./lib/log');

const HELP = `
report-pending-plan-changes — READ-ONLY list of overdue scheduled plan downgrades (review before switching plan_downgrade_apply ON).
Usage: node db/scripts/report-pending-plan-changes.js [--as-of YYYY-MM-DD] [--json]
  --as-of  the day to measure against (default: today, UTC — the job's own "today")
  --json   print only the rows, as JSON on stdout
Never writes: runs in a READ ONLY transaction that is rolled back.`;

/** The job's own predicate (apps/worker/src/jobs/pending-plan-change.job.ts), read-only, with the names a reviewer needs. */
const OVERDUE_SQL = `
  SELECT s.tenant_id::text                         AS tenant_id,
         s.id::text                                AS subscription_id,
         fp.code                                   AS from_plan,
         tp.code                                   AS to_plan,
         s.pending_effective_date::text            AS scheduled_date,
         ($1::date - s.pending_effective_date)     AS days_overdue,
         s.price_minor::text                       AS from_price_minor,
         s.pending_price_minor::text               AS to_price_minor,
         s.currency_code                           AS currency_code,
         EXISTS (SELECT 1 FROM subscription_plan_changes c
                  WHERE c.tenant_id = s.tenant_id AND c.subscription_id = s.id
                    AND c.applied_at IS NULL AND c.direction = 'downgrade') AS change_row_waiting
    FROM subscriptions s
    LEFT JOIN plans fp ON fp.id = s.plan_id
    LEFT JOIN plans tp ON tp.id = s.pending_plan_id
   WHERE s.pending_plan_id IS NOT NULL
     AND s.pending_effective_date <= $1::date
     AND s.deleted_at IS NULL
   ORDER BY s.tenant_id, s.pending_effective_date, s.id`;

/** Run the report on an open client. Exported for the test. Always READ ONLY, always rolled back. */
async function reportPendingPlanChanges(client, asOf) {
  await client.query('BEGIN READ ONLY');
  try {
    const rows = (await client.query(OVERDUE_SQL, [asOf])).rows.map((r) => ({ ...r, days_overdue: Number(r.days_overdue) }));
    return rows;
  } finally {
    await client.query('ROLLBACK');
  }
}

function todayUtc() { return new Date().toISOString().slice(0, 10); }

async function main() {
  const args = parse();
  if (args.has('help')) helpAndExit(HELP);
  const log = makeLogger('report-pending-plan-changes');
  const asOf = args.get('as-of', todayUtc());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) { log.error('--as-of must be YYYY-MM-DD', { asOf }); process.exitCode = 2; return; }

  const rows = await withClient({ appName: 'kv-report-pending-plan-changes', statementTimeoutMs: 30000, log },
    (client) => reportPendingPlanChanges(client, asOf));

  const tenants = new Set(rows.map((r) => r.tenant_id)).size;
  if (args.has('json')) { process.stdout.write(JSON.stringify({ asOf, tenants, downgrades: rows }, null, 2) + '\n'); process.exitCode = 0; return; }
  log.info('overdue scheduled plan downgrades (read-only; nothing was changed)', { asOf, downgrades: rows.length, tenants });
  for (const r of rows) {
    log.info('overdue downgrade', {
      tenant: r.tenant_id, subscription: r.subscription_id, from: r.from_plan, to: r.to_plan, scheduled: r.scheduled_date,
      days_overdue: r.days_overdue, from_price_minor: r.from_price_minor, to_price_minor: r.to_price_minor, currency: r.currency_code,
      change_row_waiting: r.change_row_waiting,
    });
  }
  process.exitCode = 0;
}

if (require.main === module) {
  main().catch((err) => { makeLogger('report-pending-plan-changes').error('FATAL', { error: err.message }); process.exit(1); });
}

module.exports = { reportPendingPlanChanges, OVERDUE_SQL };
