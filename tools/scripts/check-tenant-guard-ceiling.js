#!/usr/bin/env node
// tools/scripts/check-tenant-guard-ceiling.js · PC-56 FOLLOW-7 H-2 — A CEILING ON THE UNCOUNTED GLOBS OF THE tenant-guard ALLOW-LIST.
//
// Most tenant-guard allowances are EXACT per file (FOLLOW-5 L-1). A few stay `uncounted` globs, because an exact count there would
// churn on every edit — above all the tests glob (`**/__tests__/**`, `*.spec.ts`, …: 5,082 raw queries in 215 spec files at
// FOLLOW-6, +267 in one wave, unreviewed). An uncounted entry may now carry a CEILING: `max` (the total recorded when it was set) and
// `maxReason` (why that number). This script runs the tenant-guard rule with allowances OFF over every linted file whose allowance is
// such an entry, sums the hits across the glob and fails (exit 1) when the total is ABOVE `max`. Raising `max` is a reviewed edit
// of tenant-guard.allow.js; a total below it is reported (lower it when convenient) but does not fail — spec deletions are churn too.
//
// WHY A SCRIPT AND NOT THE RULE: ESLint runs a rule per file, with no hook after the last file. A total accumulated across files in a
// rule's module state would be wrong whenever ESLint lints a SUBSET (an editor, `eslint <file>`, lint-staged, `--cache` skipping
// unchanged files) or spreads files over worker threads (`--concurrency`), and a per-file rule cannot tell which case it is in. A total
// is only sound over the whole glob, so it is measured here, over exactly what the app lint scripts lint (`apps/{api,worker,admin-api}
// /src/**/*.ts`), with the SAME per-file rule options eslint.config.mjs gives (e.g. the worker's `contextTypes`), allowances off.
//
// usage: node tools/scripts/check-tenant-guard-ceiling.js   (after `pnpm install`: it loads eslint and the repo's config)
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..', '..');
/** What the app lint scripts lint (`eslint "src/**\/*.ts"` in apps/api, apps/worker, apps/admin-api). */
const LINTED = ['apps/api/src', 'apps/worker/src', 'apps/admin-api/src'];
const RULE_ID = 'krishalaya/tenant-guard';

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (p.endsWith('.ts') && !p.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

/** The allow-list entry that applies to a file: the FIRST with a matching file/glob (allowance.js's own rule). */
function entryFor(rel, allow, globToRegExp) {
  return allow.find((e) => e.files.some((g) => globToRegExp(g).test(rel))) || null;
}

/**
 * Measure every entry that carries a `max`. Returns [{ entry, max, total, files: [{ rel, n }] }].
 *   root       the repository root (a throwaway tree in the specs)
 *   allow      the tenant-guard allow-list
 *   optionsFor (abs) => Promise<object>   the rule's options for that file, from the real config (allowances are switched off here)
 */
async function measureCeilings({ root = REPO, allow, optionsFor } = {}) {
  const req = (m) => require(require.resolve(m, { paths: [REPO] }));
  const { Linter } = req('eslint');
  const tseslint = req('typescript-eslint');
  const rule = require(path.join(REPO, 'packages/config/eslint/rules/tenant-guard.js'));
  const { globToRegExp } = require(path.join(REPO, 'packages/config/eslint/rules/allowance.js'));
  allow = allow || require(path.join(REPO, 'packages/config/eslint/rules/tenant-guard.allow.js'));
  optionsFor = optionsFor || configOptions();

  const ceilings = allow.filter((e) => e.max !== undefined).map((entry) => ({ entry, max: entry.max, total: 0, files: [] }));
  if (ceilings.length === 0) return ceilings;
  const linter = new Linter({ configType: 'flat', cwd: root });
  for (const abs of LINTED.flatMap((d) => walk(path.join(root, d))).sort()) {
    const rel = path.relative(root, abs).split(path.sep).join('/');
    const c = ceilings.find((x) => x.entry === entryFor(rel, allow, globToRegExp));
    if (!c) continue;
    const options = { ...(await optionsFor(abs)), allow: [] };
    const config = [{ files: ['**/*.ts'], languageOptions: { parser: tseslint.parser }, plugins: { k: { rules: { 'tenant-guard': rule } } }, rules: { 'k/tenant-guard': ['error', options] } }];
    const msgs = linter.verify(fs.readFileSync(abs, 'utf8'), config, { filename: abs });
    const fatal = msgs.find((m) => m.fatal);
    if (fatal) throw new Error(`${rel}: ${fatal.message}`);
    const n = msgs.filter((m) => m.ruleId === 'k/tenant-guard').length;
    if (n > 0) { c.total += n; c.files.push({ rel, n }); }
  }
  return ceilings;
}

/** The tenant-guard options eslint.config.mjs gives a file (so the worker's `contextTypes` applies exactly where it does in lint). */
function configOptions() {
  const api = require(require.resolve('eslint', { paths: [REPO] }));
  let eslint = null;
  return async (abs) => {
    // the class the `eslint` CLI itself would use (flat config: eslint.config.mjs), on ESLint 8.57 and 9 alike
    if (!eslint) eslint = new (api.loadESLint ? await api.loadESLint() : api.ESLint)({ cwd: REPO });
    const cfg = await eslint.calculateConfigForFile(abs);
    const r = cfg && cfg.rules && cfg.rules[RULE_ID];
    if (!Array.isArray(r) || !r[1]) throw new Error(`${path.relative(REPO, abs)}: ${RULE_ID} is not configured for this file`);
    return r[1];
  };
}

/** { ok, lines }: ok is false when any total is above its max. */
function verdict(ceilings) {
  const lines = []; let ok = true;
  for (const c of ceilings) {
    const name = c.entry.files.join(', ');
    if (c.total > c.max) {
      ok = false;
      lines.push(`✗ tenant-guard ceiling: ${c.total} raw queries under [${name}], above its max of ${c.max} (+${c.total - c.max}).`);
      lines.push(`  A new raw query in a test needs review: remove it, or raise \`max\` in packages/config/eslint/rules/tenant-guard.allow.js (a reviewed edit, with maxReason).`);
      lines.push('  Largest files:');
      for (const f of [...c.files].sort((a, b) => b.n - a.n).slice(0, 10)) lines.push(`    ${f.rel}: ${f.n}`);
    } else if (c.total < c.max) {
      lines.push(`✓ tenant-guard ceiling: ${c.total} raw queries under [${name}], below its max of ${c.max} — lower \`max\` to ${c.total} when convenient.`);
    } else {
      lines.push(`✓ tenant-guard ceiling: ${c.total} raw queries under [${name}], at its max of ${c.max}.`);
    }
  }
  return { ok, lines };
}

if (require.main === module) {
  measureCeilings().then((ceilings) => {
    if (ceilings.length === 0) { console.error('✗ no tenant-guard allow-list entry carries a `max`: nothing to check'); process.exit(1); }
    const v = verdict(ceilings);
    for (const l of v.lines) (v.ok ? console.log : console.error)(l);
    process.exit(v.ok ? 0 : 1);
  }).catch((e) => { console.error(`✗ ${e && e.stack ? e.stack : e}`); process.exit(2); });
}

module.exports = { measureCeilings, verdict, entryFor, LINTED };
