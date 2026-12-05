// packages/config/eslint/__tests__/no-float-money.spec.js · PC-56 FOLLOW-3 G-1 — RuleTester spec for Law 2's lint rule.
'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { FlatRuleTester } = require('eslint/use-at-your-own-risk');
const tseslint = require('typescript-eslint');
const rule = require('../rules/no-float-money');
const ALLOW = require('../rules/no-float-money.allow');

FlatRuleTester.describe = describe;
FlatRuleTester.it = it;
FlatRuleTester.itOnly = it.only;

const tester = new FlatRuleTester({ languageOptions: { parser: tseslint.parser, ecmaVersion: 'latest', sourceType: 'module' } });
const F = '/repo/apps/api/src/modules/demo/domain/demo.ts';
const opts = [{ allow: ALLOW }];
// FOLLOW-5 L-1: exact allowances
const render = (t, d) => t.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => String(d[k]));
const over = (n, m, messageId, data, line) => ({ messageId: 'overAllowance', line, data: { n, m, what: render(rule.meta.messages[messageId], data) } });
const stale = (n, m) => ({ messageId: 'staleAllowance', line: 1, column: 1, data: { n, m } });
const ROY = '/repo/apps/api/src/modules/education/domain/royalty-split.ts';
const R = 'A synthetic allowance for the spec: its reason is long enough to pass the reason check.';
const one = (counts, extra = {}) => [{ allow: [{ files: ['apps/api/src/x/a.ts'], counts, reason: R, ...extra }] }];
const X = '/repo/apps/api/src/x/a.ts';

