// packages/config/eslint/rules/tenant-guard.js · Law 1 (TENANT CONTEXT ALWAYS) · PC-56 FOLLOW-3 G-1.
//
// WHAT IT FLAGS: a `.query(` call whose receiver is a RAW pg connection — one NOT obtained through the tenancy context.
// Tenant-scoped executors come from the tenancy context only: `uow.run(tenantId, async (tx) => tx.query(…))` (a TxContext,
// app.tenant_id set for RLS) and `replica.forTenant(tenantId).query(…)` (a SqlExecutor bound to the tenant). Both are typed by
// core/database/unit-of-work.ts, never by 'pg'. A receiver is RAW when, in the file being linted, it is:
//   • `new Pool(…)` / `new Client(…)` (pg), directly or through a binding initialised from one;
//   • a binding or class property / constructor parameter property TYPED as pg's `Pool`, `PoolClient` or `Client` (also
//     `pg.Pool`, a union with null/undefined, or a non-null assertion / `as` cast of one);
//   • `<PgPoolProvider>.writer(n)` / `.replica(n)` — the provider that hands out the shard pools the tenancy context wraps;
//   • `await <raw>.connect()`, directly or through a binding initialised from it.
// Bindings are resolved through ESLint's scope manager, so a `client` that is a TxContext in one function and a PoolClient in
// another is judged by its own declaration.
//
// PC-56 FOLLOW-6 R-1 (survey_follow6.md §2) — five narrow additions, each for a shape the type checker found raw and the rule did not:
//   • G1 an UNANNOTATED callback parameter is raw when the callback is argument i of `this.m(…)` / `m(…)`, `m` is declared IN THIS FILE,
//        and m's parameter i is a function type whose matching parameter is raw (`withAxis(s, id, async (c) => c.query(…))`);
//   • G2 the `contextTypes` option (`{ JobCtx: ['client'] }`): a binding typed by a context type makes those MEMBERS raw — the destructured
//        `run({ client }: JobCtx)`, `const { client } = ctx`, `ctx.client`, and the type `JobCtx['client']` (wired for apps/worker);
//   • G4 a conditional / logical expression is raw when either branch is (`c ? (this.pools.writer(0) as unknown as SqlExecutor) : …`);
//   • G5 a provider pool (`<PgPoolProvider>.writer/replica(n)`) or a `new Pool(…)` passed DIRECTLY as a call argument escapes (`rawEscape`);
//   • G6 a raw `.query` that is not called (`client.query.bind(client)`) is judged like a call.
//
// WHAT IT DOES NOT SEE (documented, not hidden): a raw pool passed into a parameter typed `SqlExecutor` / `TxContext` (the callee
// cannot tell — FOLLOW-6 G3 retyped the six kv_relay ones to `Pool` / `PoolClient` instead), a context type's member when the type is
// not named in `contextTypes`, and receivers typed by inference only (`const p = makePool()`). It is a syntactic net under the tenancy
// context, not a type checker; RLS (FORCE) is still the net under it (Law 1: "RLS is the net, not the plan").
//
// THE ALLOW-LIST is passed in the rule options (eslint.config.mjs → tenant-guard.allow.js), and EVERY entry must carry a non-empty
// `reason` — an entry without one is itself reported, on line 1 of each file it would have allowed.
// PC-56 FOLLOW-5 L-1: allowances are EXACT. Each allowed file carries `counts: { '<file>': n }`; the rule still detects on that file
// and, at `Program:exit`, reports every raw query past n (`overAllowance`) or a count that is now too high (`staleAllowance`).
// A glob exempts its files whole only when its entry says, in `uncounted`, why a count cannot be exact (./allowance.js).
'use strict';

const { globToRegExp, withAllowance, ALLOW_SCHEMA } = require('./allowance');

const PG_RAW_TYPES = new Set(['Pool', 'PoolClient', 'Client']);
const PROVIDER_TYPES = new Set(['PgPoolProvider']);

/** Strip `x!`, `x as T`, `<T>x`, `x satisfies T` and parentheses (the parser does not keep those). */
function unwrap(node) {
  let n = node;
  while (n && (n.type === 'TSNonNullExpression' || n.type === 'TSAsExpression' || n.type === 'TSTypeAssertion' || n.type === 'TSSatisfiesExpression')) n = n.expression;
  return n;
}

