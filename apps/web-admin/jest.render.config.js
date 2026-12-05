// apps/web-admin/jest.render.config.js · PC-56 FOLLOW-2b — render-level tests for the god-mode console, a SEPARATE project from
// jest.config.js (which scopes to pure framework-free modules, per its header). Same zero-new-dependency convention as
// apps/web-tenant/jest.render.config.js: `testEnvironment: 'node'` + react-dom/server's renderToStaticMarkup (no jsdom installed).
// Presentational components only: anything importing lib/i18n or lib/admin-client ('server-only') stays out of these tests.
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: 'src',
  testMatch: ['<rootDir>/test-render/**/*.render.test.tsx'],
  transform: {
    '^.+\\.tsx?$': ['ts-jest', { isolatedModules: true, tsconfig: { module: 'commonjs', moduleResolution: 'node', esModuleInterop: true, skipLibCheck: true, strict: true, jsx: 'react-jsx' } }],
  },
};