tester.run('no-float-money', rule, {
  valid: [
    { filename: F, options: opts, code: `const tax = (amount_minor * 1800n) / 10000n;` },
    { filename: F, options: opts, code: `const n = BigInt(row.amount_minor); const s = String(priceMinor);` },
    { filename: F, options: opts, code: `const totalMinor = 0n; const feeMinor = 250; let x_minor = -100;` },          // integer literals are fine
    { filename: F, options: opts, code: `const pct = Number(row.share_bps) / 100; const q = parseFloat(qtyText);` },  // not money names
    { filename: F, options: opts, code: `const half = amountMinor / 2n; const k = amountMinor * 3;` },                 // bigint divisor, integer factor
    { filename: F, options: opts, code: `const r = ratio * 0.5; const minorUnits = 1.5;` },                            // 'minorUnits' does not END in Minor
    { filename: F, options: opts, code: `const o = { amountMinor: '1999' }; function f(totalMinor = 0n) { return totalMinor; }` },
    { filename: F, options: opts, code: `Number.isSafeInteger(n); Number.isFinite(x);` },
    // ALLOW-LIST: the refusal message and the forged provider body (FOLLOW-4 M-1 took the provider edges OFF the list)
    { filename: '/repo/apps/api/src/modules/education/domain/royalty-split.ts', options: opts, code: `const m = \`bad gross \${Number(grossMinor)}\`;` },
    // FOLLOW-4 M-1: the checked helper is how an edge converts now — not a money-name Number() call, so not flagged
    { filename: '/repo/apps/api/src/modules/payments/gateway/razorpay.gateway.ts', options: opts, code: `JSON.stringify({ amount: minorToProviderNumber(input.amountMinor, { nonNegative: true }) });` },
    { filename: '/repo/apps/api/src/modules/payments/__tests__/store3c-capture-due.spec.ts', options: opts, code: `const b = { amount: Number(p.amountMinor) };` },
    // FOLLOW-5 L-1 · EXACT COUNT: hits == count is clean, mixed kinds count together
    { filename: '/repo/apps/api/src/__tests__/store3a-orders.integration.spec.ts', options: opts, code: `const a = { amount: Number(p.amountMinor) };\nconst b = { amount: Number(q.amountMinor) };` },
    { filename: X, options: one({ 'apps/api/src/x/a.ts': 3 }), code: `Number(a_minor);\nconst r = b_minor / 100;\nconst c = { feeMinor: 1.5 };\nBigInt(d_minor);` },
    { filename: X, options: [{ allow: [{ files: ['apps/api/src/x/**'], reason: R, uncounted: 'why a count cannot be exact here' }] }], code: `Number(a_minor); Number(b_minor);` },
  ],
  invalid: [
    { filename: F, options: opts, code: `const x = parseFloat(row.amount_minor);`, errors: [{ messageId: 'toFloat', data: { fn: 'parseFloat', name: 'amount_minor' } }] },
    { filename: F, options: opts, code: `const x = Number.parseFloat(totalMinor);`, errors: [{ messageId: 'toFloat', data: { fn: 'Number.parseFloat', name: 'totalMinor' } }] },
    { filename: F, options: opts, code: `const x = Number(p.amountMinor!);`, errors: [{ messageId: 'toFloat', data: { fn: 'Number', name: 'amountMinor' } }] },
    { filename: F, options: opts, code: `const x = Number(r['net_minor'] as string);`, errors: [{ messageId: 'toFloat', data: { fn: 'Number', name: 'net_minor' } }] },
    { filename: F, options: opts, code: `const x = Number(r?.price_minor);`, errors: [{ messageId: 'toFloat', data: { fn: 'Number', name: 'price_minor' } }] },
    { filename: F, options: opts, code: `const gst = gross_minor * 0.18;`, errors: [{ messageId: 'fractional', data: { name: 'gross_minor', lit: '0.18' } }] },
    { filename: F, options: opts, code: `const gst = 0.18 * grossMinor;`, errors: [{ messageId: 'fractional', data: { name: 'grossMinor', lit: '0.18' } }] },
    { filename: F, options: opts, code: `amountMinor *= 1.05;`, errors: [{ messageId: 'fractional', data: { name: 'amountMinor', lit: '1.05' } }] },
    { filename: F, options: opts, code: `const rupees = row.amount_minor / 100;`, errors: [{ messageId: 'perHundred', data: { name: 'amount_minor' } }] },
    { filename: F, options: opts, code: `const priceMinor = 9.99;`, errors: [{ messageId: 'floatLiteral', data: { name: 'priceMinor', lit: '9.99' } }] },
    { filename: F, options: opts, code: `let refund_minor = 0; refund_minor = -0.5;`, errors: [{ messageId: 'floatLiteral', data: { name: 'refund_minor', lit: '-0.5' } }] },
    { filename: F, options: opts, code: `const o = { totalMinor: 12.5 };`, errors: [{ messageId: 'floatLiteral', data: { name: 'totalMinor', lit: '12.5' } }] },
    { filename: F, options: opts, code: `function f(feeMinor = 0.25) { return feeMinor; }`, errors: [{ messageId: 'floatLiteral', data: { name: 'feeMinor', lit: '0.25' } }] },
    { filename: F, options: opts, code: `class C { capMinor = 1.5; }`, errors: [{ messageId: 'floatLiteral', data: { name: 'capMinor', lit: '1.5' } }] },
    { filename: F, options: opts, code: `o.amount_minor = 3.3;`, errors: [{ messageId: 'floatLiteral', data: { name: 'amount_minor', lit: '3.3' } }] },
    // a near-miss of an allow-listed file is not allowed
    { filename: '/repo/apps/api/src/modules/payments/gateway/razorpay.gateway2.ts', options: opts, code: `JSON.stringify({ amount: Number(input.amountMinor) });`, errors: [{ messageId: 'toFloat' }] },
    { filename: '/repo/apps/api/src/modules/payments/gateway/razorpay.gateway.ts', code: `Number(input.amountMinor);`, errors: [{ messageId: 'toFloat' }] },   // no options: nothing allowed
    // FOLLOW-4 M-1: the four provider-edge files are covered again WITH the real allow-list — an unchecked Number() there is an error
    { filename: '/repo/apps/api/src/modules/payments/gateway/razorpay.gateway.ts', options: opts, code: `JSON.stringify({ amount: Number(input.amountMinor) });`, errors: [{ messageId: 'toFloat' }] },
    { filename: '/repo/apps/api/src/modules/payments/gateway/razorpayx.gateway.ts', options: opts, code: `({ amount: Number(input.amountMinor) });`, errors: [{ messageId: 'toFloat' }] },
    { filename: '/repo/apps/api/src/modules/payments/services/payment.service.ts', options: opts, code: `({ amount: Number(p.amountMinor) });`, errors: [{ messageId: 'toFloat' }] },
    { filename: '/repo/apps/api/src/core/search/indices/listings.index.ts', options: opts, code: `({ price_sort: Number(row.price_minor) });`, errors: [{ messageId: 'toFloat' }] },
    { filename: '/repo/x/y.ts', options: [{ allow: [{ files: ['x/**'] }] }], code: `const a = 1;`, errors: [{ messageId: 'noReason' }] },
    // ---- FOLLOW-5 L-1 · OVER: a NEW Number(x_minor) in an allowed file is seen — every hit past n, in source order -------------
    { filename: ROY, options: opts, code: `const m = \`bad gross \${Number(grossMinor)}\`;\nconst x = Number(netMinor);`,
      errors: [over(1, 2, 'toFloat', { fn: 'Number', name: 'netMinor' }, 2)] },
    { filename: ROY, options: opts, code: `const x = row.net_minor / 100;\nconst m = \`bad gross \${Number(grossMinor)}\`;`,
      errors: [over(1, 2, 'toFloat', { fn: 'Number', name: 'grossMinor' }, 2)] },
    { filename: X, options: one({ 'apps/api/src/x/a.ts': 1 }), code: `Number(a_minor);\nconst g = gross_minor * 0.18;\nconst p = { priceMinor: 9.99 };`,
      errors: [over(1, 3, 'fractional', { name: 'gross_minor', lit: '0.18' }, 2), over(1, 3, 'floatLiteral', { name: 'priceMinor', lit: '9.99' }, 3)] },
    // ---- STALE: fewer hits than the count — one report on line 1 -----------------------------------------------------------
    { filename: ROY, options: opts, code: `const m = 'bad gross';`, errors: [stale(1, 0)] },
    { filename: '/repo/apps/api/src/__tests__/store3a-orders.integration.spec.ts', options: opts, code: `const a = { amount: Number(p.amountMinor) };`, errors: [stale(2, 1)] },
    // ---- MISSING COUNT: reported on line 1, like a missing reason ------------------------------------------------------------
    { filename: X, options: [{ allow: [{ files: ['apps/api/src/x/a.ts'], reason: R }] }], code: `Number(a_minor);`, errors: [{ messageId: 'noCount', line: 1, data: { files: 'apps/api/src/x/a.ts', file: 'apps/api/src/x/a.ts' } }] },
    { filename: X, options: one({ 'apps/api/src/x/b.ts': 1 }), code: `Number(a_minor);`, errors: [{ messageId: 'noCount' }] },
    { filename: X, options: one({ 'apps/api/src/x/a.ts': 0 }), code: `const a = 1;`, errors: [{ messageId: 'noCount' }] },
    { filename: X, options: [{ allow: [{ files: ['apps/api/src/x/**'], reason: R }] }], code: `Number(a_minor);`, errors: [{ messageId: 'noCount' }] },
  ],
});

