// tools/scripts/__tests__/check-tenant-guard-ceiling.test.js · PC-56 FOLLOW-7 H-2 — the ceiling check, on throwaway trees.
// (Run after `pnpm install`: the check loads eslint, typescript-eslint and the tenant-guard rule from the repository.)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { measureCeilings, verdict } = require('../check-tenant-guard-ceiling');

function tree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'follow7-ceiling-'));
  for (const [rel, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), body); }
  return root;
}
const Q = (k) => `import { Pool } from 'pg'; declare const p: Pool;\n` + Array.from({ length: k }, (_, i) => `p.query('q${i}');`).join('\n');
const R = 'A synthetic allowance for the spec: its reason is long enough to pass the reason check.';
const TESTS = (max) => ({ files: ['**/__tests__/**', '**/*.spec.ts'], reason: R, uncounted: 'why a count cannot be exact here, for the spec', max, maxReason: R });
const NO_OPTIONS = async () => ({});
const FILES = {
  'apps/api/src/a/__tests__/a.spec.ts': Q(3),
  'apps/worker/src/b.spec.ts': Q(2),
  'apps/admin-api/src/c/__tests__/c.spec.ts': Q(1),
  'apps/api/src/a/a.service.ts': Q(7),          // not in the glob: an exact-count file, never part of the total
  'apps/api/test/helpers.ts': Q(9),             // not linted (outside src): not part of the total
};

test('the total is summed across the whole glob, over the linted src trees only', async () => {
  const [c] = await measureCeilings({ root: tree(FILES), allow: [TESTS(6)], optionsFor: NO_OPTIONS });
  assert.equal(c.total, 6);
  assert.deepEqual(c.files.map((f) => f.rel).sort(), ['apps/admin-api/src/c/__tests__/c.spec.ts', 'apps/api/src/a/__tests__/a.spec.ts', 'apps/worker/src/b.spec.ts']);
  assert.equal(verdict([c]).ok, true);
});

test('one raw query over the ceiling fails, naming the glob and the largest files', async () => {
  const v = verdict(await measureCeilings({ root: tree(FILES), allow: [TESTS(5)], optionsFor: NO_OPTIONS }));
  assert.equal(v.ok, false);
  assert.match(v.lines[0], /6 raw queries .* above its max of 5 \(\+1\)/);
  assert.ok(v.lines.some((l) => /apps\/api\/src\/a\/__tests__\/a\.spec\.ts: 3/.test(l)));
});

test('below the ceiling passes, and says the number can be lowered', async () => {
  const v = verdict(await measureCeilings({ root: tree(FILES), allow: [TESTS(9)], optionsFor: NO_OPTIONS }));
  assert.equal(v.ok, true);
  assert.match(v.lines[0], /below its max of 9 — lower `max` to 6/);
});

test('the first matching entry decides (allowance.js): a file claimed by an earlier entry is not in the glob total', async () => {
  const admin = { files: ['apps/admin-api/src/**'], reason: R, uncounted: 'the admin realm, for the spec: a long enough why' };
  const [c] = await measureCeilings({ root: tree(FILES), allow: [admin, TESTS(5)], optionsFor: NO_OPTIONS });
  assert.equal(c.total, 5);
});

test('the per-file rule options from the config are applied (the worker `contextTypes`)', async () => {
  const files = { 'apps/worker/src/__tests__/j.spec.ts': `import { JobCtx } from './index'; async function run({ client }: JobCtx) { await client.query('x'); }` };
  const withCtx = async (abs) => (abs.includes('/apps/worker/') ? { contextTypes: { JobCtx: ['client'] } } : {});
  assert.equal((await measureCeilings({ root: tree(files), allow: [TESTS(1)], optionsFor: withCtx }))[0].total, 1);
  assert.equal((await measureCeilings({ root: tree(files), allow: [TESTS(1)], optionsFor: NO_OPTIONS }))[0].total, 0);
});
