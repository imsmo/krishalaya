#!/usr/bin/env node
// tools/scripts/check-no-unsafe-unwrapped.js · PC-56 ASYNC-1 guard. Next 15's codemod left `UnsafeUnwrappedCookies` /
// `UnsafeUnwrappedHeaders` (and the other `UnsafeUnwrapped*` types) casts on synchronous `cookies()` / `headers()` / `draftMode()` /
// `params` / `searchParams` reads; ASYNC-1 replaced every one with an awaited read. Next 16 removes synchronous access, so the
// casts must not come back. This fails (exit 1) on ANY occurrence of the text `UnsafeUnwrapped` in a file under `apps/*/src` —
// code, test or comment alike, with no allow-list: there is no legitimate use left.
// Second rule (the same escape without the type's name, e.g. `(cookies() as any).get(…)`): in a NON-test source file, every code line's
// `cookies()` / `headers()` / `draftMode()` call (the bare next/headers functions — not `x.headers()`) must be directly awaited.
// Comment lines are skipped; test files are skipped (they quote source shapes in strings).
// usage: node tools/scripts/check-no-unsafe-unwrapped.js [--root <repo root>]   (default: the repo this file lives in)
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const NEEDLE = 'UnsafeUnwrapped';
const BARE_CALL = /(^|[^.\w$])(cookies|headers|draftMode)\(\)/g;
const isTestFile = (rel) => /\/src\/(test|test-render)\//.test(rel) || /\.(spec|test)\.[jt]sx?$/.test(rel);
const isCommentLine = (l) => /^\s*(\/\/|\*|\/\*)/.test(l);
const SKIP_DIRS = new Set(['node_modules', '.next', 'dist', 'build', 'coverage', '.turbo']);

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), out); }
    else if (e.isFile()) out.push(path.join(dir, e.name));
  }
  return out;
}

/** Every `file:line: text` under `<root>/apps/<app>/src` that contains the needle. */
function findUnsafeUnwrapped(root) {
  const apps = path.join(root, 'apps');
  const hits = [];
  if (!fs.existsSync(apps)) return hits;
  for (const app of fs.readdirSync(apps, { withFileTypes: true })) {
    if (!app.isDirectory()) continue;
    const src = path.join(apps, app.name, 'src');
    if (!fs.existsSync(src)) continue;
    for (const f of walk(src, [])) {
      const text = fs.readFileSync(f, 'utf8');
      const rel = path.relative(root, f).split(path.sep).join('/');
      const code = /\.[jt]sx?$/.test(f) && !isTestFile(rel);
      text.split('\n').forEach((l, i) => {
        if (l.includes(NEEDLE)) { hits.push(`${rel}:${i + 1}: ${l.trim()}`); return; }
        if (!code || isCommentLine(l)) return;
        for (const m of l.matchAll(BARE_CALL)) {
          const before = l.slice(0, m.index + m[1].length);
          if (!/\bawait\s*$/.test(before)) { hits.push(`${rel}:${i + 1}: ${m[2]}() not awaited: ${l.trim()}`); break; }
        }
      });
    }
  }
  return hits;
}

if (require.main === module) {
  const i = process.argv.indexOf('--root');
  const root = i > 0 ? path.resolve(process.argv[i + 1]) : path.resolve(__dirname, '..', '..');
  const hits = findUnsafeUnwrapped(root);
  if (hits.length) {
    console.error(`✗ ${hits.length} \`${NEEDLE}\` cast(s) or un-awaited cookies()/headers()/draftMode() call(s) under apps/*/src — await them instead (PC-56 ASYNC-1):`);
    for (const h of hits) console.error(`  ${h}`);
    process.exit(1);
  }
  console.log(`✓ no \`${NEEDLE}\` and no un-awaited cookies()/headers()/draftMode() under apps/*/src`);
}

module.exports = { findUnsafeUnwrapped, NEEDLE };
