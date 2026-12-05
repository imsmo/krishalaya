// tools/scripts/__tests__/check-no-unsafe-unwrapped.test.js · PC-56 ASYNC-1 — the guard itself, on throwaway trees, plus the real repo.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { findUnsafeUnwrapped } = require('../check-no-unsafe-unwrapped');

const SCRIPT = path.join(__dirname, '..', 'check-no-unsafe-unwrapped.js');
const REPO = path.join(__dirname, '..', '..', '..');
function tree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'async1-guard-'));
  for (const [rel, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), body); }
  return root;
}
const run = (root) => spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8' });

test('a cast in an app source file is found and the script exits 1', () => {
  const root = tree({ 'apps/web-x/src/lib/auth.ts': "import { cookies } from 'next/headers';\nconst v = (cookies() as unknown as UnsafeUnwrappedCookies).get('a');\n" });
  assert.deepEqual(findUnsafeUnwrapped(root), ["apps/web-x/src/lib/auth.ts:2: const v = (cookies() as unknown as UnsafeUnwrappedCookies).get('a');"]);
  const r = run(root);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /apps\/web-x\/src\/lib\/auth\.ts:2/);
});

test('tests and comments count too (no allow-list)', () => {
  const root = tree({ 'apps/web-y/src/test/a.spec.ts': '// was UnsafeUnwrappedHeaders\n', 'apps/web-y/src/test-render/b.render.test.tsx': 'type X = UnsafeUnwrappedDraftMode;\n' });
  assert.equal(findUnsafeUnwrapped(root).length, 2);
  assert.equal(run(root).status, 1);
});

test('outside apps/*/src (node_modules, .next, other dirs) is not scanned; a clean tree exits 0', () => {
  const root = tree({
    'apps/web-x/src/lib/auth.ts': "const v = (await cookies()).get('a');\n",
    'apps/web-x/node_modules/next/x.d.ts': 'export type UnsafeUnwrappedCookies = 1;\n',
    'apps/web-x/src/node_modules/y.d.ts': 'UnsafeUnwrappedCookies\n',
    'apps/web-x/.next/server/a.js': 'UnsafeUnwrappedCookies\n',
    'packages/ui/src/a.ts': 'UnsafeUnwrappedCookies\n',
  });
  assert.deepEqual(findUnsafeUnwrapped(root), []);
  const r = run(root);
  assert.equal(r.status, 0, r.stderr);
});

test('an un-awaited cookies()/headers()/draftMode() in app code is found (the `as any` escape); awaited, member calls, comments and tests are not', () => {
  const root = tree({
    'apps/web-x/src/lib/i18n.ts': "const a = (cookies() as any).get('l');\nconst b = (await headers()).get('h');\nconst c = await cookies();\n// the cookies() read\nconst d = cfg.headers();\n",
    'apps/web-x/src/lib/mode.ts': 'const on = draftMode().isEnabled;\n',
    'apps/web-x/src/test/a.spec.ts': "expect(src.indexOf('cookies().set(')).toBe(-1);\n",
  });
  assert.deepEqual(findUnsafeUnwrapped(root), [
    "apps/web-x/src/lib/i18n.ts:1: cookies() not awaited: const a = (cookies() as any).get('l');",
    'apps/web-x/src/lib/mode.ts:1: draftMode() not awaited: const on = draftMode().isEnabled;',
  ]);
  assert.equal(run(root).status, 1);
});

test('the repository itself is clean', () => {
  assert.deepEqual(findUnsafeUnwrapped(REPO), []);
});
