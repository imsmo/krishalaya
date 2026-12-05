// apps/api/test/kv-relay/extract.js · PC-56 FOLLOW-6 N-5 — WHICH STATEMENTS DO THE kv_relay JOBS RUN?
//
// The tenant-guard rule already finds every raw query in the kv_relay files (it counts them on the allow-list). This runs the SAME
// rule, with allowances off and the worker's `contextTypes`, over every file whose allow-list entry says kv_relay, and returns each
// hit's statement as written in the source: the first argument of a raw `.query(…)` (whitespace collapsed), or, for an uncalled
// `<raw>.query` (FOLLOW-6 G6, `client.query.bind(client)`), the expression itself.
//
// Each statement also carries what the source alone can say about it:
//   • `sqls` — the concrete SQL text(s), when the argument is a literal, or a template / `a ? b : c` built only from literals and
//     constants declared at the top of the same file (every branch becomes one variant); null when it is truly dynamic;
//   • `adapter` — true when the argument is the parameter of the enclosing arrow function (`query: (sql, params) => client.query(sql,
//     params)`): the kv_relay client handed on as a TxContext, whose statements are the callee's, not this file's.
//
// `statements.js` must carry exactly these (follow6-kv-relay-registry.spec.ts checks it, statically), and the N-5 integration spec
// EXPLAINs each of them as kv_relay. A job file that gains a statement the registry does not list is a failing unit test.
'use strict';
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const { Linter } = require(require.resolve('eslint', { paths: [REPO] }));
const tseslint = require(require.resolve('typescript-eslint', { paths: [REPO] }));
const rule = require(path.join(REPO, 'packages/config/eslint/rules/tenant-guard.js'));
const ALLOW = require(path.join(REPO, 'packages/config/eslint/rules/tenant-guard.allow.js'));

/** The worker's wiring in eslint.config.mjs (FOLLOW-6 G2). */
const WORKER_CONTEXT_TYPES = { JobCtx: ['client'] };

const norm = (s) => s.replace(/\s+/g, ' ').trim();

/** An allow-list entry for code that RUNS AS kv_relay opens its reason by saying so (the jobs, the enumerators, the worker); other
 *  reasons may mention the role in passing. */
const KV_RELAY_ENTRY = /^(kv_relay\b|apps\/worker connects only as kv_relay)/;

/** The named files of every kv_relay allow-list entry. */
function kvRelayFiles() {
  return ALLOW.filter((e) => KV_RELAY_ENTRY.test(e.reason)).flatMap((e) => e.files.filter((f) => !/[*?]/.test(f))).sort();
}

/** The statements one file runs on a raw (kv_relay) receiver, in source order: [{ src, line }]. */
function statementsOf(rel) {
  const filename = path.join(REPO, rel);
  const code = fs.readFileSync(filename, 'utf8');
  const hits = [];
  const options = rel.startsWith('apps/worker/') ? { allow: [], contextTypes: WORKER_CONTEXT_TYPES } : { allow: [] };
  const capture = {
    meta: rule.meta,
    create(context) {
      const proxy = Object.create(context, {
        options: { value: [options] },
        report: { value: (d) => hits.push(d) },
      });
      return rule.create(proxy);
    },
  };
  const linter = new Linter({ configType: 'flat', cwd: REPO });
  const config = [{ files: ['**/*.ts'], languageOptions: { parser: tseslint.parser }, plugins: { k: { rules: { capture } } }, rules: { 'k/capture': 'error' } }];
  const fatal = linter.verify(code, config, { filename }).filter((m) => m.fatal);
  if (fatal.length) throw new Error(`${rel}: ${fatal[0].message}`);
  const source = code;
  const text = (n) => source.slice(n.range[0], n.range[1]);
  const consts = topLevelConsts(hits.length ? rootOf(hits[0].node) : null);
  return hits
    .sort((a, b) => a.node.range[0] - b.node.range[0])
    .map((d) => {
      const n = d.node;
      if (n.type === 'CallExpression') {
        const arg = n.arguments[0];
        const variants = arg ? resolve(arg, consts, new Set()) : null;
        return { src: arg ? norm(text(arg)) : '', line: n.loc.start.line, sqls: variants ? dedupe(variants) : null, adapter: isAdapterParam(arg) };
      }
      return { src: norm(text(n.parent && n.parent.type === 'MemberExpression' && n.parent.object === n ? n.parent.parent : n)), line: n.loc.start.line, sqls: null, adapter: false };
    });
}

