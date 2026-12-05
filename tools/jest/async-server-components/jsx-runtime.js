// tools/jest/async-server-components/jsx-runtime.js · PC-56 ASYNC-1 — `react/jsx-runtime` for the render tests (see ./config.js).
'use strict';
const { ACTUAL, state, isAsyncFn, bridge } = require('./core');
const real = require(ACTUAL.jsx);

const wrap = (fn) => function jsxMaybeBridged(type, props, key) {
  if (state.pass && isAsyncFn(type)) return bridge(type, props, key);
  return fn.apply(this, arguments);
};
module.exports = { ...real, jsx: wrap(real.jsx), jsxs: wrap(real.jsxs) };
