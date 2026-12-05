// eslint.config.mjs · root flat config (ESLint 9). Workspaces inherit and may extend.
// Enforces the tenant-safety + import hygiene that the CLAUDE.md laws require.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import tseslint from 'typescript-eslint';
import krishalaya from './packages/config/eslint/index.js';

// PC-56 LINT-3 L-1: the plugins the web apps' existing disable comments name (`react-hooks/…`, `import/…`, `@next/next/…`). They are
// NOT root dependencies: each web app's `eslint-config-next` (already in the lockfile) depends on them, and pnpm does not hoist them, so
// they are resolved through it — no new package. Resolved lazily and only for the web block: if no web app is installed (a filtered
// install), the server and mobile lints are untouched and only a web lint fails, loudly ("Could not find plugin").
const webPlugins = (() => {
  const fromRoot = createRequire(import.meta.url);
  for (const app of ['web-tenant', 'web-storefront', 'web-admin', 'web-gov', 'web-ops', 'web-partner']) {
    try {
      const nextConfig = fromRoot.resolve('eslint-config-next/package.json', { paths: [fileURLToPath(new URL(`./apps/${app}/`, import.meta.url))] });
      const fromNext = createRequire(nextConfig);
      return {
        '@next/next': fromNext('@next/eslint-plugin-next'),
        'react-hooks': fromNext('eslint-plugin-react-hooks'),
        import: fromNext('eslint-plugin-import'),
      };
    } catch { /* this app is not installed — try the next one */ }
  }
  return {};
})();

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
  // PC-56 LINT-3 L-1: the web block. Each web app's `lint` runs `eslint src` with THIS config (`next lint` throws under Next 15.5 +
  // ESLint 8.57 flat config; `next build` still calls it, logs "ESLint: Invalid Options" and carries on — unchanged).
  //   • plugins loaded so the disable comments that name their rules resolve; of their rules ONLY rules-of-hooks is on, everything else off;
  //   • `_`-prefixed parameters are sanctioned here (the brief's L-2 convention for a parameter kept for its signature) and a binding dropped
  //     from an object by rest-destructuring (`const { token: _t, ...rest } = data`) is not "unused" — it is how the value is removed.
  //     Server apps keep the stricter default (LINT-1).
  {
    files: ['apps/web-*/src/**/*.{ts,tsx}'],
    plugins: webPlugins,
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', ignoreRestSiblings: true }],
    },
  },
  // PC-56 LINT-3 L-2: `var` ON PURPOSE. These functions are embedded into the page / the service worker BY THEIR TEXT (`String(fn)`):
  // CachedBand.tsx's inline script, stale-tiers.ts's `tierOf` / `bandState`, sw-rules.ts's worker rules ("ES2017, `var` and plain loops: the
  // text is the worker's text"). Rewriting them to let/const would change the shipped script; a comment inside a body would too. So the
  // rule is off for these three files here, not in them.
  {
    files: [
      'apps/web-storefront/src/components/offline/CachedBand.tsx',
      'apps/web-storefront/src/features/store6/stale-tiers.ts',
      'apps/web-storefront/src/features/store6/sw-rules.ts',
    ],
    rules: { 'no-var': 'off' },
  },
);
