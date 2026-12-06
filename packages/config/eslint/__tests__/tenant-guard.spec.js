// packages/config/eslint/__tests__/tenant-guard.spec.js · PC-56 FOLLOW-3 G-1 — RuleTester spec for Law 1's lint rule.
// Run: node --test packages/config/eslint/__tests__/*.spec.js   (or `pnpm --filter @krishalaya/config test`)
'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { FlatRuleTester } = require('eslint/use-at-your-own-risk');
const tseslint = require('typescript-eslint');
const rule = require('../rules/tenant-guard');
const ALLOW = require('../rules/tenant-guard.allow');

FlatRuleTester.describe = describe;
FlatRuleTester.it = it;
FlatRuleTester.itOnly = it.only;

const tester = new FlatRuleTester({ languageOptions: { parser: tseslint.parser, ecmaVersion: 'latest', sourceType: 'module' } });
const F = '/repo/apps/api/src/modules/demo/services/demo.service.ts';
const opts = [{ allow: ALLOW }];
const raw = (recv, kind) => ({ messageId: 'raw', data: { recv, kind } });
// FOLLOW-5 L-1: exact allowances. `over` renders the hit the way the rule does; `stale` is the one line-1 report.
const render = (t, d) => t.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => String(d[k]));
const over = (n, m, recv, kind, line) => ({ messageId: 'overAllowance', line, data: { n, m, what: render(rule.meta.messages.raw, { recv, kind }) } });
const stale = (n, m) => ({ messageId: 'staleAllowance', line: 1, column: 1, data: { n, m } });
const R = 'A synthetic allowance for the spec: its reason is long enough to pass the reason check.';
const X = '/repo/apps/api/src/x/a.ts';
const one = (counts, extra = {}) => [{ allow: [{ files: ['apps/api/src/x/a.ts'], counts, reason: R, ...extra }] }];
// FOLLOW-6 G2: the worker's wiring (eslint.config.mjs) — the real list plus the JobCtx context type.
const optsCtx = [{ allow: ALLOW, contextTypes: { JobCtx: ['client'] } }];
const W = '/repo/apps/worker/src/jobs/demo.job.ts';   // a worker job NOT on the list
const escape = (recv, kind, callee) => ({ messageId: 'rawEscape', data: { recv, kind, callee } });
const Q = (k) => `import { Pool } from 'pg'; declare const p: Pool;\n` + Array.from({ length: k }, (_, i) => `p.query('q${i}');`).join('\n');

