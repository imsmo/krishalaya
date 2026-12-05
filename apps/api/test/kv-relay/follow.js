// apps/api/test/kv-relay/follow.js · PC-56 FOLLOW-7 H-1 — WHAT DO THE 24 HAND-OFFS RUN ON THE kv_relay CLIENT?
//
// FOLLOW-6's registry (./statements.js) lists 24 TxContext hand-offs: a job wraps its kv_relay client as a `{ query }` executor and
// passes it to other code (a repository, a service, a callback). Those statements run as kv_relay too, but they are written in the
// callee, so the N-5 gate did not EXPLAIN them (build_follow6_notes.md, Found 3). This module follows each hand-off INTO its callee,
// statically, and returns a graph:
//
//   node  = one function that receives the executor, keyed '<file>#<Class.method>(<param>)' (the job's own function is the root);
//   statements = every `<executor>.query(…)` in it, in source order: { src, line, sqls } as ./extract.js gives them;
//   calls = every call that passes the executor on, in source order: the key of the node it reaches, or { call, line, why } when the
//           callee cannot be resolved from the source (dynamic dispatch, an object-wrapped executor, a package outside apps/api).
//
// How a call is resolved, without running anything: `this.m(tx)` → the method of the same class (or a superclass); `this.f.m(tx)` →
// the type of field `f` (constructor parameter property or class field) → its class, through the file's imports; an interface type →
// the one class in apps/api/src that `implements` it (an abstract class → its one concrete subclass); `fn(tx)` → a function of the same file or an imported one; `fn(tx)` where `fn`
// is a parameter of the method (`withTx(pool, fn)`) → every arrow the same class passes at that position (`this.withTx(pool, (tx) =>
// …)`). The executor is followed through aliases (`const exec = tx`) and type casts; an inner function that re-declares the name (a
// `uow.run(async (tx) => …)` callback, which runs on ANOTHER pool) is not followed.
//
// ./callees.js must carry exactly this graph (follow6-kv-relay-registry.spec.ts), and the N-5 gate EXPLAINs every callee statement
// as kv_relay. NOTHING here edits a callee: money callees (payouts, settlement, saas billing, renewal invoices) are only read.
'use strict';
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const API_SRC = path.join(REPO, 'apps/api/src');
const tseslint = require(require.resolve('typescript-eslint', { paths: [REPO] }));

const norm = (s) => s.replace(/\s+/g, ' ').trim();
const rel = (abs) => path.relative(REPO, abs).split(path.sep).join('/');

// ---------------------------------------------------------------------------------------------------------------- parsing
const PARSED = new Map();
/** { ast, code } with parent pointers, cached per file. */
function parse(relFile) {
  if (PARSED.has(relFile)) return PARSED.get(relFile);
  const code = fs.readFileSync(path.join(REPO, relFile), 'utf8');
  const { ast, visitorKeys } = tseslint.parser.parseForESLint(code, { range: true, loc: true, filePath: path.join(REPO, relFile) });
  (function link(n, parent) {
    n.parent = parent;
    for (const k of visitorKeys[n.type] || []) {
      const v = n[k];
      if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') link(c, n); }
      else if (v && typeof v.type === 'string') link(v, n);
    }
  })(ast, null);
  const out = { ast, code, visitorKeys, file: relFile };
  PARSED.set(relFile, out);
  return out;
}
const text = (P, n) => P.code.slice(n.range[0], n.range[1]);

function walk(P, n, visit) {
  if (visit(n) === false) return;
  for (const k of P.visitorKeys[n.type] || []) {
    const v = n[k];
    if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') walk(P, c, visit); }
    else if (v && typeof v.type === 'string') walk(P, v, visit);
  }
}

