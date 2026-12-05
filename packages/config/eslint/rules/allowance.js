// packages/config/eslint/rules/allowance.js · PC-56 FOLLOW-5 L-1 — EXACT allowances for the two law rules.
//
// Until FOLLOW-5 an allow-list entry exempted whole files: a NEW raw `.query(` (tenant-guard) or `Number(x_minor)` (no-float-money)
// added to an allowed file went unseen. Now each allowed FILE carries the exact number of hits it may have (not line numbers:
// those rot on every edit), and the rule runs its normal detection on that file and compares at `Program:exit`:
//   • more hits than the count  → every hit past n is reported, `overAllowance` ("file allows n, found m; a new one needs review");
//   • fewer hits than the count → one report on line 1, `staleAllowance` ("file allows n, found m; lower the count"), so the list
//     cannot drift loose;
//   • a file with no count      → reported on line 1 like a missing reason (`noCount`).
//
// ENTRY SHAPE (tenant-guard.allow.js / no-float-money.allow.js):
//   { files: ['<file>', …], counts: { '<file>': n, … }, reason: '…', follow?: '…' }
//   `counts` has one key per named file in `files`, each a positive integer measured by a real run of the rule with allowances off.
//   A GLOB in `files` (one with `*` or `?`) cannot carry a count: the entry must instead say, in `uncounted`, why a count cannot be
//   exact there. Such a glob exempts its files whole, as before. Prefer named files.
//   PC-56 FOLLOW-7 H-2: an uncounted entry MAY carry a ceiling, `max` (the total across the whole glob when it was recorded) with
//   `maxReason`. The rule itself ignores it — a total across files cannot be computed soundly per file — and
//   tools/scripts/check-tenant-guard-ceiling.js (CI) fails when the glob's total is above it. Raising it is a reviewed edit.
'use strict';

/** A minimal glob → RegExp: `**` any depth, `*` within one segment, `?` one char. Matched as a path SUFFIX at a `/` boundary,
 *  so `apps/api/src/core/database/**` matches wherever the repository is checked out. */
function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') { re += '.*'; i++; if (glob[i + 1] === '/') i++; }
      else re += '[^/]*';
    } else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`(^|/)${re}$`);
}

const isGlob = (g) => /[*?]/.test(g);
const isCount = (n) => Number.isInteger(n) && n >= 1;
const hasText = (s) => typeof s === 'string' && s.trim().length > 0;

/** The JSON schema of the `allow` option, shared by both rules. Counts are validated by the rule (reported), not by the schema
 *  (a schema failure would crash the whole lint run instead of pointing at the entry). */
const ALLOW_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      files: { type: 'array', items: { type: 'string' }, minItems: 1 },
      counts: { type: 'object' },
      uncounted: { type: 'string' },
      max: { type: 'integer' },
      maxReason: { type: 'string' },
      reason: { type: 'string' },
      follow: { type: 'string' },
    },
    required: ['files'],
    additionalProperties: false,
  },
};

/**
 * The allowance that applies to `filename`: the FIRST entry with a file/glob matching it, or null.
 *   { glob, files, problem: 'noReason' | 'noCount' | null, count: n | null }   (count null ⇒ an uncounted glob: exempt whole)
 */
function resolveAllowance(filename, allow) {
  for (const entry of allow || []) {
    const glob = entry.files.find((g) => globToRegExp(g).test(filename));
    if (glob === undefined) continue;
    const files = entry.files.join(', ');
    if (!hasText(entry.reason)) return { glob, files, problem: 'noReason', count: null };
    if (isGlob(glob)) {
      return hasText(entry.uncounted) ? { glob, files, problem: null, count: null } : { glob, files, problem: 'noCount', count: null };
    }
    const count = entry.counts && Object.prototype.hasOwnProperty.call(entry.counts, glob) ? entry.counts[glob] : undefined;
    return isCount(count) ? { glob, files, problem: null, count } : { glob, files, problem: 'noCount', count: null };
  }
  return null;
}

function render(template, data) {
  return String(template).replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => (data && k in data ? String(data[k]) : m));
}

const byPosition = (a, b) => (a.node.range[0] - b.node.range[0]) || (a.node.range[1] - b.node.range[1]);

/**
 * Wrap a rule's detection with the allowance. `detect(report)` builds the rule's listeners and reports each hit through
 * `report(descriptor)`; `messages` is the rule's meta.messages (to render a hit into an overAllowance report).
 */
function withAllowance(context, messages, detect) {
  const filename = String(context.filename ?? context.getFilename()).replace(/\\/g, '/');
  const a = resolveAllowance(filename, context.options[0] && context.options[0].allow);
  if (!a) return detect((d) => context.report(d));
  if (a.problem) {
    return {
      Program(node) {
        context.report({ node, loc: { line: 1, column: 0 }, messageId: a.problem, data: { files: a.files, file: a.glob } });
      },
    };
  }
  if (a.count === null) return {};   // an uncounted glob, with a reason and a why

  const hits = [];
  const listeners = detect((d) => hits.push(d));
  const before = listeners['Program:exit'];
  listeners['Program:exit'] = (node) => {
    if (before) before(node);
    const n = a.count;
    const m = hits.length;
    if (m > n) {
      for (const d of hits.sort(byPosition).slice(n)) {
        context.report({ node: d.node, messageId: 'overAllowance', data: { n, m, what: render(messages[d.messageId], d.data) } });
      }
    } else if (m < n) {
      context.report({ node, loc: { line: 1, column: 0 }, messageId: 'staleAllowance', data: { n, m } });
    }
  };
  return listeners;
}

module.exports = { globToRegExp, isGlob, isCount, resolveAllowance, withAllowance, ALLOW_SCHEMA };
