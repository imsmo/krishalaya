#!/usr/bin/env node
// db/scripts/report-settlement-statements-nightly.js
// PC-56 FOLLOW-13 T-1 · THE PRE-CHECK BEFORE `settlement_statements_nightly` IS SWITCHED ON. A DRY RUN. READ-ONLY.
//
// Until FOLLOW-13 the nightly `settlement-statements` clock (apps/api SettlementStatementsCadenceJob) passed the audit actor
// 'system-scheduled-job', which AuditWriter does not map to NULL, so every statement it tried rolled back: it has NEVER issued one.
// Migration 0270 fixes the actor and puts the clock behind `settlement_statements_nightly`, seeded OFF. The first night after the flag
// goes ON statements YESTERDAY'S lines (the India calendar day, FOLLOW-14) — per (tenant, seller), one statement — and skips every tenant whose `settlement_cycles`
// is ON (the cycle close owns those lines: per tenant the two are alternatives). This script lists exactly that, first:
//   (1) the night's run: per (tenant, seller) with un-statemented lines in the window — the window, the line count, the gross,
//       and whether the tenant is cycle-owned (then the run SKIPS it, and the row says so);
//   (2) THE BACKLOG — what the nightly job will NEVER pick up: un-statemented lines OLDER than the window, per tenant (the job only
//       reads yesterday). Switching the flag ON does NOT statement them, and nothing does automatically (FOLLOW-14 F13-2). Review this
//       list before ON; a one-off backfill is a separate founder decision, not this script's and not the job's.
// PC-56 FOLLOW-14 F13-1 · THE DAY IS THE INDIA CALENDAR DAY, STATED IN SQL. `--as-of` is an IST day; the window's edges are
// `($n::date::timestamp AT TIME ZONE 'Asia/Kolkata')` — midnight IST whatever this connection's TimeZone is — exactly the job's claim
// (SettlementLineRepository.findSellersWithOpenLines). A line at 18:29Z belongs to that IST day, one at 18:30Z to the next.
// apps/api/src/__tests__/follow14-dark-jobs-speak.spec.ts pins that NIGHT_SQL's window is the claim's, character for character.
// The predicates are the job's own: SettlementLineRepository.findSellersWithOpenLines (`statement_id IS NULL AND created_at >= midnight IST
// of from AND created_at < midnight IST of to`), previousIstDayWindow (core/jobs/date-window.ts), and FlagsService's order for `settlement_cycles`: OFF ⇒ no tenant;
// on the allow-list (rules.tenant_ids) ⇒ that tenant; a 100 % rollout with no plan / country rule ⇒ every tenant. A plan / country rule
// or a partial rollout cannot be judged in SQL: those rows say "check" (cycle_owned null) rather than guess.
//
// IT NEVER WRITES. Everything runs inside `BEGIN READ ONLY … ROLLBACK` (PostgreSQL refuses any write in a read-only transaction), and
// db/scripts/__tests__/report-settlement-statements-nightly.test.js pins that shape. It computes no money: the gross is the sum the
// lines already hold, shown so a reviewer can recognise them. settlement_lines is FORCE RLS: run it as the owner (a role with BYPASSRLS
// or superuser) — `sees_every_tenant` in the output says whether this connection can; when it is false the lists are not complete.
//
// Usage: node db/scripts/report-settlement-statements-nightly.js [--as-of YYYY-MM-DD] [--json]
// Connection: MIGRATION_DATABASE_URL or DATABASE_URL (lib/db.js), like every script here. Exit 0 = report printed (even when empty).
'use strict';
const { withClient } = require('./lib/db');
const { parse, helpAndExit } = require('./lib/args');
const { makeLogger } = require('./lib/log');

const HELP = `
report-settlement-statements-nightly — READ-ONLY dry run of the nightly settlement-statement clock (review before switching
settlement_statements_nightly ON).
Usage: node db/scripts/report-settlement-statements-nightly.js [--as-of YYYY-MM-DD] [--json]
  --as-of  the night to simulate: the clock running on this India (IST) day statements the IST days [as-of - 1 day, as-of)
           (default: today in India)
  --json   print only the result, as JSON on stdout
Never writes: runs in a READ ONLY transaction that is rolled back.`;

/** Can this connection see every tenant's rows (FORCE RLS)? */
const ROLE_SQL = `SELECT (r.rolsuper OR r.rolbypassrls) AS sees_every_tenant FROM pg_roles r WHERE r.rolname = current_user`;

/** (1) The night's run — the job's own claim, grouped, with the never-both answer per tenant. */
const NIGHT_SQL = `
  WITH cycles AS (
    SELECT f.is_enabled AS on_flag, f.rollout_pct, COALESCE(f.rules -> 'tenant_ids', '[]'::jsonb) AS allow,
           (jsonb_array_length(COALESCE(f.rules -> 'plans', '[]'::jsonb)) + jsonb_array_length(COALESCE(f.rules -> 'countries', '[]'::jsonb))) > 0
             OR (f.rollout_pct > 0 AND f.rollout_pct < 100) AS undecidable
      FROM feature_flags f WHERE f.key = 'settlement_cycles' AND f.deleted_at IS NULL)
  SELECT l.tenant_id::text                  AS tenant_id,
         l.seller_user_id::text             AS seller_user_id,
         $1::date::text                     AS period_start,
         $2::date::text                     AS period_end_exclusive,
         count(*)                           AS lines,
         COALESCE(sum(l.gross_minor), 0)::text AS gross_minor,
         (SELECT CASE WHEN NOT c.on_flag THEN false WHEN c.allow ? l.tenant_id::text THEN true WHEN c.undecidable THEN NULL
                      ELSE c.rollout_pct >= 100 END FROM cycles c) AS cycle_owned
    FROM settlement_lines l
   WHERE l.statement_id IS NULL AND l.created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata') AND l.created_at < ($2::date::timestamp AT TIME ZONE 'Asia/Kolkata')
   GROUP BY l.tenant_id, l.seller_user_id
   ORDER BY l.tenant_id, l.seller_user_id`;