/** Variants as written (an SQL `--` comment ends at a newline, so the text is never whitespace-collapsed), de-duplicated by shape. */
function dedupe(variants) {
  const seen = new Set(); const out = [];
  for (const v of variants) { const k = norm(v); if (!seen.has(k)) { seen.add(k); out.push(v.trim()); } }
  return out;
}

function rootOf(node) { let n = node; while (n.parent) n = n.parent; return n; }

/** `const NAME = <init>` at the top of the file (exported or not) → its init node. */
function topLevelConsts(program) {
  const m = new Map();
  if (!program) return m;
  for (const st of program.body) {
    const decl = st.type === 'ExportNamedDeclaration' ? st.declaration : st;
    if (decl && decl.type === 'VariableDeclaration' && decl.kind === 'const') {
      for (const d of decl.declarations) if (d.id.type === 'Identifier' && d.init) m.set(d.id.name, d.init);
    }
  }
  return m;
}

const MAX_VARIANTS = 16;
/** Every string the expression can be, built only from literals and same-file constants; null if anything else feeds it. */
function resolve(node, consts, seen) {
  if (!node) return null;
  switch (node.type) {
    case 'Literal': return typeof node.value === 'string' || typeof node.value === 'number' ? [String(node.value)] : null;
    case 'TemplateLiteral': {
      let acc = [''];
      for (let i = 0; i < node.quasis.length; i++) {
        acc = acc.map((a) => a + node.quasis[i].value.cooked);
        if (i < node.expressions.length) {
          const v = resolve(node.expressions[i], consts, seen);
          if (!v) return null;
          acc = acc.flatMap((a) => v.map((x) => a + x));
          if (acc.length > MAX_VARIANTS) return null;
        }
      }
      return acc;
    }
    case 'Identifier': {
      if (seen.has(node.name) || !consts.has(node.name)) return null;
      return resolve(consts.get(node.name), consts, new Set([...seen, node.name]));
    }
    case 'ConditionalExpression': {
      const a = resolve(node.consequent, consts, seen); const b = resolve(node.alternate, consts, seen);
      return a && b ? [...a, ...b] : null;
    }
    case 'BinaryExpression': {
      if (node.operator !== '+') return null;
      const a = resolve(node.left, consts, seen); const b = resolve(node.right, consts, seen);
      return a && b ? a.flatMap((x) => b.map((y) => x + y)) : null;
    }
    case 'TSAsExpression': case 'TSNonNullExpression': return resolve(node.expression, consts, seen);
    default: return null;
  }
}

/** `(sql, params) => client.query(sql, params)`: the call IS the body of an arrow function whose parameter it passes on — the kv_relay
 *  client wrapped as a `{ query }` executor and handed to a callee. (A method that takes `claimSql` and queries it is NOT an adapter:
 *  its statements are its callers', in the same file, and are written into the registry by hand.) */
function isAdapterParam(arg) {
  if (!arg || arg.type !== 'Identifier') return false;
  const call = arg.parent;
  let body = call;
  while (body.parent && (body.parent.type === 'TSAsExpression' || body.parent.type === 'TSNonNullExpression')) body = body.parent;
  const f = body.parent;
  return !!f && f.type === 'ArrowFunctionExpression' && f.body === body && f.params.some((p) => p.type === 'Identifier' && p.name === arg.name);
}

/** { '<file>': [{ src, line, sqls, adapter }, …] } for every kv_relay file. */
function extractAll() {
  const out = {};
  for (const f of kvRelayFiles()) out[f] = statementsOf(f);
  return out;
}

module.exports = { REPO, KV_RELAY_ENTRY, kvRelayFiles, statementsOf, extractAll, norm };
