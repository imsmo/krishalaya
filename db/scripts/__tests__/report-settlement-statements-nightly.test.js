// db/scripts/__tests__/report-settlement-statements-nightly.test.js · PC-56 FOLLOW-13 T-1 — the nightly dry run NEVER WRITES.
// The report is the pre-check before `settlement_statements_nightly` is switched ON. It must be safe to run against production at any
// time: every statement it sends is inside `BEGIN READ ONLY … ROLLBACK`, it sends nothing that writes, and it rolls back even when a read
// fails. A recording client stands in for the database here; the api integration spec (src/__tests__/follow13-loose-ends.integration.spec.ts)
// runs the real script against a database built from the real chain.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { reportSettlementStatementsNightly, windowFor, ROLE_SQL, NIGHT_SQL, BACKLOG_SQL } = require('../report-settlement-statements-nightly');

const WRITES = /\b(INSERT|UPDATE|DELETE|TRUNCATE|MERGE|ALTER|CREATE|DROP|GRANT|REVOKE|COMMIT|CALL|COPY|LOCK)\b|FOR\s+(NO\s+KEY\s+)?UPDATE|FOR\s+SHARE|nextval\s*\(|set_config\s*\(/i;

function recordingClient(fail) {
  const sent = [];
  return {
    sent,
    query: async (sql, params) => {
      sent.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), params });
      if (fail && /FROM settlement_lines/.test(sql)) throw new Error('boom');
      if (/FROM pg_roles/.test(sql)) return { rows: [{ sees_every_tenant: true }] };
      if (/GROUP BY l.tenant_id, l.seller_user_id/.test(sql)) return { rows: [
        { tenant_id: 't1', seller_user_id: 's1', period_start: '2026-12-05', period_end_exclusive: '2026-12-06', lines: '2', gross_minor: '50000', cycle_owned: false },
        { tenant_id: 't2', seller_user_id: 's2', period_start: '2026-12-05', period_end_exclusive: '2026-12-06', lines: '1', gross_minor: '700', cycle_owned: true },
        { tenant_id: 't3', seller_user_id: 's3', period_start: '2026-12-05', period_end_exclusive: '2026-12-06', lines: '1', gross_minor: '1', cycle_owned: null }] };
      if (/FROM settlement_lines/.test(sql)) return { rows: [{ tenant_id: 't1', lines: '9', sellers: '3', oldest_line_day: '2026-10-01' }] };
      return { rows: [] };
    },
  };
}

test('the window is the clock\'s own: running on IST day D statements the IST days [D - 1, D)', () => {
  assert.deepEqual(windowFor('2026-12-06'), { from: '2026-12-05', to: '2026-12-06' });
  assert.deepEqual(windowFor('2026-03-01'), { from: '2026-02-28', to: '2026-03-01' });
});

test('it opens a READ ONLY transaction, runs three reads, and ROLLS BACK — nothing else is sent', async () => {
  const c = recordingClient();
  const r = await reportSettlementStatementsNightly(c, '2026-12-06');
  assert.deepEqual(c.sent.map((s) => s.sql.split(' ').slice(0, 2).join(' ')), ['BEGIN READ', 'SELECT (r.rolsuper', 'WITH cycles', 'SELECT l.tenant_id::text', 'ROLLBACK']);
  assert.deepEqual(c.sent[2].params, ['2026-12-05', '2026-12-06']);
  assert.deepEqual(c.sent[3].params, ['2026-12-05']);
  assert.equal(r.seesEveryTenant, true);
  assert.deepEqual(r.night.map((x) => [x.tenant_id, x.lines, x.action]),
    [['t1', 2, 'statement'], ['t2', 1, 'skip: settlement_cycles ON'], ['t3', 1, 'check: settlement_cycles targets plans / countries / a partial rollout']]);
  assert.deepEqual(r.neverPickedUp, [{ tenant_id: 't1', lines: 9, sellers: 3, oldest_line_day: '2026-10-01' }]);
});

test('no statement it sends can write (no DML, DDL, COMMIT, row lock, sequence or setting)', async () => {
  const c = recordingClient();
  await reportSettlementStatementsNightly(c, '2026-12-06');
  for (const { sql } of c.sent) {
    if (sql === 'BEGIN READ ONLY' || sql === 'ROLLBACK') continue;
    assert.match(sql, /^(SELECT|WITH)\b/i, `not a read: ${sql.slice(0, 80)}`);
    assert.doesNotMatch(sql, WRITES, `a write keyword in: ${sql.slice(0, 120)}`);
  }
  for (const q of [ROLE_SQL, NIGHT_SQL, BACKLOG_SQL]) assert.doesNotMatch(q, WRITES);
});

test('the job\'s own predicate: un-statemented lines in the IST days [from, to); the never-picked-up list is everything older than from', () => {
  // PC-56 FOLLOW-14 F13-1: every edge is midnight IST, stated in SQL — never a bare `::timestamptz` (the session TimeZone).
  assert.match(NIGHT_SQL, /l\.statement_id IS NULL AND l\.created_at >= \(\$1::date::timestamp AT TIME ZONE 'Asia\/Kolkata'\) AND l\.created_at < \(\$2::date::timestamp AT TIME ZONE 'Asia\/Kolkata'\)/);
  assert.match(BACKLOG_SQL, /l\.statement_id IS NULL AND l\.created_at < \(\$1::date::timestamp AT TIME ZONE 'Asia\/Kolkata'\)/);
  for (const q of [NIGHT_SQL, BACKLOG_SQL]) assert.doesNotMatch(q, /\$\d::timestamptz/);
  assert.match(NIGHT_SQL, /f\.key = 'settlement_cycles'/);
});

test('it rolls back even when a read fails', async () => {
  const c = recordingClient(true);
  await assert.rejects(() => reportSettlementStatementsNightly(c, '2026-12-06'), /boom/);
  assert.equal(c.sent[0].sql, 'BEGIN READ ONLY');
  assert.equal(c.sent[c.sent.length - 1].sql, 'ROLLBACK');
});

test('the script source opens no other transaction and calls no writer', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'report-settlement-statements-nightly.js'), 'utf8');
  const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n');   // comments may name what it does NOT do
  assert.deepEqual(code.match(/'BEGIN[^']*'/g), ["'BEGIN READ ONLY'"]);
  assert.doesNotMatch(code, /\bCOMMIT\b/);
  assert.equal((code.match(/client\.query\(/g) || []).length, 5);   // BEGIN READ ONLY, three reads, ROLLBACK
});
