#!/usr/bin/env node
// db/scripts/backfill-settlement-statements.js
// PC-56 FOLLOW-15 R-3 · THE OWNER-RUN SETTLEMENT BACKFILL. DOCUMENTS ONLY. A DRY RUN UNLESS `--apply`.
//
// The nightly `settlement-statements` clock (behind `settlement_statements_nightly`, 0270) statements YESTERDAY'S India calendar day and
// never anything older (FOLLOW-14 F13-2), so settlement lines written before it went ON stay open. The lead's decision (founder delegation
// 2026-12-06): no automatic backfill — this script, run by the owner, once the nightly flag is ON:
//   • DRY RUN (the default): inside `BEGIN READ ONLY … ROLLBACK` it lists the backlog — per IST day (oldest first), per (tenant, seller),
//     the open lines and their gross, and whether the tenant is cycle-owned (then the backfill SKIPS it: never both, FOLLOW-11). It writes
//     nothing; db/scripts/__tests__/backfill-settlement-statements.test.js pins that.
//   • `--apply`: REFUSED (exit 3, nothing written, nothing loaded) unless `settlement_statements_nightly` is ON in the database — read from
//     feature_flags, platform-shaped like FlagsService.isEnabled(key) with no tenant: is_enabled, a 100 % rollout and no plan / country rule.
//     Then it walks the backlog's IST days OLDEST FIRST through the nightly job's OWN path (apps/api
//     modules/payments/jobs/settlement-statements-backfill.ts → SettlementStatementsJob → SettlementStatementService.generate, basis
//     `ist_day`, audit actor NULL / system), which skips every cycle-owned tenant. Idempotent: a re-run creates nothing new.
//   • `--until YYYY-MM-DD` (an IST day, inclusive) defaults to the day BEFORE YESTERDAY in India: yesterday is the nightly job's, and a
//     later `--until` is refused (exit 2).
// It writes settlement_statements, settlement_lines.statement_id and audit_log only — never a ledger, wallet or payout row.
// Run it as the OWNER (MIGRATION_DATABASE_URL; settlement_lines is FORCE RLS): `sees_every_tenant` says whether this connection can see
// every tenant. With DATABASE_URL also set, the statements are written through it (kv_app, the app's own unit of work); otherwise as the
// owner. `--apply` loads the api's TypeScript through ts-node (a dev dependency at the repo root), so run it from a repo checkout.
//
// Usage: node db/scripts/backfill-settlement-statements.js [--until YYYY-MM-DD] [--apply] [--json]
'use strict';
const path = require('node:path');
const { withClient } = require('./lib/db');
const { parse, helpAndExit } = require('./lib/args');
const { makeLogger } = require('./lib/log');

const HELP = `
backfill-settlement-statements — owner-run backfill of settlement statements (documents only) for the IST days the nightly clock never reads.
Usage: node db/scripts/backfill-settlement-statements.js [--until YYYY-MM-DD] [--apply] [--json]
  --until  the last India (IST) day to statement, inclusive (default and latest: the day before yesterday in India — yesterday is the
           nightly job's)
  --apply  write the statements (refused unless settlement_statements_nightly is ON). Without it: a read-only dry run.
  --json   print only the result, as JSON on stdout`;

const NIGHTLY_FLAG = 'settlement_statements_nightly';

/** Can this connection see every tenant's rows (FORCE RLS)? */
const ROLE_SQL = `SELECT (r.rolsuper OR r.rolbypassrls) AS sees_every_tenant FROM pg_roles r WHERE r.rolname = current_user`;

/** The nightly flag's row, as stored. */
const FLAG_SQL = `SELECT f.is_enabled, f.rollout_pct, f.rules FROM feature_flags f WHERE f.key = $1 AND f.deleted_at IS NULL`;

/** The backlog: open lines up to the end of IST day `until`, per IST day and (tenant, seller), with the never-both answer per tenant
 *  (report-settlement-statements-nightly.js's CTE: OFF ⇒ no tenant; allow-list ⇒ that tenant; 100 % with no rule ⇒ every tenant; a plan /
 *  country rule or a partial rollout ⇒ null, "check" — the apply asks FlagsService itself). */
const BACKLOG_SQL = `
  WITH cycles AS (
    SELECT f.is_enabled AS on_flag, f.rollout_pct, COALESCE(f.rules -> 'tenant_ids', '[]'::jsonb) AS allow,
           (jsonb_array_length(COALESCE(f.rules -> 'plans', '[]'::jsonb)) + jsonb_array_length(COALESCE(f.rules -> 'countries', '[]'::jsonb))) > 0
             OR (f.rollout_pct > 0 AND f.rollout_pct < 100) AS undecidable
      FROM feature_flags f WHERE f.key = 'settlement_cycles' AND f.deleted_at IS NULL)
  SELECT (l.created_at AT TIME ZONE 'Asia/Kolkata')::date::text AS day,
         l.tenant_id::text                  AS tenant_id,
         l.seller_user_id::text             AS seller_user_id,
         count(*)                           AS lines,
         COALESCE(sum(l.gross_minor), 0)::text AS gross_minor,
         (SELECT CASE WHEN NOT c.on_flag THEN false WHEN c.allow ? l.tenant_id::text THEN true WHEN c.undecidable THEN NULL
                      ELSE c.rollout_pct >= 100 END FROM cycles c) AS cycle_owned
    FROM settlement_lines l
   WHERE l.statement_id IS NULL AND l.created_at < (($1::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
   GROUP BY 1, l.tenant_id, l.seller_user_id
   ORDER BY 1, l.tenant_id, l.seller_user_id`;

