// eslint.money.config.mjs · PC-56 LINT-2 — Law 2 (no-float-money) ALONE, for the clients CI cannot lint whole: the six web apps
// (`next lint` is broken under Next 15.5 + ESLint 8, and the root config shows 174 unrelated pre-existing errors there) and sdk-js.
// Run with --no-inline-config: no `eslint-disable` comment can switch Law 2 off here (and comments naming other plugins' rules,
// which this config does not load, are not errors). Same rule, same exact allow-list (packages/config/eslint/rules/no-float-money.allow.js) as the root config. Run:
//   pnpm guard:no-float-money-clients
import tseslint from 'typescript-eslint';
import krishalaya from './packages/config/eslint/index.js';

export default [
  { ignores: ['**/dist/**', '**/.next/**', '**/build/**', '**/node_modules/**', '**/coverage/**'] },
  {
    files: ['apps/web-*/src/**/*.{ts,tsx}', 'apps/mobile/src/**/*.{ts,tsx}', 'packages/sdk-js/src/**/*.ts'],
    languageOptions: { parser: tseslint.parser },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    plugins: { krishalaya: { meta: krishalaya.meta, rules: krishalaya.rules } },
    rules: {
      'krishalaya/no-float-money': ['error', { allow: krishalaya.allow['no-float-money'] }],
    },
  },
];