/** The names a type annotation refers to (Pool, pg.Pool → Pool, `Pool | null` → Pool). */
function typeNames(typeNode, out = []) {
  if (!typeNode) return out;
  switch (typeNode.type) {
    case 'TSTypeAnnotation': return typeNames(typeNode.typeAnnotation, out);
    case 'TSUnionType': case 'TSIntersectionType': for (const t of typeNode.types) typeNames(t, out); return out;
    case 'TSTypeReference': {
      const tn = typeNode.typeName;
      if (tn.type === 'Identifier') out.push(tn.name);
      else if (tn.type === 'TSQualifiedName') out.push(tn.right.name);
      return out;
    }
    default: return out;
  }
}

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'Law 1 — no raw pg query outside the tenancy context (uow.run / replica.forTenant), except the documented allow-list.' },
    schema: [{
      type: 'object',
      properties: {
        allow: ALLOW_SCHEMA,
        // FOLLOW-6 G2: `{ <TypeName>: ['<member>', …] }` — a binding typed <TypeName> makes those members raw pg clients.
        contextTypes: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' }, minItems: 1 } },
      },
      additionalProperties: false,
    }],
    messages: {
      raw: 'Law 1 (tenant-guard): `{{recv}}.query(…)` runs on a raw pg {{kind}}, not one obtained through the tenancy context. Use uow.run(tenantId, (tx) => tx.query(…)) or replica.forTenant(tenantId).query(…); a genuinely tenant-less caller belongs on the documented allow-list with a reason.',
      rawEscape: 'Law 1 (tenant-guard): `{{recv}}` hands a raw pg {{kind}} to `{{callee}}(…)`, so the callee queries outside the tenancy context where this rule cannot see it. Pass a tenancy-context executor, or put this file on the documented allow-list with a reason.',
      noReason: 'tenant-guard allow-list entry {{files}} has no reason. Every allow-list entry must say why its files may query without a tenant.',
      noCount: 'tenant-guard allow-list entry {{files}} has no exact count for {{file}}. Every allowed file carries `counts: { \'<file>\': n }` (n ≥ 1, measured with allowances off); a glob needs `uncounted` saying why a count cannot be exact.',
      overAllowance: 'tenant-guard: file allows {{n}}, found {{m}}; a new one needs review. {{what}}',
      staleAllowance: 'tenant-guard: file allows {{n}}, found {{m}}; lower the count in tenant-guard.allow.js (counts are exact, so the list cannot drift loose).',
    },
  },

  create(context) {
    return withAllowance(context, module.exports.meta.messages, (report) => detect(context, report));
  },
};

