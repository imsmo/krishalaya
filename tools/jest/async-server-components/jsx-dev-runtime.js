// tools/jest/async-server-components/jsx-dev-runtime.js · PC-56 ASYNC-1 — `react/jsx-dev-runtime` for the render tests (see ./config.js).
'use strict';
const { ACTUAL, state, isAsyncFn, bridge } = require('./core');
const real = require(ACTUAL.jsxDev);

module.exports = {
  ...real,
  jsxDEV(type, props, key) {
    if (state.pass && isAsyncFn(type)) return bridge(type, props, key);
    return real.jsxDEV.apply(this, arguments);
  },
};