/** Is the nightly flag ON the way FlagsService.isEnabled(key) answers with no tenant? A partial rollout or a plan / country rule never is. */
function nightlyIsOn(row) {
  if (!row || row.is_enabled !== true) return false;
  const rules = row.rules || {};
  if ((rules.plans || []).length > 0 || (rules.countries || []).length > 0) return false;
  return Number(row.rollout_pct) >= 100;
}

/** Today in India (core/jobs/date-window.ts istCalendarDay). */
function todayIst(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
function addDays(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
/** The latest day the backfill may touch: the day before yesterday in India (the nightly job owns yesterday). */
function latestUntil(now = new Date()) { return addDays(todayIst(now), -2); }

/** Plan on an open client. Exported for the test. Always READ ONLY, always rolled back. */
async function planBackfill(client, until) {
  await client.query('BEGIN READ ONLY');
  try {
    const seesEveryTenant = Boolean((await client.query(ROLE_SQL)).rows[0]?.sees_every_tenant);
    const flagRow = (await client.query(FLAG_SQL, [NIGHTLY_FLAG])).rows[0] || null;
    const rows = (await client.query(BACKLOG_SQL, [until])).rows.map((r) => ({ ...r, lines: Number(r.lines), cycle_owned: r.cycle_owned ?? null,
      action: r.cycle_owned === true ? 'skip: settlement_cycles ON' : r.cycle_owned === false ? 'statement' : 'check: settlement_cycles targets plans / countries / a partial rollout' }));
    const days = [...new Set(rows.map((r) => r.day))].sort();
    return { until, seesEveryTenant, nightlyOn: nightlyIsOn(flagRow), days, backlog: rows };
  } finally {
    await client.query('ROLLBACK');
  }
}

/** Load the nightly job's own path from the api's TypeScript (ts-node, transpile only). */
function loadApiBackfill() {
  const apiDir = path.resolve(__dirname, '..', '..', 'apps', 'api');
  require(require.resolve('reflect-metadata', { paths: [apiDir] }));
  require(require.resolve('ts-node', { paths: [apiDir, path.resolve(__dirname, '..', '..')] }))
    .register({ transpileOnly: true, project: path.join(apiDir, 'tsconfig.json') });
  return require(path.join(apiDir, 'src', 'modules', 'payments', 'jobs', 'settlement-statements-backfill.ts'));
}

async function main() {
  const args = parse();
  if (args.has('help')) helpAndExit(HELP);
  const log = makeLogger('backfill-settlement-statements');
  const apply = args.has('apply');
  const latest = latestUntil();
  const until = args.get('until', latest);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || Number.isNaN(Date.parse(`${until}T00:00:00Z`))) { log.error('--until must be YYYY-MM-DD', { until }); process.exitCode = 2; return; }
  if (until > latest) { log.error('--until may not reach yesterday or later: the nightly job owns yesterday', { until, latest }); process.exitCode = 2; return; }

  const plan = await withClient({ appName: 'kv-backfill-settlement-statements-plan', statementTimeoutMs: 60000, log }, (c) => planBackfill(c, until));
  if (!plan.seesEveryTenant) log.warn('this connection cannot see every tenant (FORCE RLS): run as the owner for a complete backfill');

  if (!apply) {
    const out = { mode: 'dry-run', ...plan };
    if (args.has('json')) { process.stdout.write(JSON.stringify(out, null, 2) + '\n'); process.exitCode = 0; return; }
    log.info('settlement backfill — dry run (read-only; nothing was changed)', { until, days: plan.days.length, rows: plan.backlog.length,
      to_statement: plan.backlog.filter((x) => x.cycle_owned === false).length, skipped_cycle_owned: plan.backlog.filter((x) => x.cycle_owned === true).length,
      nightly_on: plan.nightlyOn, sees_every_tenant: plan.seesEveryTenant });
    for (const x of plan.backlog) log.info('backlog', { day: x.day, tenant: x.tenant_id, seller: x.seller_user_id, lines: x.lines, gross_minor: x.gross_minor, action: x.action });
    process.exitCode = 0;
    return;
  }

  // THE GUARD: no write — nothing is even loaded — while the nightly flag is OFF.
  if (!plan.nightlyOn) {
    const out = { mode: 'apply', refused: `${NIGHTLY_FLAG} is OFF`, until, days: plan.days.length };
    if (args.has('json')) process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    log.error(`refused: --apply needs ${NIGHTLY_FLAG} ON (it is OFF). Nothing was written.`, { until });
    process.exitCode = 3;
    return;
  }

  const ownerUrl = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
  const appUrl = process.env.DATABASE_URL || ownerUrl;
  const api = loadApiBackfill();
  const { deps, close } = api.buildBackfillDeps({ ownerUrl, appUrl });
  let results;
  try { results = await api.runSettlementBackfill(deps, plan.days); } finally { await close(); }
  const totals = results.reduce((t, r) => ({ generated: t.generated + r.generated, failed: t.failed + r.failed }), { generated: 0, failed: 0 });
  const out = { mode: 'apply', until, days: results, ...totals };
  if (args.has('json')) process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  else {
    for (const r of results) log.info('day', r);
    log.info('settlement backfill — applied (documents only)', { until, days: results.length, ...totals });
  }
  process.exitCode = totals.failed > 0 ? 4 : 0;
}

if (require.main === module) {
  main().catch((err) => { makeLogger('backfill-settlement-statements').error('FATAL', { error: err.message }); process.exit(1); });
}

module.exports = { planBackfill, nightlyIsOn, latestUntil, todayIst, addDays, ROLE_SQL, FLAG_SQL, BACKLOG_SQL, NIGHTLY_FLAG };
