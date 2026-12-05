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
    // ALLOW-LIST (real list): a named kv_relay job AT its count (1), admin-api (an uncounted glob), a named platform read-model at
    // its count (1), a worker file at its count (1), a spec (an uncounted glob)
    { filename: '/repo/apps/api/src/core/tenancy-context/storefront-public-stats.job.ts', options: opts, code: `import { Pool } from 'pg'; async function run(pool: Pool) { await pool.query('SELECT 1'); }` },
    { filename: '/repo/apps/admin-api/src/modules/x/repositories/x.repository.ts', options: opts, code: `import { Pool } from 'pg'; const p = new Pool(); p.query('SELECT 1'); p.query('SELECT 2'); p.query('SELECT 3');` },
    { filename: '/repo/apps/api/src/core/health/health.controller.ts', options: opts, code: `import { PgPoolProvider } from 'x'; class H { constructor(private readonly pools: PgPoolProvider) {} f() { return this.pools.writer(0).query('SELECT 1'); } }` },
    { filename: '/repo/apps/worker/src/db.ts', options: opts, code: `import { Pool } from 'pg'; declare const p: Pool; p.query('x');` },
    { filename: '/repo/apps/api/src/modules/orders/__tests__/x.integration.spec.ts', options: opts, code: `import { Pool } from 'pg'; new Pool().query('SELECT 1'); new Pool().query('SELECT 2');` },
    { filename: '/repo/apps/worker/src/__tests__/webhook-delivery.spec.ts', options: opts, code: `import { Pool } from 'pg'; declare const p: Pool; p.query('x');` },   // worker specs: the tests glob
    // FOLLOW-5 L-1 · EXACT COUNT: hits == count is clean (1, 2 and 3 hits), whatever else is in the file
    { filename: X, options: one({ 'apps/api/src/x/a.ts': 1 }), code: Q(1) },
    { filename: X, options: one({ 'apps/api/src/x/a.ts': 3 }), code: Q(3) + `\nfunction g(tx: { query(s: string): void }) { tx.query('not raw'); }` },
    { filename: '/repo/apps/api/src/x/b.ts', options: [{ allow: [{ files: ['apps/api/src/x/a.ts', 'apps/api/src/x/b.ts'], counts: { 'apps/api/src/x/a.ts': 5, 'apps/api/src/x/b.ts': 2 }, reason: R }] }], code: Q(2) },
    // an uncounted glob with a reason and an `uncounted` why exempts its files whole, as before
    { filename: X, options: [{ allow: [{ files: ['apps/api/src/x/**'], reason: R, uncounted: 'why a count cannot be exact here' }] }], code: Q(4) },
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
    { filename: '/repo/apps/worker/src/jobs/webhook-delivery.job.ts', options: opts, code: `import { Pool } from 'pg'; declare const p: Pool; p.query('x');`, errors: [stale(10, 1)] },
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
    // the measured totals at FOLLOW-5 (a real run with allowances off): 97 named files, 374 raw queries
    assert.equal(named.length, 97);
    assert.equal(ALLOW.reduce((a, e) => a + Object.values(e.counts ?? {}).reduce((x, y) => x + y, 0), 0), 374);
  });
  it('the true positives left in place are marked with a follow item', () => {
    const tp = ALLOW.filter((e) => /TRUE POSITIVE/.test(e.reason));
    // FOLLOW-4 T-1: plan-usage was fixed and left the list; settlement-cycle stays, STOPPED by the money rule (survey_follow4.md §1)
    assert.deepEqual(tp.flatMap((e) => e.files).sort(), [
      'apps/api/src/modules/payments/repositories/settlement-cycle.repository.ts',
    ]);
    assert.ok(!ALLOW.flatMap((e) => e.files).includes('apps/api/src/modules/tenancy/repositories/plan-usage.repository.ts'));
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