tester.run('tenant-guard', rule, {
  valid: [
    // the tenancy context: TxContext from uow.run, and replica.forTenant — never typed by 'pg'
    { filename: F, options: opts, code: `import { TxContext } from '../../core/database/unit-of-work';
      export class S { constructor(private readonly uow: any, private readonly replica: any) {}
        a(t: string) { return this.uow.run(t, async (tx: TxContext) => tx.query('SELECT 1')); }
        b(t: string) { return this.replica.forTenant(t).query('SELECT 1'); } }` },
    // a `client` that is a TxContext here, though another function in the same file has a PoolClient `client`: judged by its own binding
    { filename: F, options: opts, code: `import type { PoolClient } from 'pg'; import type { SqlExecutor } from 'x';
      function a(client: SqlExecutor) { return client.query('SELECT 1'); }
      function b(client: PoolClient) { return client.release(); }` },
    // a Pool type with no import from 'pg' is somebody else's Pool
    { filename: F, options: opts, code: `interface Pool { query(s: string): void } function f(p: Pool) { p.query('x'); }` },
    // the provider's writer() used for something other than .query (e.g. passed to the tenancy context)
    { filename: F, options: opts, code: `import { PgPoolProvider } from 'x'; class S { constructor(private readonly pools: PgPoolProvider) {} p() { return this.pools.writer(0); } }` },
    // a search client's .query, an object literal method named query
    { filename: F, options: opts, code: `class S { constructor(private readonly search: { query(x: string): void }) {} f() { this.search.query('x'); } }` },
    // a binding cycle terminates (and is not a pg connection)
    { filename: F, options: opts, code: `import { Pool } from 'pg'; let a: any = b; var b: any = a; a.query('x');` },
    // ALLOW-LIST (real list): a named kv_relay job AT its count (1), a named platform job at its count (1, FOLLOW-6: moved from the kv_relay
    // entry), admin-api (an uncounted glob), a named platform read-model at its count (1), a worker file at its count (1), a spec (an
    // uncounted glob)
    { filename: '/repo/apps/api/src/core/search/jobs/reindex.job.ts', options: opts, code: `import { Pool } from 'pg'; async function run(pool: Pool) { await pool.query('SELECT 1'); }` },
    { filename: '/repo/apps/api/src/core/tenancy-context/storefront-public-stats.job.ts', options: opts, code: `import { Pool } from 'pg'; async function run(pool: Pool) { await pool.query('SELECT 1'); }` },
    { filename: '/repo/apps/admin-api/src/modules/x/repositories/x.repository.ts', options: opts, code: `import { Pool } from 'pg'; const p = new Pool(); p.query('SELECT 1'); p.query('SELECT 2'); p.query('SELECT 3');` },
    { filename: '/repo/apps/api/src/core/health/health.controller.ts', options: opts, code: `import { PgPoolProvider } from 'x'; class H { constructor(private readonly pools: PgPoolProvider) {} f() { return this.pools.writer(0).query('SELECT 1'); } }` },
    { filename: '/repo/apps/worker/src/jobs/outbox-gauge.job.ts', options: optsCtx, code: `import { JobCtx } from './index'; async function run({ client }: JobCtx) { await client.query('x'); }` },
    { filename: '/repo/apps/worker/src/db.ts', options: opts, code: `import { Pool } from 'pg'; declare const p: Pool; p.query('x');` },
    { filename: '/repo/apps/api/src/modules/orders/__tests__/x.integration.spec.ts', options: opts, code: `import { Pool } from 'pg'; new Pool().query('SELECT 1'); new Pool().query('SELECT 2');` },
    { filename: '/repo/apps/worker/src/__tests__/webhook-delivery.spec.ts', options: opts, code: `import { Pool } from 'pg'; declare const p: Pool; p.query('x');` },   // worker specs: the tests glob
    // FOLLOW-5 L-1 · EXACT COUNT: hits == count is clean (1, 2 and 3 hits), whatever else is in the file
    { filename: X, options: one({ 'apps/api/src/x/a.ts': 1 }), code: Q(1) },
    { filename: X, options: one({ 'apps/api/src/x/a.ts': 3 }), code: Q(3) + `\nfunction g(tx: { query(s: string): void }) { tx.query('not raw'); }` },
    { filename: '/repo/apps/api/src/x/b.ts', options: [{ allow: [{ files: ['apps/api/src/x/a.ts', 'apps/api/src/x/b.ts'], counts: { 'apps/api/src/x/a.ts': 5, 'apps/api/src/x/b.ts': 2 }, reason: R }] }], code: Q(2) },
    // an uncounted glob with a reason and an `uncounted` why exempts its files whole, as before
    { filename: X, options: [{ allow: [{ files: ['apps/api/src/x/**'], reason: R, uncounted: 'why a count cannot be exact here' }] }], code: Q(4) },
    // FOLLOW-7 H-2: a `max` on an uncounted glob is accepted by the schema and is NOT checked per file (a total across files cannot be
    // computed soundly inside ESLint): tools/scripts/check-tenant-guard-ceiling.js checks it over the whole glob, in CI
    { filename: X, options: [{ allow: [{ files: ['apps/api/src/x/**'], reason: R, uncounted: 'why a count cannot be exact here', max: 1, maxReason: R }] }], code: Q(4) },
    // ---- FOLLOW-6 R-1: one VALID case per new pattern (the near-miss each must not flag) -------------------------------------------
    // G1: the helper declared in this file hands its callback a TxContext, not a pg client; and a helper declared ELSEWHERE is not read
    { filename: F, options: opts, code: `import type { TxContext } from 'x';
      class S { private w<T>(fn: (c: TxContext) => Promise<T>): Promise<T> { return fn(null as any); }
        a() { return this.w(async (c) => c.query('SELECT 1')); } }` },
    { filename: F, options: opts, code: `import type { PoolClient } from 'pg'; import { withAxis } from './elsewhere';
      export const a = () => withAxis(0, async (c) => c.query('SELECT 1'));` },
    // G2: a member the context type does not name is not raw, and without the option the type means nothing to the rule
    { filename: W, options: optsCtx, code: `import { JobCtx } from './index'; async function run({ metrics }: JobCtx) { metrics.query('x'); }` },
    { filename: W, options: opts, code: `import { JobCtx } from './index'; async function run({ client }: JobCtx) { await client.query('x'); }` },
    // G4: a conditional whose branches are both tenancy-context executors
    { filename: F, options: opts, code: `class R { constructor(private readonly replica: any, private readonly uow: any) {}
      f(t: string, c: boolean) { const exec = c ? this.replica.forTenant(t) : this.uow; return exec.query('x'); } }` },
    // G5: only a provider pool or a new Pool passed straight as an argument escapes — a binding handed on is the callee's to type (G3)
    { filename: F, options: opts, code: `import { Pool } from 'pg'; class S { constructor(private readonly repo: any) {} v(pool: Pool, id: string) { return this.repo.verify(pool, id); } }` },
    // G6: an uncalled `.query` on a tenancy-context executor
    { filename: F, options: opts, code: `import type { TxContext } from 'x'; async function f(tx: TxContext, outbox: any) { await outbox.write({ query: tx.query.bind(tx) }); }` },
  ],
  invalid: [
    { filename: F, options: opts, code: `import { Pool } from 'pg'; const pool = new Pool(); pool.query('SELECT * FROM orders');`, errors: [raw('pool', 'pool')] },
    { filename: F, options: opts, code: `import { Pool } from 'pg'; new Pool().query('SELECT 1');`, errors: [raw('new Pool()', 'pool')] },
    { filename: F, options: opts, code: `import * as pg from 'pg'; const p = new pg.Pool(); p.query('x');`, errors: [raw('p', 'pool')] },
    { filename: F, options: opts, code: `import { Pool } from 'pg'; function f(pool: Pool | null) { return pool!.query('x'); }`, errors: [raw('pool!', 'pool')] },
    { filename: F, options: opts, code: `import type { PoolClient } from 'pg'; async function f(c: PoolClient) { await c.query('SELECT 1'); }`, errors: [raw('c', 'client')] },
    { filename: F, options: opts, code: `import { Pool } from 'pg'; async function f(pool: Pool) { const c = await pool.connect(); await c.query('x'); }`, errors: [raw('c', 'client')] },
    { filename: F, options: opts, code: `import { Pool } from 'pg'; async function f(pool: Pool) { await (await pool.connect()).query('x'); }`, errors: [raw('await pool.connect()', 'client')] },
    { filename: F, options: opts, code: `import { Pool } from 'pg'; class R { private readonly pool: Pool = new Pool(); f() { return this.pool.query('x'); } }`, errors: [raw('this.pool', 'pool')] },
    { filename: F, options: opts, code: `import { Pool } from 'pg'; class R { private pool: Pool | null = null; f() { return this.pool!.query('x'); } }`, errors: [raw('this.pool!', 'pool')] },
    { filename: F, options: opts, code: `import { Pool } from 'pg'; class R { constructor(private readonly relay: Pool) {} f() { return this.relay.query('x'); } }`, errors: [raw('this.relay', 'pool')] },
    { filename: F, options: opts, code: `import { Pool } from 'pg'; class R { p: any; init() { this.p = new Pool(); } f() { return this.p.query('x'); } }`, errors: [raw('this.p', 'pool')] },
    // the PgPoolProvider's raw shard pools — the shape of the two true positives this wave recorded (settlement-cycle, plan-usage)
    { filename: F, options: opts, code: `import { PgPoolProvider } from '../../core/database/pg-pool.provider';
      class R { constructor(private readonly pools: PgPoolProvider) {} f(t: string) { return this.pools.replica(0).query('SELECT * FROM settlement_cycles WHERE tenant_id=$1', [t]); } }`,
      errors: [raw('this.pools.replica(0)', 'pool')] },
    { filename: F, options: opts, code: `import { PgPoolProvider } from 'x'; async function f(pools: PgPoolProvider) { const c = await pools.writer(0).connect(); await c.query('x'); }`, errors: [raw('c', 'client')] },
    // a NEAR-MISS of an allow-listed file is not allowed: the allow-list is per file, not per directory
    { filename: '/repo/apps/api/src/core/health/health.controller2.ts', options: opts, code: `import { Pool } from 'pg'; declare const p: Pool; p.query('x');`, errors: [raw('p', 'pool')] },
    { filename: '/repo/apps/api/src/core/database/pg-pool.provider.ts', options: opts, code: `import { Pool } from 'pg'; declare const p: Pool; p.query('x');`, errors: [raw('p', 'pool')] },
    // no options at all: nothing is allowed
    { filename: '/repo/apps/admin-api/src/x.ts', code: `import { Pool } from 'pg'; declare const p: Pool; p.query('x');`, errors: [raw('p', 'pool')] },
    // ---- FOLLOW-6 R-1: one INVALID case per new pattern ------------------------------------------------------------------------
    // G1: the realm shape — `withAxis(s, id, async (c) => …, async (c2, out) => …)`, the helper's parameters typed PoolClient
    { filename: F, options: opts, code: `import type { PoolClient } from 'pg';
      class S { private async withAxis<T>(s: number, id: string, fn: (c: PoolClient) => Promise<T>, then?: (c: PoolClient, out: T) => Promise<void>): Promise<T> { return null as any; }
        a() { return this.withAxis(0, 'p', async (c) => c.query('SELECT 1'), async (c2, out) => { await c2.query('SELECT 2'); }); } }`,
      errors: [raw('c', 'client'), raw('c2', 'client')] },
    { filename: F, options: opts, code: `import type { Pool } from 'pg';
      function scatter<T>(id: string, run: (p: Pool) => Promise<T[]>): Promise<T[]> { return run(null as any); }
      export const a = () => scatter('x', async (p) => (await p.query('SELECT 1')).rows);`,
      errors: [raw('p', 'pool')] },
    // G2: the four shapes of the worker's JobCtx client
    { filename: W, options: optsCtx, code: `import { JobCtx } from './index';
      async function a({ client }: JobCtx) { await client.query('1'); }
      async function b(ctx: JobCtx) { const { client } = ctx; await client.query('2'); await ctx.client.query('3'); }
      async function c(client: JobCtx['client']) { await client.query('4'); }`,
      errors: [raw('client', 'client'), raw('client', 'client'), raw('ctx.client', 'client'), raw('client', 'client')] },
    // G4: a provider pool behind a conditional, cast to something else (payment.repository's shape)
    { filename: F, options: opts, code: `import { PgPoolProvider } from 'x';
      class R { constructor(private readonly pools: PgPoolProvider, private readonly replica: any) {}
        f(t: string) { const exec: any = this.pools ? (this.pools.writer(0) as unknown as any) : this.replica.forTenant(t); return exec.query('x'); } }`,
      errors: [raw('exec', 'pool')] },
    // G5: a provider pool handed to a callee (agm-pack.service's shape), and a new Pool handed to a function
    { filename: F, options: opts, code: `import { PgPoolProvider } from 'x'; import { Pool } from 'pg';
      class S { constructor(private readonly pools: PgPoolProvider, private readonly repo: any) {}
        v(id: string) { return this.repo.verify(this.pools.writer(0), id); } }
      declare function use(p: unknown): void; use(new Pool());`,
      errors: [escape('this.pools.writer(0)', 'pool', 'this.repo.verify'), escape('new Pool()', 'pool', 'use')] },
    // G6: `client.query.bind(client)` handed to the outbox writer as a TxContext (live-session.service's shape)
    { filename: F, options: opts, code: `import type { PoolClient } from 'pg'; async function f(client: PoolClient, outbox: any) { await outbox.write({ query: client.query.bind(client) }); }`,
      errors: [raw('client', 'client')] },
    // the worker wiring with the real list: a listed worker job at its count is clean only WITH the context type
    { filename: '/repo/apps/worker/src/jobs/outbox-gauge.job.ts', options: opts, code: `import { JobCtx } from './index'; async function run({ client }: JobCtx) { await client.query('x'); }`, errors: [stale(1, 0)] },
    // ---- FOLLOW-5 L-1 · OVER the allowance: every hit past n is reported, in source order, as overAllowance -----------------------
    { filename: X, options: one({ 'apps/api/src/x/a.ts': 2 }), code: Q(3), errors: [over(2, 3, 'p', 'pool', 4)] },
    { filename: X, options: one({ 'apps/api/src/x/a.ts': 1 }), code: Q(3), errors: [over(1, 3, 'p', 'pool', 3), over(1, 3, 'p', 'pool', 4)] },
    // the real list: health.controller allows exactly 1
    { filename: '/repo/apps/api/src/core/health/health.controller.ts', options: opts,
      code: `import { PgPoolProvider } from 'x'; class H { constructor(private readonly pools: PgPoolProvider) {}\n f() { return this.pools.writer(0).query('SELECT 1'); }\n g() { return this.pools.replica(0).query('SELECT 2'); } }`,
      errors: [over(1, 2, 'this.pools.replica(0)', 'pool', 3)] },
    // ---- STALE: fewer hits than the count — one report on line 1 ---------------------------------------------------------------
    { filename: X, options: one({ 'apps/api/src/x/a.ts': 3 }), code: Q(2), errors: [stale(3, 2)] },
    { filename: X, options: one({ 'apps/api/src/x/a.ts': 1 }), code: `const a = 1;`, errors: [stale(1, 0)] },
    // the real list's counts are enforced: the tenancy context allows 6, a worker job 10
    { filename: '/repo/apps/api/src/core/database/unit-of-work.pg.ts', options: opts, code: `import { PoolClient } from 'pg'; async function f(c: PoolClient) { await c.query('BEGIN'); }`, errors: [stale(6, 1)] },
    { filename: '/repo/apps/worker/src/jobs/webhook-delivery.job.ts', options: opts, code: `import { Pool } from 'pg'; declare const p: Pool; p.query('x');`, errors: [stale(12, 1)] },
    // ---- MISSING COUNT: reported on line 1, like a missing reason --------------------------------------------------------------
    { filename: X, options: [{ allow: [{ files: ['apps/api/src/x/a.ts'], reason: R }] }], code: Q(1), errors: [{ messageId: 'noCount', line: 1, data: { files: 'apps/api/src/x/a.ts', file: 'apps/api/src/x/a.ts' } }] },
    { filename: X, options: one({ 'apps/api/src/x/OTHER.ts': 1 }), code: Q(1), errors: [{ messageId: 'noCount' }] },   // a count for another file
    { filename: X, options: one({ 'apps/api/src/x/a.ts': 0 }), code: `const a = 1;`, errors: [{ messageId: 'noCount' }] },   // 0: leave the list instead
    { filename: X, options: one({ 'apps/api/src/x/a.ts': '1' }), code: Q(1), errors: [{ messageId: 'noCount' }] },
    { filename: X, options: one({ 'apps/api/src/x/a.ts': 1.5 }), code: Q(1), errors: [{ messageId: 'noCount' }] },
    // a glob with no `uncounted` why is a missing count too
    { filename: X, options: [{ allow: [{ files: ['apps/api/src/x/**'], reason: R }] }], code: Q(1), errors: [{ messageId: 'noCount', data: { files: 'apps/api/src/x/**', file: 'apps/api/src/x/**' } }] },
    { filename: X, options: [{ allow: [{ files: ['apps/api/src/x/**'], reason: R, uncounted: '  ' }] }], code: Q(1), errors: [{ messageId: 'noCount' }] },
    // a missing reason is still reported first
    { filename: X, options: [{ allow: [{ files: ['apps/api/src/x/a.ts'] }] }], code: Q(1), errors: [{ messageId: 'noReason' }] },
    // ---- the job and worker globs are gone (FOLLOW-5): a job or worker file not on the list is checked like any other ----------
    { filename: '/repo/apps/api/src/modules/orders/jobs/seller-confirm-timeout.job.ts', options: opts, code: `import { Pool } from 'pg'; async function run(pool: Pool) { await pool.query('SELECT 1'); }`, errors: [raw('pool', 'pool')] },
    { filename: '/repo/apps/api/src/modules/x/y.cadence-job.ts', options: opts, code: `import { Pool } from 'pg'; declare const p: Pool; p.query('x');`, errors: [raw('p', 'pool')] },
    { filename: '/repo/apps/worker/src/jobs/new-thing.job.ts', options: opts, code: `import { Pool } from 'pg'; declare const p: Pool; p.query('x');`, errors: [raw('p', 'pool')] },
    // an allow entry WITHOUT a reason is itself an error
    { filename: '/repo/apps/api/src/x/y.ts', options: [{ allow: [{ files: ['apps/api/src/x/**'] }] }], code: `const a = 1;`, errors: [{ messageId: 'noReason' }] },
    { filename: '/repo/apps/api/src/x/y.ts', options: [{ allow: [{ files: ['apps/api/src/x/**'], reason: '   ' }] }], code: `const a = 1;`, errors: [{ messageId: 'noReason' }] },
  ],
});

