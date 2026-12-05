// packages/config/eslint/rules/no-float-money.js · Law 2 (amounts are BIGINT minor units + currency, NEVER float) · PC-56 FOLLOW-3 G-1.
//
// A MONEY NAME is an identifier or property name ending `_minor` or `Minor` (amount_minor, priceMinor, net_minor …) — the
// naming convention the whole schema uses for BIGINT minor units. The rule flags, on a money name:
//   1. `parseFloat(m)` / `Number.parseFloat(m)` / `Number(m)` — a money value turned into a JS double;
//   2. `m * 0.x` (or `0.x * m`) — multiplying money by a fractional literal (a rate as a float);
//   3. `m / 100` (any numeric, non-bigint literal divisor of 100) — rupees-as-a-float from paise;
//   4. a FLOAT LITERAL assigned to a money name: `const m = 1.5`, `m = 2.25`, `{ priceMinor: 9.99 }`, `amountMinor = 0.5` default,
//      or a class property initialised with one.
// `m` may be wrapped in `!`, `as T`, or parentheses. BigInt arithmetic (`m * 18n / 100n`, `BigInt(m)`) is not flagged: it is the
// intended form. `String(m)` is not flagged.
//
// THE ALLOW-LIST (rule options ← no-float-money.allow.js) names files where a conversion is a provider's contract, each with a reason.
//
// WHAT IT DOES NOT SEE: money that has lost its name (`const v = row.amount_minor; Number(v)`), or a rate that is a variable.
// It is a net under review, not a type system.
'use strict';

const { globToRegExp } = require('./tenant-guard');
const MONEY = /(_minor|Minor)$/;

function unwrap(node) {
  let n = node;
  while (n && (n.type === 'TSNonNullExpression' || n.type === 'TSAsExpression' || n.type === 'TSTypeAssertion' || n.type === 'TSSatisfiesExpression')) n = n.expression;
  return n;
}

/** The money name an expression carries, or null: `x_minor`, `a.b.priceMinor`, `a['amount_minor']`, `a?.amountMinor`. */
function moneyName(node) {
  const n = unwrap(node);
  if (!n) return null;
  if (n.type === 'Identifier') return MONEY.test(n.name) ? n.name : null;
  if (n.type === 'ChainExpression') return moneyName(n.expression);
  if (n.type === 'MemberExpression') {
    if (!n.computed && n.property.type === 'Identifier') return MONEY.test(n.property.name) ? n.property.name : null;
    if (n.computed && n.property.type === 'Literal' && typeof n.property.value === 'string') return MONEY.test(n.property.value) ? n.property.value : null;
  }
  return null;
}

function isNumberLiteral(node) {
  const n = unwrap(node);
  return !!n && n.type === 'Literal' && typeof n.value === 'number' && n.bigint === undefined;
}
function isFloatLiteral(node) {
  const n = unwrap(node);
  if (n && n.type === 'UnaryExpression' && (n.operator === '-' || n.operator === '+')) return isFloatLiteral(n.argument);
  return isNumberLiteral(n) && !Number.isInteger(n.value);
}
function isHundred(node) { const n = unwrap(node); return isNumberLiteral(n) && n.value === 100; }

function keyName(key, computed) {
  if (!key) return null;
  if (!computed && key.type === 'Identifier') return key.name;
  if (key.type === 'Literal' && typeof key.value === 'string') return key.value;
  return null;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'Law 2 — money is BIGINT minor units: no parseFloat / Number() / fractional multiply / divide-by-100 / float literal on a *_minor / *Minor name.' },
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
      noReason: 'no-float-money allow-list entry {{files}} has no reason. Every allow-list entry must say why its files may convert money to a number.',
      toFloat: 'Law 2 (no-float-money): {{fn}}({{name}}) turns a minor-unit amount into a JS double. Keep it a bigint (BigInt(…)) or a string; format at the edge with the money formatter.',
      fractional: 'Law 2 (no-float-money): `{{name}} * {{lit}}` multiplies money by a float. Use basis points as a bigint (amount * bp / 10000n) with explicit rounding.',
      perHundred: 'Law 2 (no-float-money): `{{name}} / 100` makes rupees as a float. Keep minor units; format at the edge with the money formatter.',
      floatLiteral: 'Law 2 (no-float-money): {{name}} is a minor-unit amount and cannot hold the float {{lit}}.',
    },
  },

  create(context) {
    const filename = String(context.filename ?? context.getFilename()).replace(/\\/g, '/');
    for (const entry of ((context.options[0] && context.options[0].allow) || [])) {
      if (!entry.files.some((g) => globToRegExp(g).test(filename))) continue;
      if (!entry.reason || !String(entry.reason).trim()) {
        return { Program(node) { context.report({ node, loc: { line: 1, column: 0 }, messageId: 'noReason', data: { files: entry.files.join(', ') } }); } };
      }
      return {};
    }
    const src = context.sourceCode ?? context.getSourceCode();
    const lit = (n) => src.getText(n);

    function checkAssign(nameNode, value, node) {
      const name = typeof nameNode === 'string' ? nameNode : null;
      if (name && MONEY.test(name) && value && isFloatLiteral(value)) {
        context.report({ node, messageId: 'floatLiteral', data: { name, lit: lit(value) } });
      }
    }

    return {
      CallExpression(node) {
        const c = node.callee;
        let fn = null;
        if (c.type === 'Identifier' && (c.name === 'parseFloat' || c.name === 'Number')) fn = c.name;
        else if (c.type === 'MemberExpression' && !c.computed && c.object.type === 'Identifier' && c.object.name === 'Number'
          && c.property.type === 'Identifier' && c.property.name === 'parseFloat') fn = 'Number.parseFloat';
        if (!fn || node.arguments.length === 0) return;
        const name = moneyName(node.arguments[0]);
        if (name) context.report({ node, messageId: 'toFloat', data: { fn, name } });
      },
      BinaryExpression(node) {
        if (node.operator === '*') {
          const ln = moneyName(node.left); const rn = moneyName(node.right);
          if (ln && isFloatLiteral(node.right)) context.report({ node, messageId: 'fractional', data: { name: ln, lit: lit(node.right) } });
          else if (rn && isFloatLiteral(node.left)) context.report({ node, messageId: 'fractional', data: { name: rn, lit: lit(node.left) } });
        } else if (node.operator === '/') {
          const ln = moneyName(node.left);
          if (ln && isHundred(node.right)) context.report({ node, messageId: 'perHundred', data: { name: ln } });
        }
      },
      VariableDeclarator(node) {
        if (node.id.type === 'Identifier') checkAssign(node.id.name, node.init, node);
      },
      AssignmentExpression(node) {
        if (node.operator !== '=' && node.operator !== '+=' && node.operator !== '-=' && node.operator !== '*=') return;
        const name = moneyName(node.left);
        if (name && isFloatLiteral(node.right)) {
          context.report({ node, messageId: node.operator === '*=' ? 'fractional' : 'floatLiteral', data: { name, lit: lit(node.right) } });
        }
      },
      AssignmentPattern(node) {
        if (node.left.type === 'Identifier') checkAssign(node.left.name, node.right, node);
      },
      Property(node) {
        if (node.value && node.value.type !== 'AssignmentPattern') checkAssign(keyName(node.key, node.computed), node.value, node);
      },
      PropertyDefinition(node) {
        checkAssign(keyName(node.key, node.computed), node.value, node);
      },
    };
  },
};
