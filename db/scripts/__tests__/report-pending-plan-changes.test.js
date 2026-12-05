// db/scripts/__tests__/report-pending-plan-changes.test.js · PC-56 FOLLOW-10b P-1 — the backlog report NEVER WRITES.
// The report is the pre-check before `plan_downgrade_apply` is switched ON. It must be safe to run against production at any time:
// every statement it sends is inside `BEGIN READ ONLY … ROLLBACK` (PostgreSQL refuses any write there), it sends nothing that writes,
// and it rolls back even when its query fails. A recording client stands in for the database here; the api integration spec
// (src/__tests__/follow10b-dark-jobs.integration.spec.ts) runs the real script against a database built from the real chain.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { reportPendingPlanChanges, OVERDUE_SQL } = require('../report-pending-plan-changes');

const WRITES = /\b(INSERT|UPDATE|DELETE|TRUNCATE|MERGE|ALTER|CREATE|DROP|GRANT|REVOKE|COMMIT|CALL|COPY|LOCK)\b|FOR\s+(NO\s+KEY\s+)?UPDATE|FOR\s+SHARE|nextval\s*\(|set_config\s*\(/i;

function recordingClient(rows, fail) {
  const sent = [];
  return {
    sent,
    query: async (sql, params) => {
      sent.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), params });
      if (fail && /FROM subscriptions/.test(sql)) throw new Error('boom');
      return { rows: /FROM subscriptions/.test(sql) ? rows : [] };
    },
  };
}

test('it opens a READ ONLY transaction, runs one read, and ROLLS BACK — nothing else is sent', async () => {
  const c = recordingClient([{ tenant_id: 't', subscription_id: 's', days_overdue: '3' }]);
  const rows = await reportPendingPlanChanges(c, '2026-12-06');
  assert.deepEqual(c.sent.map((s) => s.sql.split(' ').slice(0, 3).join(' ')), ['BEGIN READ ONLY', 'SELECT s.tenant_id::text AS', 'ROLLBACK']);
  assert.deepEqual(c.sent[1].params, ['2026-12-06']);
  assert.equal(rows[0].days_overdue, 3);
});

test('no statement it sends can write (no DML, DDL, COMMIT, row lock, sequence or setting)', async () => {
  const c = recordingClient([]);
  await reportPendingPlanChanges(c, '2026-12-06');
  for (const { sql } of c.sent) {
    if (sql === 'BEGIN READ ONLY' || sql === 'ROLLBACK') continue;
    assert.match(sql, /^(SELECT|WITH)\b/i, `not a read: ${sql.slice(0, 80)}`);
    assert.doesNotMatch(sql, WRITES, `a write keyword in: ${sql.slice(0, 120)}`);
  }
  assert.doesNotMatch(OVERDUE_SQL, WRITES);
});

test('it rolls back even when the read fails', async () => {
  const c = recordingClient([], true);
  await assert.rejects(() => reportPendingPlanChanges(c, '2026-12-06'), /boom/);
  assert.equal(c.sent[0].sql, 'BEGIN READ ONLY');
  assert.equal(c.sent[c.sent.length - 1].sql, 'ROLLBACK');
});

test('the script source opens no other transaction and calls no writer', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'report-pending-plan-changes.js'), 'utf8');
  const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n');   // comments may name what it does NOT do
  assert.deepEqual(code.match(/'BEGIN[^']*'/g), ["'BEGIN READ ONLY'"]);
  assert.doesNotMatch(code, /\bCOMMIT\b/);
  assert.equal((code.match(/client\.query\(/g) || []).length, 3);   // BEGIN READ ONLY, the read, ROLLBACK
});
