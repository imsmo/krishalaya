// apps/web-gov/jest.render.config.js · PC-56 GOV-1a (survey_gov1.md E13) — the web-gov RENDER harness, copied from web-ops' `jest.render.config.js`
// (itself web-partner's and web-tenant's precedent). A SEPARATE jest project from `jest.config.js` (which scopes to pure, framework-free specs
// under `src/test/**/*.spec.ts` and `src/features/**/*.test.ts`): this one renders the presentational components under `src/components/**` to
// static markup and asserts what a person would see.
//
// DISCLOSED SUBSTITUTION (the same one web-ops, web-partner and web-tenant disclose): a real jsdom test would need `jest-environment-jsdom`,
// which is not installed anywhere in this repo (and no new dependency is added by this wave). This uses `testEnvironment: 'node'` +
// `react-dom/server`'s `renderToStaticMarkup` — zero new dependencies.
// PC-56 ASYNC-1: server components that read the request are async now; react-dom 18 cannot render them, so the render tests use the
// harness in tools/jest/async-server-components (header of its config.js says exactly what it does).
const asyncServerComponents = require('../../tools/jest/async-server-components/config')(__dirname);
module.exports = {
  ...asyncServerComponents,
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: 'src',
  testMatch: ['<rootDir>/test-render/**/*.render.test.tsx'],
  transform: {
    '^.+\\.tsx?$': ['ts-jest', { isolatedModules: true, tsconfig: { module: 'commonjs', moduleResolution: 'node', esModuleInterop: true, skipLibCheck: true, strict: true, jsx: 'react-jsx' } }],
  },
};
