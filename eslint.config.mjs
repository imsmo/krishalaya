// eslint.config.mjs · root flat config (ESLint 9). Workspaces inherit and may extend.
// Enforces the tenant-safety + import hygiene that the CLAUDE.md laws require.
import tseslint from 'typescript-eslint';
import krishalaya from './packages/config/eslint/index.js';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/.next/**', '**/build/**', '**/node_modules/**', '**/coverage/**'] },
  ...tseslint.configs.recommended,
  {
    rules: {
      // Law guardrails (kept as warnings to start; promote to error before launch):
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-var-requires': 'error',   // no inline require() in app code
      'no-restricted-syntax': ['warn', {
        selector: "CallExpression[callee.name='require']",
        message: 'Use ES imports, not require() (CLAUDE.md hygiene).',
      }],
    },
  },
  // PC-56 FOLLOW-3 G-1: the two law rules, as ERRORS, on the three server apps. Their allow-lists are narrow, per file, and every
  // entry carries its reason (packages/config/eslint/rules/*.allow.js); the rules themselves refuse an entry without one.
  {
    files: ['apps/api/**/*.ts', 'apps/worker/**/*.ts', 'apps/admin-api/**/*.ts'],
    plugins: { krishalaya: { meta: krishalaya.meta, rules: krishalaya.rules } },
    rules: {
      'krishalaya/tenant-guard': ['error', { allow: krishalaya.allow['tenant-guard'] }],
      'krishalaya/no-float-money': ['error', { allow: krishalaya.allow['no-float-money'] }],
    },
  },
  // PC-56 FOLLOW-6 R-1 (G2): every worker job queries `JobCtx['client']`, a PoolClient declared in apps/worker/src/jobs/index.ts — a
  // member of a context type in another file, which a syntactic rule cannot resolve. Naming it here makes the destructured
  // `run({ client }: JobCtx)`, `ctx.client` and the type `JobCtx['client']` raw, so each worker job is counted on the allow-list.
  {
    files: ['apps/worker/**/*.ts'],
    rules: {
      'krishalaya/tenant-guard': ['error', { allow: krishalaya.allow['tenant-guard'], contextTypes: { JobCtx: ['client'] } }],
    },
  },
  // PC-56 LINT-2: Law 2 on the clients — the six web apps, mobile and sdk-js (.ts AND .tsx). no-float-money only: tenant-guard has
  // no meaning where there is no pg (survey_lint2.md: 0 hits, no pg dependency). The web apps have no working `next lint`, so CI
  // gates them with eslint.money.config.mjs (this rule alone); mobile's own Lint step already runs this root config.
  {
    files: ['apps/web-*/src/**/*.{ts,tsx}', 'apps/mobile/src/**/*.{ts,tsx}', 'packages/sdk-js/src/**/*.ts'],
    plugins: { krishalaya: { meta: krishalaya.meta, rules: krishalaya.rules } },
    rules: {
      'krishalaya/no-float-money': ['error', { allow: krishalaya.allow['no-float-money'] }],
    },
  },
);
