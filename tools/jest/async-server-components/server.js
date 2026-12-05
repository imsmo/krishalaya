// tools/jest/async-server-components/server.js · PC-56 ASYNC-1 — `react-dom/server` for the render tests (see ./config.js).
'use strict';
const { ACTUAL, state, prewalk } = require('./core');
const real = require(ACTUAL.server);

function renderToStaticMarkup(node, options) {
  const root = prewalk(node);
  const pass = { cache: new Map(), pending: [], counters: new Map(), bridged: 0 };
  const run = () => {
    const prev = state.pass;
    state.pass = pass; pass.counters = new Map(); pass.bridged = 0;
    try { return real.renderToStaticMarkup(root, options); } finally { state.pass = prev; }
  };
  const first = run();
  if (pass.pending.length === 0 && pass.bridged === 0) return first;   // no async component: exactly the old, synchronous result
  return (async () => {
    let html = first;
    while (pass.pending.length) {
      const waiting = pass.pending; pass.pending = [];
      await Promise.all(waiting);
      html = run();
    }
    return html;
  })();
}

module.exports = { ...real, renderToStaticMarkup };
