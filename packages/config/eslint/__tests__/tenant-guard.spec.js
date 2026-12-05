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
    // ALLOW-LIST: a kv_relay job, admin-api, a named platform read-model, the tenancy context itself, a spec, a migration script
    { filename: '/repo/apps/api/src/modules/orders/jobs/seller-confirm-timeout.job.ts', options: opts, code: `import { Pool } from 'pg'; async function run(pool: Pool) { await pool.query('SELECT 1'); }` },
    { filename: '/repo/apps/admin-api/src/modules/x/repositories/x.repository.ts', options: opts, code: `import { Pool } from 'pg'; const p = new Pool(); p.query('SELECT 1');` },
    { filename: '/repo/apps/api/src/core/health/health.controller.ts', options: opts, code: `import { PgPoolProvider } from 'x'; class H { constructor(private readonly pools: PgPoolProvider) {} f() { return this.pools.writer(0).query('SELECT 1'); } }` },
    { filename: '/repo/apps/api/src/core/database/unit-of-work.pg.ts', options: opts, code: `import { PoolClient } from 'pg'; async function f(c: PoolClient) { await c.query('BEGIN'); }` },
    { filename: '/repo/apps/api/src/modules/orders/__tests__/x.integration.spec.ts', options: opts, code: `import { Pool } from 'pg'; new Pool().query('SELECT 1');` },
    { filename: '/repo/apps/worker/src/jobs/webhook-delivery.job.ts', options: opts, code: `import { Pool } from 'pg'; declare const p: Pool; p.query('x');` },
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
  it('is narrow: no entry allows a whole app except admin-api (Law 11) and worker (kv_relay only); api src only by named files or the job patterns', () => {
    const globs = ALLOW.flatMap((e) => e.files);
    const wholeApps = globs.filter((g) => /^apps\/[^/]+\/src\/\*\*$/.test(g)).sort();
    assert.deepEqual(wholeApps, ['apps/admin-api/src/**', 'apps/worker/src/**']);
    for (const g of globs.filter((x) => x.startsWith('apps/api/src/') && x.includes('*'))) {
      assert.match(g, /^apps\/api\/src\/\*\*\/(jobs\/\*\*|\*\.job\.ts|\*\.cadence-job\.ts|\*\.cadence-jobs\.ts)$/, g);
    }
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
