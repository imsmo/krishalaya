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
// WHAT IT DOES NOT SEE (documented, not hidden): a raw pool passed into a parameter typed `SqlExecutor` / `TxContext` (the callee
// cannot tell), and receivers typed by inference only (`const p = makePool()`). It is a syntactic net under the tenancy context, not
// a type checker; RLS (FORCE) is still the net under it (Law 1: "RLS is the net, not the plan").
//
// THE ALLOW-LIST is passed in the rule options (eslint.config.mjs → tenant-guard.allow.js), one entry per narrow glob, and EVERY
// entry must carry a non-empty `reason` — an entry without one is itself reported, on line 1 of each file it would have allowed.
'use strict';

const PG_RAW_TYPES = new Set(['Pool', 'PoolClient', 'Client']);
const PROVIDER_TYPES = new Set(['PgPoolProvider']);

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

function normalise(filename) { return String(filename || '').replace(/\\/g, '/'); }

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
        allow: {
          type: 'array',
          items: {
            type: 'object',
            properties: { files: { type: 'array', items: { type: 'string' }, minItems: 1 }, reason: { type: 'string' }, follow: { type: 'string' } },
            required: ['files'],
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    }],
    messages: {
      raw: 'Law 1 (tenant-guard): `{{recv}}.query(…)` runs on a raw pg {{kind}}, not one obtained through the tenancy context. Use uow.run(tenantId, (tx) => tx.query(…)) or replica.forTenant(tenantId).query(…); a genuinely tenant-less caller belongs on the documented allow-list with a reason.',
      noReason: 'tenant-guard allow-list entry {{files}} has no reason. Every allow-list entry must say why its files may query without a tenant.',
    },
  },

  create(context) {
    const filename = normalise(context.filename ?? context.getFilename());
    const allow = ((context.options[0] && context.options[0].allow) || []);
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    for (const entry of allow) {
      const hit = entry.files.some((g) => globToRegExp(g).test(filename));
      if (!hit) continue;
      if (!entry.reason || !String(entry.reason).trim()) {
        return {
          Program(node) {
            context.report({ node, loc: { line: 1, column: 0 }, messageId: 'noReason', data: { files: entry.files.join(', ') } });
          },
        };
      }
      return {};   // allowed, with a reason
    }

    // ---- what counts as raw, in this file ----------------------------------------------------------------------------------
    const pgLocal = new Map();        // local name → 'Pool' | 'PoolClient' | 'Client' (named imports from 'pg')
    const pgNamespaces = new Set();   // `import * as pg from 'pg'` / `import pg from 'pg'`
    const rawClassProps = new Set();  // `this.<name>` known raw (class property / constructor parameter property)
    const providerClassProps = new Set();

    function rawKindOfType(typeNode) {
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
        } else if (def.type === 'Variable') {
          const k = rawKindOfType(id.typeAnnotation);
          if (k) return k;
          const init = def.node.init;
          if (init) { const ki = kindOfExpression(init, new Set([...seen, identifier.name])); if (ki) return ki; }
        }
      }
      return null;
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
      if (n.type === 'MemberExpression' && n.object.type === 'ThisExpression' && n.property.type === 'Identifier' && !n.computed) {
        if (rawClassProps.has(n.property.name)) return 'Pool';
        if (providerClassProps.has(n.property.name)) return 'provider';
        return null;
      }
      if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && n.callee.property.type === 'Identifier') {
        const m = n.callee.property.name;
        const recv = kindOfExpression(n.callee.object, seen);
        if ((m === 'writer' || m === 'replica') && recv === 'provider') return 'Pool';
        if (m === 'connect' && recv && recv !== 'provider') return 'PoolClient';
      }
      return null;
    }

    function recordClassMember(nameNode, typeAnnotation, value) {
      if (!nameNode || nameNode.type !== 'Identifier') return;
      const k = rawKindOfType(typeAnnotation) || (value ? isNewPg(value) : null);
      if (k === 'provider') providerClassProps.add(nameNode.name);
      else if (k) rawClassProps.add(nameNode.name);
    }

    return {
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
        const callee = node.callee;
        if (callee.type !== 'MemberExpression' || callee.computed || callee.property.type !== 'Identifier' || callee.property.name !== 'query') return;
        const kind = kindOfExpression(callee.object);
        if (!kind || kind === 'provider') return;
        context.report({
          node,
          messageId: 'raw',
          data: { recv: sourceCode.getText(callee.object).replace(/\s+/g, ' ').slice(0, 60), kind: kind === 'PoolClient' ? 'client' : kind.toLowerCase() },
        });
      },
    };
  },
};

module.exports.globToRegExp = globToRegExp;