/** The rule's detection; every hit goes through `report` (straight to ESLint, or counted against the file's allowance). */
function detect(context, report) {
  const sourceCode = context.sourceCode ?? context.getSourceCode();
  // ---- what counts as raw, in this file ----------------------------------------------------------------------------------
  const pgLocal = new Map();        // local name → 'Pool' | 'PoolClient' | 'Client' (named imports from 'pg')
  const pgNamespaces = new Set();   // `import * as pg from 'pg'` / `import pg from 'pg'`
  const rawClassProps = new Set();  // `this.<name>` known raw (class property / constructor parameter property)
  const providerClassProps = new Set();
  // FOLLOW-6 G2: context types whose members are raw (rule option), e.g. { JobCtx: ['client'] }.
  const contextTypes = new Map(Object.entries((context.options[0] && context.options[0].contextTypes) || {}).map(([k, v]) => [k, new Set(v)]));
  // FOLLOW-6 G1: the functions and methods DECLARED IN THIS FILE, by name → their parameter lists (collected on Program).
  const declaredParams = new Map();

  /** FOLLOW-6 G2: the raw members of a context type named by `typeNode` (`JobCtx`), or null. */
  function contextMembersOf(typeNode) {
    for (const n of typeNames(typeNode)) if (contextTypes.has(n)) return contextTypes.get(n);
    return null;
  }

  /** FOLLOW-6 G2: `JobCtx['client']` (also inside a union) names a raw client. */
  function isContextMemberType(typeNode) {
    let t = typeNode && typeNode.type === 'TSTypeAnnotation' ? typeNode.typeAnnotation : typeNode;
    if (!t) return false;
    if (t.type === 'TSUnionType' || t.type === 'TSIntersectionType') return t.types.some(isContextMemberType);
    if (t.type !== 'TSIndexedAccessType') return false;
    const members = contextMembersOf(t.objectType);
    const idx = t.indexType;
    return !!members && idx.type === 'TSLiteralType' && idx.literal.type === 'Literal' && members.has(String(idx.literal.value));
  }

  function rawKindOfType(typeNode) {
    if (isContextMemberType(typeNode)) return 'PoolClient';
    for (const n of typeNames(typeNode)) {
      if (pgLocal.has(n)) return pgLocal.get(n);
      if (PG_RAW_TYPES.has(n) && (pgLocal.size > 0 || pgNamespaces.size > 0)) return n;
      if (PROVIDER_TYPES.has(n)) return 'provider';
    }
    return null;
  }

  function isNewPg(node) {
    const n = unwrap(node);
    if (!n || n.type !== 'NewExpression') return null;
    const c = n.callee;
    if (c.type === 'Identifier' && pgLocal.has(c.name) && pgLocal.get(c.name) !== 'PoolClient') return pgLocal.get(c.name);
    if (c.type === 'MemberExpression' && c.object.type === 'Identifier' && pgNamespaces.has(c.object.name)
      && c.property.type === 'Identifier' && (c.property.name === 'Pool' || c.property.name === 'Client')) return c.property.name;
    return null;
  }

  /** The kind of a binding (via the scope manager), or null when it is not raw. */
  function kindOfVariable(identifier, seen) {
    let scope = sourceCode.getScope ? sourceCode.getScope(identifier) : context.getScope();
    let variable = null;
    while (scope && !variable) {
      variable = scope.set.get(identifier.name) || null;
      scope = scope.upper;
    }
    if (!variable) return null;
    for (const def of variable.defs) {
      const id = def.name;
      if (def.type === 'Parameter') {
        const k = rawKindOfType(id.typeAnnotation);
        if (k) return k;
        // a parameter property (`constructor(private readonly pool: Pool)`) is a TSParameterProperty whose `parameter` is `id`
        const kd = kindOfDestructured(id, null);              // G2: `run({ client }: JobCtx)`
        if (kd) return kd;
        if (!id.typeAnnotation) { const kc = kindOfCallbackParam(def.node, id); if (kc) return kc; }   // G1
      } else if (def.type === 'Variable') {
        const k = rawKindOfType(id.typeAnnotation);
        if (k) return k;
        const init = def.node.init;
        const kd = kindOfDestructured(id, init);              // G2: `const { client } = ctx`
        if (kd) return kd;
        if (init) { const ki = kindOfExpression(init, new Set([...seen, identifier.name])); if (ki) return ki; }
      }
    }
    return null;
  }

  /** FOLLOW-6 G2: `id` is a property of an object pattern whose type (or, for `const { client } = ctx`, whose source's type) is a
   *  context type naming that member. */
  function kindOfDestructured(id, init) {
    const prop = id.parent && id.parent.type === 'AssignmentPattern' && id.parent.left === id ? id.parent.parent : id.parent;
    if (!prop || prop.type !== 'Property' || prop.computed || !prop.parent || prop.parent.type !== 'ObjectPattern') return null;
    const key = prop.key.type === 'Identifier' ? prop.key.name : prop.key.type === 'Literal' ? String(prop.key.value) : null;
    const pattern = prop.parent;
    let members = contextMembersOf(pattern.typeAnnotation);
    if (!members && init && pattern.parent && pattern.parent.type === 'VariableDeclarator' && pattern.parent.id === pattern) {
      members = contextMembersOfExpression(init);
    }
    return members && key !== null && members.has(key) ? 'PoolClient' : null;
  }

  /** FOLLOW-6 G2: the context members an expression carries (`ctx` where `ctx: JobCtx`), or null. */
  function contextMembersOfExpression(node) {
    const n = unwrap(node);
    if (!n || n.type !== 'Identifier') return null;
    let scope = sourceCode.getScope ? sourceCode.getScope(n) : context.getScope();
    let variable = null;
    while (scope && !variable) { variable = scope.set.get(n.name) || null; scope = scope.upper; }
    if (!variable) return null;
    for (const def of variable.defs) {
      if ((def.type === 'Parameter' || def.type === 'Variable') && def.name.typeAnnotation) {
        const m = contextMembersOf(def.name.typeAnnotation);
        if (m) return m;
      }
    }
    return null;
  }

  /** FOLLOW-6 G1: an unannotated parameter `id` of `fn`, where `fn` is argument i of `this.m(…)` / `m(…)` and `m` is declared in this
   *  file with a parameter i typed as a function whose matching parameter is raw. */
  function kindOfCallbackParam(fn, id) {
    if (!fn || (fn.type !== 'ArrowFunctionExpression' && fn.type !== 'FunctionExpression')) return null;
    const call = fn.parent;
    if (!call || call.type !== 'CallExpression') return null;
    const argIndex = call.arguments.indexOf(fn);
    const paramIndex = fn.params.indexOf(id);
    if (argIndex < 0 || paramIndex < 0) return null;
    const c = call.callee;
    let name = null;
    if (c.type === 'Identifier') name = c.name;
    else if (c.type === 'MemberExpression' && !c.computed && c.object.type === 'ThisExpression' && c.property.type === 'Identifier') name = c.property.name;
    if (!name || !declaredParams.has(name)) return null;
    for (const params of declaredParams.get(name)) {
      let p = params[argIndex];
      if (!p) continue;
      if (p.type === 'TSParameterProperty') p = p.parameter;
      if (p.type === 'AssignmentPattern') p = p.left;
      for (const fnType of functionTypes(p.typeAnnotation)) {
        const fp = (fnType.params || fnType.parameters || [])[paramIndex];
        const k = fp ? rawKindOfType(fp.typeAnnotation) : null;
        if (k && k !== 'provider') return k;
      }
    }
    return null;
  }

  /** The function types an annotation names: `(c: PoolClient) => …`, also inside a union (`… | undefined`). */
  function functionTypes(typeNode, out = []) {
    if (!typeNode) return out;
    if (typeNode.type === 'TSTypeAnnotation') return functionTypes(typeNode.typeAnnotation, out);
    if (typeNode.type === 'TSUnionType') { for (const t of typeNode.types) functionTypes(t, out); return out; }
    if (typeNode.type === 'TSFunctionType') out.push(typeNode);
    return out;
  }

  /** Collect the functions and methods declared in this file (G1), before any `.query(` is judged. */
  function collectDeclarations(root) {
    const keys = sourceCode.visitorKeys;
    const stack = [root];
    while (stack.length) {
      const n = stack.pop();
      if (!n || typeof n.type !== 'string') continue;
      let name = null; let params = null;
      if (n.type === 'FunctionDeclaration' && n.id) { name = n.id.name; params = n.params; }
      else if ((n.type === 'MethodDefinition' || n.type === 'TSAbstractMethodDefinition') && !n.computed && n.key.type === 'Identifier' && n.value) { name = n.key.name; params = n.value.params; }
      else if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init && (n.init.type === 'ArrowFunctionExpression' || n.init.type === 'FunctionExpression')) { name = n.id.name; params = n.init.params; }
      if (name) { if (!declaredParams.has(name)) declaredParams.set(name, []); declaredParams.get(name).push(params); }
      for (const k of keys[n.type] || []) {
        const v = n[k];
        if (Array.isArray(v)) for (const x of v) stack.push(x); else if (v) stack.push(v);
      }
    }
  }

  /** The kind of an expression used as a receiver: 'Pool' | 'PoolClient' | 'Client' | 'provider' | null. */
  function kindOfExpression(node, seen = new Set()) {
    const n = unwrap(node);
    if (!n) return null;
    const np = isNewPg(n);
    if (np) return np;
    if (n.type === 'AwaitExpression') return kindOfExpression(n.argument, seen);
    if (n.type === 'Identifier') {
      if (seen.has(n.name)) return null;   // `let a = b, b = a` — a cycle is not a pg connection
      return kindOfVariable(n, seen);
    }
    // FOLLOW-6 G4: either branch raw ⇒ raw (a provider pool behind a `? :` or `??` is still a raw pool).
    if (n.type === 'ConditionalExpression') return firstRaw(kindOfExpression(n.consequent, seen), kindOfExpression(n.alternate, seen));
    if (n.type === 'LogicalExpression') return firstRaw(kindOfExpression(n.left, seen), kindOfExpression(n.right, seen));
    if (n.type === 'MemberExpression' && n.object.type === 'ThisExpression' && n.property.type === 'Identifier' && !n.computed) {
      if (rawClassProps.has(n.property.name)) return 'Pool';
      if (providerClassProps.has(n.property.name)) return 'provider';
      return null;
    }
    // FOLLOW-6 G2: `ctx.client` where `ctx: JobCtx`.
    if (n.type === 'MemberExpression' && !n.computed && n.property.type === 'Identifier') {
      const members = contextMembersOfExpression(n.object);
      if (members && members.has(n.property.name)) return 'PoolClient';
    }
    if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && n.callee.property.type === 'Identifier') {
      const m = n.callee.property.name;
      const recv = kindOfExpression(n.callee.object, seen);
      if ((m === 'writer' || m === 'replica') && recv === 'provider') return 'Pool';
      if (m === 'connect' && recv && recv !== 'provider') return 'PoolClient';
    }
    return null;
  }

  /** The raw one of two kinds (a pg connection over the provider, the provider over nothing). */
  function firstRaw(a, b) {
    if (a && a !== 'provider') return a;
    if (b && b !== 'provider') return b;
    return a || b || null;
  }

  /** FOLLOW-6 G5: is `node` itself a provider pool (`<provider>.writer/replica(n)`) or a `new Pool(…)`? */
  function escapingPool(node) {
    const n = unwrap(node);
    if (!n) return null;
    const np = isNewPg(n);
    if (np) return np;
    if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && !n.callee.computed && n.callee.property.type === 'Identifier'
      && (n.callee.property.name === 'writer' || n.callee.property.name === 'replica') && kindOfExpression(n.callee.object) === 'provider') return 'Pool';
    return null;
  }

  const kindWord = (kind) => (kind === 'PoolClient' ? 'client' : kind.toLowerCase());

  function recordClassMember(nameNode, typeAnnotation, value) {
    if (!nameNode || nameNode.type !== 'Identifier') return;
    const k = rawKindOfType(typeAnnotation) || (value ? isNewPg(value) : null);
    if (k === 'provider') providerClassProps.add(nameNode.name);
    else if (k) rawClassProps.add(nameNode.name);
  }

  return {
    Program(node) { collectDeclarations(node); },
    ImportDeclaration(node) {
      if (node.source.value !== 'pg') return;
      for (const s of node.specifiers) {
        if (s.type === 'ImportSpecifier') {
          const imported = s.imported.type === 'Identifier' ? s.imported.name : String(s.imported.value);
          if (PG_RAW_TYPES.has(imported)) pgLocal.set(s.local.name, imported);
        } else {
          pgNamespaces.add(s.local.name);
        }
      }
    },
    // class members are collected before any method body is visited: a class body's members precede nothing they use, but a
    // method may read `this.pool` above the line the property is declared on, so collect on entering the class.
    ClassBody(node) {
      for (const m of node.body) {
        if (m.type === 'PropertyDefinition' || m.type === 'TSAbstractPropertyDefinition') recordClassMember(m.key, m.typeAnnotation, m.value);
        if (m.type === 'MethodDefinition' && m.kind === 'constructor') {
          for (const p of m.value.params) {
            if (p.type === 'TSParameterProperty') recordClassMember(p.parameter.type === 'AssignmentPattern' ? p.parameter.left : p.parameter, (p.parameter.type === 'AssignmentPattern' ? p.parameter.left : p.parameter).typeAnnotation, null);
          }
        }
      }
    },
    // `this.pool = new Pool(…)` inside a method also makes `this.pool` raw.
    AssignmentExpression(node) {
      const l = node.left;
      if (l.type === 'MemberExpression' && l.object.type === 'ThisExpression' && l.property.type === 'Identifier' && isNewPg(node.right)) {
        rawClassProps.add(l.property.name);
      }
    },
    'CallExpression:exit'(node) {
      // FOLLOW-6 G5: a provider pool or a new Pool handed straight to a callee.
      for (const arg of node.arguments) {
        const k = escapingPool(arg);
        if (k) {
          report({
            node: arg,
            messageId: 'rawEscape',
            data: { recv: sourceCode.getText(arg).replace(/\s+/g, ' ').slice(0, 60), kind: kindWord(k), callee: sourceCode.getText(node.callee).replace(/\s+/g, ' ').slice(0, 60) },
          });
        }
      }
      const callee = node.callee;
      if (callee.type !== 'MemberExpression' || callee.computed || callee.property.type !== 'Identifier' || callee.property.name !== 'query') return;
      const kind = kindOfExpression(callee.object);
      if (!kind || kind === 'provider') return;
      report({
        node,
        messageId: 'raw',
        data: { recv: sourceCode.getText(callee.object).replace(/\s+/g, ' ').slice(0, 60), kind: kindWord(kind) },
      });
    },
    // FOLLOW-6 G6: `<raw>.query` that is not itself called (`client.query.bind(client)`, `{ query: client.query }`).
    'MemberExpression:exit'(node) {
      if (node.computed || node.property.type !== 'Identifier' || node.property.name !== 'query') return;
      if (node.parent && node.parent.type === 'CallExpression' && node.parent.callee === node) return;
      const kind = kindOfExpression(node.object);
      if (!kind || kind === 'provider') return;
      report({
        node,
        messageId: 'raw',
        data: { recv: sourceCode.getText(node.object).replace(/\s+/g, ' ').slice(0, 60), kind: kindWord(kind) },
      });
    },
  };
}

module.exports.globToRegExp = globToRegExp;
