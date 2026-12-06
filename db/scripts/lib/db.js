// db/scripts/lib/db.js
// Hardened Postgres connection factory for operational scripts. Production rules:
//   • timeouts ALWAYS set (statement, lock, idle-in-transaction) so a wedged ops
//     query can never hold a lock and stall the writer at scale;
//   • connect with bounded exponential backoff (transient DNS/failover blips);
//   • SSL honoured via PGSSLMODE; application_name set for pg_stat_activity;
//   • withClient() guarantees the connection is always closed.
// Connection: MIGRATION_DATABASE_URL (DDL/owner) or DATABASE_URL.
'use strict';
const { Client } = require('pg');

function connectionString() {
  const url = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) throw new Error('Set MIGRATION_DATABASE_URL or DATABASE_URL');
  return url;
}

function sslOption() {
  const mode = process.env.PGSSLMODE;
  if (!mode || mode === 'disable') return false;
  return { rejectUnauthorized: mode === 'verify-full' || mode === 'verify-ca' };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// PC-56 FOLLOW-13 T-4 · A FAILED pg.Client CANNOT BE RETRIED. This used to call `client.connect()` again on the SAME client; node-pg
// (8.x) refuses that with "Client has already been connected. You cannot reuse a client." — so every retry after a real failure
// failed at once, the backoff waited for nothing, and the error an operator finally saw was that message instead of the real cause
// (FOLLOW-10b note 3: seen live as ECONNREFUSED / a missing USER followed by four "already been connected"). Each attempt now builds a
// FRESH client from `makeClient()`, closes the failed one, and the last attempt's own error is the one thrown.
// db/scripts/__tests__/db-connect-retry.test.js pins it (a recording factory, and a real pg.Client against a closed port).
async function connectWithRetry(makeClient, { retries = 4, baseDelayMs = 250, log } = {}) {
  if (typeof makeClient !== 'function') throw new TypeError('connectWithRetry(makeClient): pass a function that builds a NEW client per attempt');
  for (let attempt = 0; ; attempt++) {
    const client = makeClient();
    try { await client.connect(); return client; }
    catch (err) {
      await Promise.resolve(client.end()).catch(() => {});
      if (attempt >= retries) throw err;
      const delay = Math.min(baseDelayMs * 2 ** attempt, 4000);
      if (log) log.warn('db connect failed, retrying', { attempt: attempt + 1, delay_ms: delay, error: err.message });
      await sleep(delay);
    }
  }
}

/**
 * Open a hardened client, run fn(client), always close.
 * opts: { appName, statementTimeoutMs, lockTimeoutMs, idleTxTimeoutMs, log }
 */
async function withClient(opts, fn) {
  const {
    appName = 'kv-ops',
    statementTimeoutMs = 60000,
    lockTimeoutMs = 5000,
    idleTxTimeoutMs = 15000,
    log,
  } = opts || {};
  const url = connectionString();
  const client = await connectWithRetry(() => new Client({ connectionString: url, ssl: sslOption(), application_name: appName }), { log });
  try {
    await client.query(`SET statement_timeout = ${Number(statementTimeoutMs)}`);
    await client.query(`SET lock_timeout = ${Number(lockTimeoutMs)}`);
    await client.query(`SET idle_in_transaction_session_timeout = ${Number(idleTxTimeoutMs)}`);
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

module.exports = { withClient, connectWithRetry, connectionString, sslOption };
