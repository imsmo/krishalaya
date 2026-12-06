// db/scripts/__tests__/backfill-settlement-statements.test.js · PC-56 FOLLOW-15 R-3 — the owner-run backfill PLANS without writing and
// APPLIES only behind the nightly flag.
// A recording client stands in for the database here; the api integration spec (src/__tests__/follow15-owner-signs.integration.spec.ts)
// runs the real script — dry run, refused --apply, applied --apply, re-run, cycle-owned skip — against a database built from the real chain.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { planBackfill, nightlyIsOn, latestUntil, todayIst, addDays, ROLE_SQL, FLAG_SQL, BACKLOG_SQL, NIGHTLY_FLAG } = require('../backfill-settlement-statements');

const WRITES = /\b(INSERT|UPDATE|DELETE|TRUNCATE|MERGE|ALTER|CREATE|DROP|GRANT|REVOKE|COMMIT|CALL|COPY|LOCK)\b|FOR\s+(NO\s+KEY\s+)?UPDATE|FOR\s+SHARE|nextval\s*\(|set_config\s*\(/i;
const SRC = fs.readFileSync(path.join(__dirname, '..', 'backfill-settlement-statements.js'), 'utf8');

function recordingClient({ fail = false, flag = { is_enabled: false, rollout_pct: 100, rules: {} } } = {}) {
  const sent = [];
  return {
    sent,
    query: async (sql, params) => {
      sent.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), params });
      if (fail && /FROM settlement_lines/.test(sql)) throw new Error('boom');
      if (/FROM pg_roles/.test(sql)) return { rows: [{ sees_every_tenant: true }] };
      if (/FROM feature_flags f WHERE f.key = \$1/.test(sql)) return { rows: flag ? [flag] : [] };
      if (/FROM settlement_lines/.test(sql)) return { rows: [
        { day: '2026-11-02', tenant_id: 't1', seller_user_id: 's1', lines: '2', gross_minor: '500', cycle_owned: false },
        { day: '2026-11-01', tenant_id: 't2', seller_user_id: 's2', lines: '1', gross_minor: '70', cycle_owned: true },
        { day: '2026-11-01', tenant_id: 't3', seller_user_id: 's3', lines: '1', gross_minor: '1', cycle_owned: null }] };
      return { rows: [] };
    },
  };
}

test('the plan opens a READ ONLY transaction, sends three reads, and ROLLS BACK — nothing that writes', async () => {
  const c = recordingClient();
  const r = await planBackfill(c, '2026-11-30');
  assert.equal(c.sent[0].sql, 'BEGIN READ ONLY');
  assert.equal(c.sent[c.sent.length - 1].sql, 'ROLLBACK');
  assert.equal(c.sent.length, 5);
  for (const s of c.sent.slice(1, -1)) assert.doesNotMatch(s.sql, WRITES, s.sql);
  assert.deepEqual(c.sent[2].params, [NIGHTLY_FLAG]);
  assert.deepEqual(c.sent[3].params, ['2026-11-30']);
  // the days come back sorted, oldest first; the never-both answer becomes the action
  assert.deepEqual(r.days, ['2026-11-01', '2026-11-02']);
  assert.deepEqual(r.backlog.map((x) => [x.tenant_id, x.lines, x.action.split(':')[0]]), [['t1', 2, 'statement'], ['t2', 1, 'skip'], ['t3', 1, 'check']]);
  assert.equal(r.nightlyOn, false);
});

test('it rolls back even when a read fails', async () => {
  const c = recordingClient({ fail: true });
  await assert.rejects(planBackfill(c, '2026-11-30'), /boom/);
  assert.equal(c.sent[c.sent.length - 1].sql, 'ROLLBACK');
});

test('nightlyIsOn reads the flag the way FlagsService.isEnabled(key) answers with no tenant', () => {
  assert.equal(nightlyIsOn(null), false);
  assert.equal(nightlyIsOn({ is_enabled: false, rollout_pct: 100, rules: {} }), false);
  assert.equal(nightlyIsOn({ is_enabled: true, rollout_pct: 100, rules: {} }), true);
  assert.equal(nightlyIsOn({ is_enabled: true, rollout_pct: 50, rules: {} }), false);
  assert.equal(nightlyIsOn({ is_enabled: true, rollout_pct: 100, rules: { plans: ['pro'] } }), false);
  assert.equal(nightlyIsOn({ is_enabled: true, rollout_pct: 100, rules: { countries: ['IN'] } }), false);
  assert.equal(nightlyIsOn({ is_enabled: true, rollout_pct: '100', rules: null }), true);
});

test('--until defaults to the day BEFORE yesterday in India (yesterday is the nightly job\'s)', () => {
  // 2026-12-06 00:10 IST is 2026-12-05 18:40 UTC
  assert.equal(todayIst(new Date('2026-12-05T18:40:00Z')), '2026-12-06');
  assert.equal(latestUntil(new Date('2026-12-05T18:40:00Z')), '2026-12-04');
  assert.equal(latestUntil(new Date('2026-12-05T18:20:00Z')), '2026-12-03');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
});

test('the SQL reads only: the backlog is open lines up to the END of the IST day, grouped per IST day, with the never-both CTE', () => {
  for (const s of [ROLE_SQL, FLAG_SQL, BACKLOG_SQL]) assert.doesNotMatch(s, WRITES);
  assert.match(BACKLOG_SQL, /l\.statement_id IS NULL AND l\.created_at < \(\(\$1::date \+ 1\)::timestamp AT TIME ZONE 'Asia\/Kolkata'\)/);
  assert.match(BACKLOG_SQL, /\(l\.created_at AT TIME ZONE 'Asia\/Kolkata'\)::date::text AS day/);
  assert.match(BACKLOG_SQL, /f\.key = 'settlement_cycles'/);
});

test('THE GUARD: --apply refuses (exit 3) BEFORE anything is loaded or written while the nightly flag is OFF', () => {
  const main = SRC.slice(SRC.indexOf('async function main()'));
  const guard = main.indexOf('if (!plan.nightlyOn) {');
  assert.ok(guard > 0, 'the guard is in main');
  const guardBlock = main.slice(guard, main.indexOf('}', main.indexOf('process.exitCode = 3', guard)) + 1);
  assert.match(guardBlock, /process\.exitCode = 3;\s*return;/);
  // the only load of the api path, and the only write, come after the guard
  assert.ok(main.indexOf('loadApiBackfill()') > guard);
  assert.ok(main.indexOf('runSettlementBackfill(') > guard);
  assert.equal((SRC.match(/loadApiBackfill\(\)/g) || []).length, 2);   // its definition and its one call
  // and the dry run returns before the guard: no --apply, no write path at all
  assert.ok(main.indexOf("if (!apply) {") < guard);
});
