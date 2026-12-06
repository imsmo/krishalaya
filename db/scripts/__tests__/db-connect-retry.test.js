// db/scripts/__tests__/db-connect-retry.test.js · PC-56 FOLLOW-13 T-4 — a connect retry uses a NEW pg.Client each attempt.
// lib/db.js retried `connect()` on the SAME client; node-pg refuses a second connect on a client whose first one failed ("Client has
// already been connected. You cannot reuse a client."), so the retries never really retried and the real cause was hidden behind that
// message. A recording factory pins the shape; a real pg.Client against a closed local port pins the behaviour (no database needed).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { Client } = require('pg');
const { connectWithRetry } = require('../lib/db');

function factory(outcomes) {
  const made = [];
  const make = () => {
    const i = made.length;
    const c = { i, ended: 0, connects: 0,
      connect: async () => { c.connects++; if (outcomes[i] instanceof Error) throw outcomes[i]; },
      end: async () => { c.ended++; } };
    made.push(c);
    return c;
  };
  return { make, made };
}

test('a failed attempt is never retried on the same client: each attempt builds a fresh one, and the failed one is closed', async () => {
  const f = factory([new Error('ECONNREFUSED'), new Error('ETIMEDOUT'), 'ok']);
  const warned = [];
  const c = await connectWithRetry(f.make, { retries: 4, baseDelayMs: 1, log: { warn: (_m, o) => warned.push(o.error) } });
  assert.equal(f.made.length, 3);
  assert.equal(c, f.made[2]);
  assert.deepEqual(f.made.map((x) => x.connects), [1, 1, 1]);   // ONE connect per client, ever
  assert.deepEqual(f.made.map((x) => x.ended), [1, 1, 0]);      // the failed ones are closed; the live one is returned open
  assert.deepEqual(warned, ['ECONNREFUSED', 'ETIMEDOUT']);
});

test('when every attempt fails, the LAST attempt\'s own error is thrown — retries + 1 clients, no more', async () => {
  const f = factory([new Error('e0'), new Error('e1'), new Error('e2')]);
  await assert.rejects(() => connectWithRetry(f.make, { retries: 2, baseDelayMs: 1 }), /^Error: e2$/);
  assert.equal(f.made.length, 3);
});

test('a client instance (the old signature) is refused by name instead of being reused', async () => {
  await assert.rejects(() => connectWithRetry({ connect: async () => {} }, { retries: 0 }), /pass a function that builds a NEW client/);
});

test('a real pg.Client against a closed port: every attempt reports the REAL cause, never "already been connected"', async () => {
  const port = await new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const warned = [];
  const make = () => new Client({ host: '127.0.0.1', port, user: 'nobody', database: 'nothing', connectionTimeoutMillis: 2000 });
  await assert.rejects(() => connectWithRetry(make, { retries: 2, baseDelayMs: 1, log: { warn: (_m, o) => warned.push(o.error) } }),
    (err) => { assert.match(err.message, /ECONNREFUSED/); return true; });
  assert.equal(warned.length, 2);
  for (const w of warned) { assert.match(w, /ECONNREFUSED/); assert.doesNotMatch(w, /already been connected/); }
});