const isFn = (n) => n && (n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression' || n.type === 'FunctionDeclaration');
function unwrap(n) {
  while (n && (n.type === 'TSAsExpression' || n.type === 'TSNonNullExpression' || n.type === 'TSTypeAssertion' || n.type === 'TSSatisfiesExpression')) n = n.expression;
  return n;
}
function enclosingFn(n) { let p = n.parent; while (p && !isFn(p)) p = p.parent; return p; }
function enclosingClass(n) { let p = n.parent; while (p && p.type !== 'ClassDeclaration' && p.type !== 'ClassExpression') p = p.parent; return p; }
function paramName(p) {
  if (!p) return null;
  if (p.type === 'TSParameterProperty') p = p.parameter;
  if (p.type === 'AssignmentPattern') p = p.left;
  return p.type === 'Identifier' ? p.name : null;
}

/** 'Class.method' / 'function' for a function node; arrows passed to a method are named by the method that passes them. */
function fnName(fn) {
  const cls = enclosingClass(fn);
  const p = fn.parent;
  if (p && (p.type === 'MethodDefinition' || p.type === 'PropertyDefinition') && p.key) return `${cls && cls.id ? cls.id.name : '?'}.${p.key.name}`;
  if (fn.type === 'FunctionDeclaration' && fn.id) return fn.id.name;
  if (p && p.type === 'VariableDeclarator' && p.id.type === 'Identifier') return p.id.name;
  return null;
}

// ---------------------------------------------------------------------------------------------------------------- modules
function resolveModule(fromRel, spec) {
  if (!spec.startsWith('.')) return null;   // a package (@krishalaya/…, pg, …): outside apps/api, not followed
  const base = path.resolve(path.dirname(path.join(REPO, fromRel)), spec);
  for (const c of [`${base}.ts`, path.join(base, 'index.ts')]) if (fs.existsSync(c)) return rel(c);
  return null;
}

/** The declaration exported (or declared) as `name` in `relFile`, following re-exports: { P, node } or null. */
function findDecl(relFile, name, seen = new Set()) {
  if (!relFile || seen.has(`${relFile}:${name}`)) return null;
  seen.add(`${relFile}:${name}`);
  const P = parse(relFile);
  for (const st of P.ast.body) {
    const d = st.type === 'ExportNamedDeclaration' || st.type === 'ExportDefaultDeclaration' ? st.declaration : st;
    if (d && /^(ClassDeclaration|TSInterfaceDeclaration|FunctionDeclaration|TSTypeAliasDeclaration)$/.test(d.type) && d.id && d.id.name === name) return { P, node: d };
    if (d && d.type === 'VariableDeclaration') for (const v of d.declarations) if (v.id.type === 'Identifier' && v.id.name === name) return { P, node: v };
  }
  // imported into this file under that local name
  const imp = importOf(P, name);
  if (imp) return findDecl(resolveModule(relFile, imp.source), imp.imported, seen);
  // re-exported
  for (const st of P.ast.body) {
    if (st.type === 'ExportNamedDeclaration' && st.source) {
      for (const s of st.specifiers) if (s.exported.name === name) return findDecl(resolveModule(relFile, st.source.value), s.local.name, seen);
    }
    if (st.type === 'ExportAllDeclaration' && st.source) {
      const r = findDecl(resolveModule(relFile, st.source.value), name, seen);
      if (r) return r;
    }
  }
  return null;
}
function importOf(P, local) {
  for (const st of P.ast.body) {
    if (st.type !== 'ImportDeclaration') continue;
    for (const s of st.specifiers) if (s.local.name === local) return { source: st.source.value, imported: s.type === 'ImportSpecifier' ? s.imported.name : 'default' };
  }
  return null;
}

// classes in apps/api/src that `implements` an interface or `extends` a class, by its name (scanned once)
let IMPLEMENTERS = null;
function implementersOf(iface) {
  if (!IMPLEMENTERS) {
    IMPLEMENTERS = new Map();
    const files = [];
    (function w(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== '__tests__') w(p); } else if (p.endsWith('.ts') && !/\.(spec|d)\.ts$/.test(p)) files.push(p); } })(API_SRC);
    for (const f of files) {
      const code = fs.readFileSync(f, 'utf8');
      for (const m of code.matchAll(/\bclass\s+(\w+)(?:<[^>{]*>)?(?:\s+extends\s+([\w.]+)(?:<[^>{]*>)?)?(?:\s+implements\s+([^{]+))?\s*\{/g)) {
        for (const i of [m[2], ...(m[3] || '').split(',')].filter(Boolean).map((s) => s.replace(/<.*$/, '').trim())) {
          if (!IMPLEMENTERS.has(i)) IMPLEMENTERS.set(i, []);
          IMPLEMENTERS.get(i).push({ file: rel(f), cls: m[1] });
        }
      }
    }
  }
  return IMPLEMENTERS.get(iface) || [];
}

/** A type name as seen from file P → the class declaration that implements it: { P, node } | { why }. */
function classOfType(P, typeName) {
  const local = findDecl(P.file, typeName);
  if (!local) return { why: `type ${typeName} is not declared in apps/api/src (a package or an ambient type)` };
  if (local.node.type === 'ClassDeclaration' && !local.node.abstract) return local;
  if (local.node.type === 'ClassDeclaration') {
    // an abstract class bound to its one concrete subclass (`{ provide: OUTBOX_WRITER, useClass: PgOutboxWriter }`)
    const sub = implementersOf(typeName);
    if (sub.length !== 1) return { why: `${typeName} is an abstract class with ${sub.length} concrete subclasses in apps/api/src (${sub.map((i) => i.cls).join(', ') || 'none'})` };
    const d = findDecl(sub[0].file, sub[0].cls);
    return d ? d : { why: `subclass ${sub[0].cls} not found` };
  }
  if (local.node.type === 'TSInterfaceDeclaration' || local.node.type === 'TSTypeAliasDeclaration') {
    const impl = implementersOf(typeName);
    if (impl.length !== 1) return { why: `${typeName} is an interface with ${impl.length} implementing classes in apps/api/src (${impl.map((i) => i.cls).join(', ') || 'none'})` };
    const d = findDecl(impl[0].file, impl[0].cls);
    return d ? d : { why: `implementation ${impl[0].cls} not found` };
  }
  return { why: `${typeName} is a ${local.node.type}, not a class` };
}

function typeNameOf(ann) {
  let t = ann && ann.type === 'TSTypeAnnotation' ? ann.typeAnnotation : ann;
  if (t && t.type === 'TSUnionType') t = t.types.find((x) => x.type === 'TSTypeReference') || null;
  if (t && t.type === 'TSTypeReference' && t.typeName.type === 'Identifier') return t.typeName.name;
  return null;
}

function fieldType(P, cls, field) {
  for (const m of cls.body.body) {
    if (m.type === 'MethodDefinition' && m.kind === 'constructor') {
      for (const p of m.value.params) {
        if (p.type === 'TSParameterProperty' && paramName(p) === field) return typeNameOf((p.parameter.type === 'AssignmentPattern' ? p.parameter.left : p.parameter).typeAnnotation);
      }
    }
    if (m.type === 'PropertyDefinition' && m.key && m.key.name === field) {
      if (m.typeAnnotation) return typeNameOf(m.typeAnnotation);
      if (m.value && m.value.type === 'NewExpression' && m.value.callee.type === 'Identifier') return m.value.callee.name;
    }
  }
  if (cls.superClass && cls.superClass.type === 'Identifier') {
    const sup = classOfType(P, cls.superClass.name);
    if (sup.node) return fieldType(sup.P, sup.node, field);
  }
  return null;
}

/** The method `name` of a class (or its superclasses): { P, fn, cls } or null. */
function methodOf(P, cls, name) {
  for (const m of cls.body.body) {
    if (m.type === 'MethodDefinition' && m.key && m.key.name === name && m.value.body) return { P, fn: m.value, cls };
    if (m.type === 'PropertyDefinition' && m.key && m.key.name === name && isFn(m.value)) return { P, fn: m.value, cls };
  }
  if (cls.superClass && cls.superClass.type === 'Identifier') {
    const sup = classOfType(P, cls.superClass.name);
    if (sup.node) return methodOf(sup.P, sup.node, name);
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------- SQL text
const MAX_VARIANTS = 16;
/** Every string the expression can be, from literals and constants (local, same file, or imported); null if anything else feeds it. */
function resolveSql(P, node, seen = new Set()) {
  if (!node) return null;
  switch (node.type) {
    case 'Literal': return typeof node.value === 'string' || typeof node.value === 'number' ? [String(node.value)] : null;
    case 'TemplateLiteral': {
      let acc = [''];
      for (let i = 0; i < node.quasis.length; i++) {
        acc = acc.map((a) => a + node.quasis[i].value.cooked);
        if (i < node.expressions.length) {
          const v = resolveSql(P, node.expressions[i], seen);
          if (!v) return null;
          acc = acc.flatMap((a) => v.map((x) => a + x));
          if (acc.length > MAX_VARIANTS) return null;
        }
      }
      return acc;
    }
    case 'Identifier': {
      if (seen.has(node.name)) return null;
      const init = constInit(P, node);
      if (!init) return null;
      return resolveSql(init.P, init.node, new Set([...seen, node.name]));
    }
    case 'ConditionalExpression': {
      const a = resolveSql(P, node.consequent, seen); const b = resolveSql(P, node.alternate, seen);
      return a && b ? [...a, ...b] : null;
    }
    case 'BinaryExpression': {
      if (node.operator !== '+') return null;
      const a = resolveSql(P, node.left, seen); const b = resolveSql(P, node.right, seen);
      return a && b ? a.flatMap((x) => b.map((y) => x + y)) : null;
    }
    case 'TSAsExpression': case 'TSNonNullExpression': case 'TSSatisfiesExpression': return resolveSql(P, node.expression, seen);
    default: return null;
  }
}
/** The initialiser of the `const` an identifier names: in an enclosing block, at the top of its file, or imported. */
function constInit(P, id) {
  for (let p = id.parent; p; p = p.parent) {
    const body = p.type === 'BlockStatement' || p.type === 'Program' ? p.body : null;
    if (!body) continue;
    for (const st of body) {
      const d = st.type === 'ExportNamedDeclaration' ? st.declaration : st;
      if (d && d.type === 'VariableDeclaration' && d.kind === 'const') {
        for (const v of d.declarations) if (v.id.type === 'Identifier' && v.id.name === id.name && v.init) return { P, node: v.init };
      }
    }
  }
  const imp = importOf(P, id.name);
  if (imp) {
    const d = findDecl(resolveModule(P.file, imp.source), imp.imported);
    if (d && d.node.type === 'VariableDeclarator' && d.node.init && d.node.parent.kind === 'const') return { P: d.P, node: d.node.init };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------- the follower
/**
 * Follow the executor into function `fn` (of file P) where it is bound to `names`. Returns the node key; fills `graph`.
 */
function follow(graph, P, fn, names, key) {
  if (graph[key]) return key;
  const node = { file: P.file, statements: [], calls: [] };
  graph[key] = node;
  const items = [];
  const tracked = new Set(names);

  (function scan(root) {
    walk(P, root, (n) => {
      // an inner function that re-declares a tracked name receives ANOTHER executor (e.g. uow.run's tx, on another pool)
      if (n !== root && isFn(n) && n.params.some((p) => tracked.has(paramName(p)))) {
        const shadow = n.params.map(paramName).filter((x) => tracked.has(x));
        if (shadow.length === tracked.size) return false;
        const saved = new Set(tracked); shadow.forEach((x) => tracked.delete(x));
        scan(n.body);
        tracked.clear(); saved.forEach((x) => tracked.add(x));
        return false;
      }
      return visit(n);
    });
  })(fn.body);

  /** Is this expression the executor? A tracked name; `x ?? other` / `c ? x : other` with the executor on a branch; `await` of one;
   *  or a pass-through call that hands its executor argument straight back (`private x(t, tx) { return tx ?? this.replica… }`). */
  function isTracked(e) {
    const u = unwrap(e);
    if (!u) return false;
    if (u.type === 'Identifier') return tracked.has(u.name);
    if (u.type === 'LogicalExpression') return isTracked(u.left) || isTracked(u.right);
    if (u.type === 'ConditionalExpression') return isTracked(u.consequent) || isTracked(u.alternate);
    if (u.type === 'AwaitExpression') return isTracked(u.argument);
    if (u.type === 'CallExpression') { const i = u.arguments.findIndex(isTracked); return i >= 0 && passThrough(P, fn, u, i); }
    return false;
  }
  function visit(n) {
    if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init && isTracked(n.init)) tracked.add(n.id.name);
    if (n.type === 'CallExpression') {
      const callee = unwrap(n.callee);
      if (callee.type === 'MemberExpression' && !callee.computed && callee.property.name === 'query' && isTracked(callee.object)) {
        const arg = n.arguments[0];
        const sqls = arg ? resolveSql(P, arg) : null;
        items.push({ at: n.range[0], st: { src: arg ? norm(text(P, arg)) : '', line: n.loc.start.line, sqls: sqls ? dedupe(sqls) : null } });
        return;
      }
      const i = n.arguments.findIndex(isTracked);
      if (i >= 0 && passThrough(P, fn, n, i)) return undefined;   // not a hand-off: the executor comes straight back (isTracked)
      if (i >= 0) { items.push({ at: n.range[0], call: resolveCall(graph, P, fn, n, i) }); return; }
      const wrapped = n.arguments.find((a) => a.type === 'ObjectExpression' && a.properties.some((p) => p.type === 'Property' && isTracked(p.value)));
      if (wrapped) items.push({ at: n.range[0], call: { call: norm(text(P, n.callee)), line: n.loc.start.line, why: 'the executor is passed inside an object literal' } });
    }
    if (n.type === 'NewExpression' && n.arguments.some(isTracked)) items.push({ at: n.range[0], call: { call: `new ${norm(text(P, n.callee))}`, line: n.loc.start.line, why: 'the executor is passed to a constructor' } });
    return undefined;
  }

  items.sort((a, b) => a.at - b.at);
  for (const it of items) (it.st ? node.statements : node.calls).push(it.st || it.call);
  return key;
}

function dedupe(variants) {
  const seen = new Set(); const out = [];
  for (const v of variants) { const k = norm(v); if (!seen.has(k)) { seen.add(k); out.push(v.trim()); } }
  return out;
}

/** The node a call passing the executor at argument `i` reaches: its key, or { call, line, why }. */
function resolveCall(graph, P, fn, call, i) {
  const t = targetOf(graph, P, fn, call, i);
  if (!t.target) return t.result;
  const pn = paramName(t.target.fn.params[i]);
  if (!pn) return { call: norm(text(P, unwrap(call.callee))), line: call.loc.start.line, why: `parameter ${i + 1} of the callee is not a plain name` };
  return follow(graph, t.target.P, t.target.fn, [pn], `${t.target.P.file}#${fnName(t.target.fn) || '?'}(${pn})`);
}

/** A call whose callee only returns the executor it is given (`return tx ?? other`): the result IS the executor. */
function passThrough(P, fn, call, i) {
  const t = targetOf(null, P, fn, call, i);
  if (!t.target) return false;
  const pn = paramName(t.target.fn.params[i]);
  if (!pn) return false;
  const f = t.target.fn;
  const rets = [];
  if (f.body.type !== 'BlockStatement') rets.push(f.body);
  else for (const st of f.body.body) if (st.type === 'ReturnStatement') rets.push(st.argument);
  if (f.body.type === 'BlockStatement' && f.body.body.length !== rets.length) return false;   // a body that does more than return
  const carries = (e) => { const u = unwrap(e); return !!u && ((u.type === 'Identifier' && u.name === pn) || (u.type === 'LogicalExpression' && (carries(u.left) || carries(u.right))) || (u.type === 'ConditionalExpression' && (carries(u.consequent) || carries(u.alternate)))); };
  return rets.length > 0 && rets.every(carries);
}

/** What a call passing the executor at `i` calls: { target: { P, fn } } or { result } (a callback fan-out or an unresolved call).
 *  `graph` null: resolve only (callbacks are not followed). */
function targetOf(graph, P, fn, call, i) {
  const callee = unwrap(call.callee);
  const line = call.loc.start.line;
  const label = norm(text(P, callee));
  const unresolved = (why) => ({ result: { call: label, line, why } });
  let target = null;   // { P, fn, cls? }
  const cls = enclosingClass(call);

  if (callee.type === 'MemberExpression' && !callee.computed) {
    const obj = unwrap(callee.object);
    if (obj.type === 'ThisExpression') {
      if (!cls) return unresolved('`this` outside a class');
      target = methodOf(P, cls, callee.property.name);
      if (!target) return unresolved(`no method ${callee.property.name} on ${cls.id ? cls.id.name : 'the class'}`);
    } else if (obj.type === 'MemberExpression' && unwrap(obj.object).type === 'ThisExpression' && !obj.computed) {
      if (!cls) return unresolved('`this` outside a class');
      const t = fieldType(P, cls, obj.property.name);
      if (!t) return unresolved(`the type of field ${obj.property.name} is not declared`);
      const c = classOfType(P, t);
      if (!c.node) return unresolved(c.why);
      target = methodOf(c.P, c.node, callee.property.name);
      if (!target) return unresolved(`no method ${callee.property.name} on ${t}`);
    } else if (obj.type === 'Identifier') {
      const d = findDecl(P.file, obj.name);
      if (d && d.node.type === 'ClassDeclaration') target = methodOf(d.P, d.node, callee.property.name);   // a static method
      if (!target) return unresolved(`${obj.name} is a value, not a class: the callee is chosen at run time`);
    } else return unresolved('the receiver is computed at run time');
  } else if (callee.type === 'Identifier') {
    // a parameter of the enclosing method: a callback (`withTx(pool, fn)` → the arrows the class passes there)
    const k = fn.params.findIndex((p) => paramName(p) === callee.name);
    if (k >= 0) return graph ? { result: followCallbacks(graph, P, fn, k, i, (why) => unresolved(why).result) } : {};
    const local = localFn(call, callee.name);
    if (local) target = { P, fn: local };
    else {
      const d = findDecl(P.file, callee.name);
      if (d && d.node.type === 'FunctionDeclaration') target = { P: d.P, fn: d.node };
      else if (d && d.node.type === 'VariableDeclarator' && isFn(d.node.init)) target = { P: d.P, fn: d.node.init };
      else return unresolved(`${callee.name} is not a function declared in apps/api/src`);
    }
  } else return unresolved('the callee is computed at run time');
  return { target };
}

function localFn(from, name) {
  for (let p = from.parent; p; p = p.parent) {
    if (p.type !== 'BlockStatement') continue;
    for (const st of p.body) {
      if (st.type === 'FunctionDeclaration' && st.id && st.id.name === name) return st;
      if (st.type === 'VariableDeclaration') for (const v of st.declarations) if (v.id.type === 'Identifier' && v.id.name === name && isFn(v.init)) return v.init;
    }
  }
  return null;
}

/** `fn(tx)` where fn is parameter k of method M: follow each function the class passes to M at position k, with the executor at i. */
function followCallbacks(graph, P, fn, k, i, unresolved) {
  const m = fn.parent;
  const cls = enclosingClass(fn);
  if (!m || m.type !== 'MethodDefinition' || !cls) return unresolved('a callback parameter of a function that is not a class method');
  const name = m.key.name;
  const keys = [];
  const count = new Map();
  walk(P, cls, (n) => {
    if (n.type !== 'CallExpression') return undefined;
    const c = unwrap(n.callee);
    if (!(c.type === 'MemberExpression' && unwrap(c.object).type === 'ThisExpression' && !c.computed && c.property.name === name)) return undefined;
    const cb = n.arguments[k];
    const caller = enclosingFn(n);
    const callerName = (caller && fnName(caller)) || '?';
    const nth = (count.get(callerName) || 0) + 1; count.set(callerName, nth);
    if (!isFn(cb)) { keys.push({ call: `this.${name} from ${callerName}`, line: n.loc.start.line, why: 'the callback is not a function literal' }); return undefined; }
    const pn = paramName(cb.params[i]);
    if (!pn) { keys.push({ call: `this.${name} from ${callerName}`, line: n.loc.start.line, why: 'the callback does not name the executor parameter' }); return undefined; }
    keys.push(follow(graph, P, cb, [pn], `${P.file}#${callerName}→${name}#${nth}(${pn})`));
    return undefined;
  });
  if (keys.length === 0) return unresolved(`no caller in the class passes a callback to ${name}`);
  return keys.length === 1 ? keys[0] : { fanout: keys };
}

// ---------------------------------------------------------------------------------------------------------------- entry
/** The adapter `(sql, params) => client.query(sql, params)` calls in a file, in source order: [{ line, object, fn, binding }]. */
function adaptersIn(relFile) {
  const P = parse(relFile);
  const out = [];
  walk(P, P.ast, (n) => {
    if (n.type !== 'ArrowFunctionExpression' || n.body.type === 'BlockStatement') return undefined;
    const body = unwrap(n.body);
    if (body.type !== 'CallExpression') return undefined;
    const c = unwrap(body.callee);
    if (!(c.type === 'MemberExpression' && !c.computed && c.property.name === 'query')) return undefined;
    const a0 = body.arguments[0];
    if (!a0 || a0.type !== 'Identifier' || !n.params.some((p) => paramName(p) === a0.name)) return undefined;
    const prop = n.parent;
    if (!prop || prop.type !== 'Property' || prop.key.name !== 'query') return undefined;
    let obj = prop.parent; while (obj.parent && /^TS(As|NonNull|Satisfies)Expression$|^TSTypeAssertion$/.test(obj.parent.type)) obj = obj.parent;
    const decl = obj.parent;
    out.push({ line: body.loc.start.line, P, decl: decl && decl.type === 'VariableDeclarator' && decl.id.type === 'Identifier' ? decl.id.name : null, fn: enclosingFn(obj) });
    return undefined;
  });
  return out;
}

/**
 * Follow every hand-off of the given files. `handoffs` = [{ file, line }] (the adapter lines ./extract.js reports).
 * Returns { roots: { '<file>:<line>': key | { why } }, graph: { key: node } }.
 */
function followAll(handoffs) {
  const graph = {};
  const roots = {};
  for (const h of handoffs) {
    const a = adaptersIn(h.file).find((x) => x.line === h.line);
    if (!a) { roots[`${h.file}:${h.line}`] = { why: 'no adapter found at that line' }; continue; }
    if (!a.decl) { roots[`${h.file}:${h.line}`] = { why: 'the executor is not bound to a name' }; continue; }
    roots[`${h.file}:${h.line}`] = follow(graph, a.P, a.fn, [a.decl], `${h.file}#${fnName(a.fn) || '?'}(${a.decl})`);
  }
  return { roots, graph };
}

/** Every node reachable from a root key, in depth-first order (each once). */
function reachable(graph, root) {
  const out = []; const seen = new Set();
  (function go(k) {
    if (typeof k !== 'string' || seen.has(k) || !graph[k]) return;
    seen.add(k); out.push(k);
    for (const c of graph[k].calls) { if (typeof c === 'string') go(c); else if (c.fanout) c.fanout.forEach(go); }
  })(root);
  return out;
}

/** A node's calls as the registry lists them: callback fan-outs flattened, each reached node once, in first-call order. */
function edgesOf(node) {
  const out = []; const seen = new Set();
  for (const c of node.calls) {
    for (const e of c && c.fanout ? c.fanout : [c]) {
      if (typeof e === 'string') { if (!seen.has(e)) { seen.add(e); out.push(e); } } else out.push(e);
    }
  }
  return out;
}

/** Follow every hand-off ./extract.js reports (`found` = extractAll()): { roots: { '<file>:<line>': key }, graph }. */
function followHandoffs(found) {
  const hs = [];
  for (const [file, stmts] of Object.entries(found)) for (const s of stmts) if (s.adapter) hs.push({ file, line: s.line });
  return followAll(hs);
}

module.exports = { followAll, followHandoffs, reachable, edgesOf, adaptersIn };
