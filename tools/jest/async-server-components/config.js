// tools/jest/async-server-components/config.js · PC-56 ASYNC-1 — render ASYNC server components in the web apps' render tests.
//
// WHY. ASYNC-1 made the request helpers async (`await cookies()` / `await headers()`), so every server component that reads the language,
// the session or a preference cookie is now an `async function`. Next renders those natively; react-dom 18.3.1's `renderToStaticMarkup`
// (what every `*.render.test.tsx` uses) cannot — it meets a Promise as a child and throws. React is NOT upgraded (SEC-2's decision).
//
// WHAT. Spread into an app's `jest.render.config.js` (render tests only; product code and the unit config are untouched):
//   • `react/jsx-runtime` (+ `jsx-dev-runtime`) → ./jsx-runtime.js — WHILE the harness renders, an element whose type is an `async function`
//     is created as a `Bridge` element. Outside a render nothing changes: a test that inspects an element tree sees the real types.
//   • `react-dom/server` → ./server.js — the real module except `renderToStaticMarkup`, which first turns every async-typed element already
//     in the tree into a `Bridge`, then renders with the REAL react-dom 18 renderer. A `Bridge` calls its component ONCE and renders nothing
//     while the promise is pending; once it settles the whole tree is rendered again with the settled value in place (keyed by its position
//     in the tree), repeated until nothing is pending. The final pass's markup is react-dom 18's own — a Bridge and the context provider it
//     keys its children with emit no markup. A rejected component (`notFound()`, `redirect()`) re-throws its own error from the render.
//   • A render that meets NO async component returns the same string, synchronously, exactly as before. One that does returns a
//     `Promise<string>`, which the test awaits (`await renderToStaticMarkup(…)`) — the only change ASYNC-1 made to those tests.
// The real modules are resolved from the APP (react 18 lives in each app's node_modules; the repo root carries a different react) and
// handed to the harness as jest globals, by absolute path, so the harness and the components share one React instance.
'use strict';
const path = require('node:path');

module.exports = function asyncServerComponents(appDir) {
  const r = (id) => require.resolve(id, { paths: [appDir] });
  const here = (f) => path.join(__dirname, f);
  return {
    moduleNameMapper: {
      '^react-dom/server$': here('server.js'),
      '^react/jsx-runtime$': here('jsx-runtime.js'),
      '^react/jsx-dev-runtime$': here('jsx-dev-runtime.js'),
    },
    globals: {
      __ASYNC_SC_ACTUAL__: { react: r('react'), server: r('react-dom/server'), jsx: r('react/jsx-runtime'), jsxDev: r('react/jsx-dev-runtime') },
    },
  };
};
