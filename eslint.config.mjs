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
);