/** (2) The backlog — what the nightly job never reads: open lines before the window (before midnight IST of `from`), per tenant.
 *  The oldest line's day is its India calendar day. */
const BACKLOG_SQL = `
  SELECT l.tenant_id::text                  AS tenant_id,
         count(*)                           AS lines,
         count(DISTINCT l.seller_user_id)   AS sellers,
         (min(l.created_at) AT TIME ZONE 'Asia/Kolkata')::date::text AS oldest_line_day
    FROM settlement_lines l
   WHERE l.statement_id IS NULL AND l.created_at < ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
   GROUP BY l.tenant_id
   ORDER BY l.tenant_id`;

/** The window the clock statements when it runs on IST day `asOf` (core/jobs/date-window.ts previousIstDayWindow): calendar days. */
function windowFor(asOf) {
  const to = new Date(`${asOf}T00:00:00Z`);
  const from = new Date(to.getTime() - 24 * 60 * 60 * 1000);
  return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
}

/** Run the report on an open client. Exported for the test. Always READ ONLY, always rolled back. */
async function reportSettlementStatementsNightly(client, asOf) {
  const { from, to } = windowFor(asOf);
  await client.query('BEGIN READ ONLY');
  try {
    const seesEveryTenant = Boolean((await client.query(ROLE_SQL)).rows[0]?.sees_every_tenant);
    const night = (await client.query(NIGHT_SQL, [from, to])).rows.map((r) => ({ ...r, cycle_owned: r.cycle_owned ?? null, lines: Number(r.lines),
      action: r.cycle_owned === true ? 'skip: settlement_cycles ON' : r.cycle_owned === false ? 'statement' : 'check: settlement_cycles targets plans / countries / a partial rollout' }));
    const before = (await client.query(BACKLOG_SQL, [from])).rows.map((r) => ({ ...r, lines: Number(r.lines), sellers: Number(r.sellers) }));
    return { asOf, window: { from, to }, seesEveryTenant, night, neverPickedUp: before };
  } finally {
    await client.query('ROLLBACK');
  }
}

/** Today in India (the clock's own day: core/jobs/date-window.ts istCalendarDay). */
function todayIst() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

async function main() {
  const args = parse();
  if (args.has('help')) helpAndExit(HELP);
  const log = makeLogger('report-settlement-statements-nightly');
  const asOf = args.get('as-of', todayIst());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf) || Number.isNaN(Date.parse(`${asOf}T00:00:00Z`))) { log.error('--as-of must be YYYY-MM-DD', { asOf }); process.exitCode = 2; return; }

  const r = await withClient({ appName: 'kv-report-settlement-statements-nightly', statementTimeoutMs: 30000, log },
    (client) => reportSettlementStatementsNightly(client, asOf));

  if (args.has('json')) { process.stdout.write(JSON.stringify(r, null, 2) + '\n'); process.exitCode = 0; return; }
  const toStatement = r.night.filter((x) => x.cycle_owned === false);
  log.info('nightly settlement statements — dry run (read-only; nothing was changed)', {
    asOf, from: r.window.from, to: r.window.to, sees_every_tenant: r.seesEveryTenant,
    statements: toStatement.length, skipped_cycle_owned: r.night.filter((x) => x.cycle_owned === true).length,
    to_check: r.night.filter((x) => x.cycle_owned === null).length, tenants_with_older_open_lines: r.neverPickedUp.length,
    older_open_lines: r.neverPickedUp.reduce((n, x) => n + x.lines, 0),
  });
  if (!r.seesEveryTenant) log.warn('this connection cannot see every tenant (FORCE RLS): run as the owner for a complete list');
  for (const x of r.night) log.info('seller', { tenant: x.tenant_id, seller: x.seller_user_id, period_start: x.period_start, period_end_exclusive: x.period_end_exclusive, lines: x.lines, gross_minor: x.gross_minor, action: x.action });
  if (r.neverPickedUp.length > 0) {
    log.warn('BACKLOG: older open lines the nightly job will NEVER statement (it reads yesterday only). Switching settlement_statements_nightly '
      + 'ON leaves them open. Review them before ON; a one-off backfill is a separate founder decision.', { before: r.window.from });
  }
  for (const x of r.neverPickedUp) log.info('backlog: older open lines the nightly job never reads (not statemented by switching the flag ON)', { tenant: x.tenant_id, lines: x.lines, sellers: x.sellers, oldest_line_day: x.oldest_line_day });
  process.exitCode = 0;
}

if (require.main === module) {
  main().catch((err) => { makeLogger('report-settlement-statements-nightly').error('FATAL', { error: err.message }); process.exit(1); });
}

module.exports = { reportSettlementStatementsNightly, windowFor, ROLE_SQL, NIGHT_SQL, BACKLOG_SQL };