describe('no-float-money allow-list', () => {
  it('every entry names files and gives a reason', () => {
    for (const e of ALLOW) {
      assert.ok(Array.isArray(e.files) && e.files.length > 0);
      assert.ok(typeof e.reason === 'string' && e.reason.trim().length >= 40, e.files[0]);
      for (const f of e.files) assert.doesNotMatch(f, /\*/, `allow-list entries are named files, not globs: ${f}`);
    }
  });
  it('is exact (FOLLOW-5 L-1): one positive integer count per named file, measured with allowances off (8 files, 12 hits: LINT-2 added two client files)', () => {
    for (const e of ALLOW) {
      assert.deepEqual(Object.keys(e.counts ?? {}).sort(), [...e.files].sort(), e.files[0]);
      for (const f of e.files) assert.ok(Number.isInteger(e.counts[f]) && e.counts[f] >= 1, `${f}: ${e.counts[f]}`);
      assert.equal(e.uncounted, undefined);
    }
    const counts = Object.assign({}, ...ALLOW.map((e) => e.counts));
    assert.deepEqual(counts, {
      'apps/api/src/modules/education/domain/royalty-split.ts': 1,
      'apps/api/src/__tests__/store3a-orders.integration.spec.ts': 2,
      'apps/api/src/__tests__/store4c-notifications-prefs.integration.spec.ts': 1,
      'apps/api/src/modules/payments/__tests__/order-reference-guard.spec.ts': 1,
      'apps/api/src/modules/payments/__tests__/store3c-capture-due.spec.ts': 1,
      'apps/api/src/modules/partner-api/__tests__/partner-webhook-projection.spec.ts': 1,
      'apps/web-partner/src/test/lender-figures.spec.ts': 4,          // LINT-2: the 2^53 proof spec
      'apps/mobile/src/core/payments/checkout.ts': 1,                // LINT-2: the Razorpay amount (open for the founder, M-1)
    });
  });
  it('the source (non-spec) entries are exactly the refusal message and the mobile Razorpay edge (FOLLOW-4 M-1 removed the server provider edges; LINT-2 names the one client edge)', () => {
    const src = ALLOW.flatMap((e) => e.files).filter((f) => !/__tests__|\.spec\.ts$|\/test\//.test(f)).sort();
    assert.deepEqual(src, [
      'apps/api/src/modules/education/domain/royalty-split.ts',
      'apps/mobile/src/core/payments/checkout.ts',
    ]);
    assert.ok(!ALLOW.some((e) => /M-1/.test(e.follow ?? '')), 'no entry still waits on FOLLOW-4 M-1');
  });
});