describe('tenant-guard allow-list', () => {
  it('every entry has a non-empty reason and at least one file glob', () => {
    assert.ok(ALLOW.length > 0);
    for (const e of ALLOW) {
      assert.ok(Array.isArray(e.files) && e.files.length > 0, JSON.stringify(e));
      assert.ok(typeof e.reason === 'string' && e.reason.trim().length >= 40, `reason too thin for ${e.files[0]}`);
    }
  });
  it('is narrow: only admin-api is allowed whole (Law 11); api and worker src only by named files (FOLLOW-5 L-1)', () => {
    const globs = ALLOW.flatMap((e) => e.files).filter((g) => /[*?]/.test(g)).sort();
    assert.deepEqual(globs, [
      '**/*.e2e-spec.ts', '**/*.integration.spec.ts', '**/*.spec.ts', '**/__tests__/**',
      'apps/*/test/**', 'apps/admin-api/src/**', 'db/**', 'scripts/**', 'tools/**',
    ]);
    const wholeApps = globs.filter((g) => /^apps\/[^/]+\/src\/\*\*$/.test(g));
    assert.deepEqual(wholeApps, ['apps/admin-api/src/**']);
  });
  it('is exact (FOLLOW-5 L-1): every named file has a positive integer count, one key per named file; every glob entry says why it is uncounted', () => {
    for (const e of ALLOW) {
      const named = e.files.filter((f) => !/[*?]/.test(f));
      const globbed = e.files.filter((f) => /[*?]/.test(f));
      assert.deepEqual(Object.keys(e.counts ?? {}).sort(), [...named].sort(), `counts keys must be exactly the named files: ${e.files[0]}`);
      for (const f of named) assert.ok(Number.isInteger(e.counts[f]) && e.counts[f] >= 1, `${f}: ${e.counts[f]}`);
      if (globbed.length) assert.ok(typeof e.uncounted === 'string' && e.uncounted.trim().length >= 40, `uncounted why too thin for ${globbed[0]}`);
      else assert.equal(e.uncounted, undefined, `${e.files[0]}: an entry of named files carries counts, not an uncounted why`);
    }
    const named = ALLOW.flatMap((e) => e.files.filter((f) => !/[*?]/.test(f)));
    assert.equal(new Set(named).size, named.length, 'no file is named twice');
    // the measured totals (a real run with allowances off): FOLLOW-5 97 named files, 374 raw queries; FOLLOW-6 R-1 +106 in 18 more
    // files (G1 46, G2 51, G3 6, G4 1, G5 1, G6 1 — survey_follow6.md §2)
    // FOLLOW-11 R-3: −1 file — settlement-cycle.repository.ts left the list (its two TRUE POSITIVE reads now go through forTenant)
    // FOLLOW-17b E-1: +1 — payout-batch-expiry.job.ts (the kv_relay claim of the payout-batch expiry clock, behind payout_batch_expiry)
    // FOLLOW-18 D-1: +1 — payout-batch-stall-release.job.ts (the kv_relay claim of the stall-release clock, behind payout_batch_stall_release)
    // FOLLOW-19 R-2: +1 — payout-reconciliation.job.ts (the kv_relay candidate read of the reconciliation clock, behind payout_reconciliation)
    assert.equal(named.length, 117);
    // FOLLOW-10b P-1: +1 — pending-plan-change.job.ts reads its flag (`plan_downgrade_apply`) before anything else (480 → 481)
    // FOLLOW-11 R-3: −2 — settlement-cycle.repository.ts's getById + sellersInPeriod read through the tenancy context (481 → 479)
    // FOLLOW-14 F13-3: +2 — pending-plan-change.job.ts reads the tenant's owners and the two plan names its notice carries (479 → 481)
    // FOLLOW-17b E-1: +4 — payout-batch-expiry.job.ts's BEGIN, findDueForExpiry hand-off, COMMIT, ROLLBACK (481 → 485)
    // FOLLOW-18 D-1: +4 — payout-batch-stall-release.job.ts's BEGIN, findStalledForRelease hand-off, COMMIT, ROLLBACK (485 → 489)
    // FOLLOW-19 R-2: +4 — payout-reconciliation.job.ts's BEGIN, findStaleProcessing hand-off, COMMIT, ROLLBACK (489 → 493)
    assert.equal(ALLOW.reduce((a, e) => a + Object.values(e.counts ?? {}).reduce((x, y) => x + y, 0), 0), 493);
  });
  it('FOLLOW-7 H-2: a ceiling (`max`) sits only on an uncounted glob, is a positive integer and says why; the tests glob carries one', () => {
    for (const e of ALLOW) {
      if (e.max === undefined) { assert.equal(e.maxReason, undefined, `${e.files[0]}: maxReason without max`); continue; }
      assert.ok(typeof e.uncounted === 'string', `${e.files[0]}: a ceiling belongs on an uncounted glob (named files carry exact counts)`);
      assert.ok(Number.isInteger(e.max) && e.max >= 1, `${e.files[0]}: max ${e.max}`);
      assert.ok(typeof e.maxReason === 'string' && e.maxReason.trim().length >= 40, `${e.files[0]}: maxReason too thin`);
    }
    const tests = ALLOW.find((e) => e.files.includes('**/__tests__/**'));
    // the total across the linted specs at HEAD aa2a395a (check-tenant-guard-ceiling.js): raising it is a reviewed edit
    // 5117 at FOLLOW-7; +4 kv_relay proofs at FOLLOW-8; +26 at FOLLOW-10b, the dark jobs' kv_relay proofs; +69 at HARDEN-2 (the payout gate's
    // probes — HARDEN-2 raised `max` to 5216 without moving this pin, so the spec failed at HEAD; FOLLOW-11 found it); +29 at FOLLOW-11, the
    // founder's three rules proven OFF and ON; +19 at FOLLOW-13, the nightly statement clock proven OFF and ON and the stricter kv_admin
    // grant probes (maxReason)
    // FOLLOW-14: +17, the follow14-dark-jobs-speak integration spec (5281); FOLLOW-16: +66 — FOLLOW-15's follow15-owner-signs spec (+41, landed
    // without raising `max`, so the ceiling check was red at HEAD cd149139) and the follow16-same-clock spec (+25) (maxReason)
    // FOLLOW-17b: +33 — the follow17b-batch-expiry integration spec (+22) and the HARDEN-2 release matrix (+11) (maxReason)
    // FOLLOW-18: +39 — the follow18-stall-release integration spec (+32) and the HARDEN-2 attempts probes + stall release matrix (+7) (maxReason)
    // FOLLOW-19: +23 — the follow19-payout-recon integration spec (maxReason)
    // FOLLOW-20: +15 (5457); FOLLOW-21: +21 — the follow21-settlement-legs integration spec (maxReason)
    // FOLLOW-22: +16 — the follow22-owner-notice integration spec; FOLLOW-23: +19 — the follow23-owner-desk integration spec (maxReason)
    // FOLLOW-25: +20 — the follow25-three-truths integration spec (maxReason)
    assert.equal(tests.max, 5533);
    assert.deepEqual(ALLOW.filter((e) => e.max !== undefined).map((e) => e.files[0]), ['**/__tests__/**']);
  });
  it('FOLLOW-6: no entry claims kv_relay holds "its own grants" — its privileges are per table, checked by the N-5 gate', () => {
    for (const e of ALLOW) assert.doesNotMatch(e.reason, /its own grants/, e.files[0]);
    // the entries for code that RUNS AS kv_relay open their reason by saying so (apps/api/test/kv-relay/extract.js reads them that way)
    const relay = ALLOW.filter((e) => /^(kv_relay\b|apps\/worker connects only as kv_relay)/.test(e.reason));
    assert.equal(relay.length, 3);
    for (const e of relay) assert.match(e.reason, /N-5 gate/, e.files[0]);
  });
  it('the true positives left in place are marked with a follow item', () => {
    const tp = ALLOW.filter((e) => /TRUE POSITIVE/.test(e.reason));
    // FOLLOW-4 T-1: plan-usage was fixed and left the list; FOLLOW-11 R-3: settlement-cycle followed (its reads go through forTenant,
    // behind `settlement_cycles`, OFF) — no true positive is left in place
    assert.deepEqual(tp.flatMap((e) => e.files).sort(), []);
    assert.ok(!ALLOW.flatMap((e) => e.files).includes('apps/api/src/modules/tenancy/repositories/plan-usage.repository.ts'));
    assert.ok(!ALLOW.flatMap((e) => e.files).includes('apps/api/src/modules/payments/repositories/settlement-cycle.repository.ts'));
    for (const e of tp) assert.match(e.follow, /^FOLLOW-4 /);
  });
  it('globs match as a path suffix at a / boundary', () => {
    const { globToRegExp } = rule;
    assert.ok(globToRegExp('apps/api/src/**/jobs/**').test('/x/apps/api/src/modules/a/jobs/b.ts'));
    assert.ok(globToRegExp('apps/api/src/**/*.job.ts').test('/x/apps/api/src/core/media/image-processing.job.ts'));
    assert.ok(!globToRegExp('apps/api/src/**/*.job.ts').test('/x/apps/api/src/core/media/image-processing.job.ts.bak'));
    assert.ok(!globToRegExp('apps/api/src/core/health/health.controller.ts').test('/x/myapps/api/src/core/health/health.controller.ts'));
    assert.ok(globToRegExp('**/__tests__/**').test('/x/apps/api/src/a/__tests__/b.spec.ts'));
  });
});
