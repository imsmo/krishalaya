// tools/jest/async-server-components/core.js · PC-56 ASYNC-1 — the shared state, the Bridge and the tree walk (see ./config.js).
'use strict';
/* global __ASYNC_SC_ACTUAL__ */
const ACTUAL = __ASYNC_SC_ACTUAL__;
const React = require(ACTUAL.react);
const realJsx = require(ACTUAL.jsx);

const isAsyncFn = (t) => typeof t === 'function' && Object.prototype.toString.call(t) === '[object AsyncFunction]';
// state.pass is set only while the harness renders
const state = { pass: null };
const KeyCtx = React.createContext('root');

/** A copy of an element with other props, built field by field (no cloneElement: it would re-validate children keys and warn). */
function withProps(el, props) {
  const copy = { $$typeof: el.$$typeof, type: el.type, key: el.key, ref: el.ref, props, _owner: el._owner };
  if (el._store) {
    copy._store = {};
    Object.defineProperty(copy._store, 'validated', { configurable: false, enumerable: false, writable: true, value: el._store.validated });
  }
  return copy;
}

function bridge(type, props, key) {
  return realJsx.jsx(Bridge, { __type: type, __props: props }, key === null || key === undefined ? undefined : key);
}

/** Every async-typed element reachable through element props (children and any element-valued prop) becomes a Bridge. */
function prewalk(node) {
  if (Array.isArray(node)) { let changed = false; const out = node.map((n) => { const m = prewalk(n); if (m !== n) changed = true; return m; }); return changed ? out : node; }
  if (!React.isValidElement(node)) return node;
  let props = node.props; let changed = false;
  if (props && typeof props === 'object') {
    for (const k of Object.keys(props)) {
      const v = props[k];
      if (Array.isArray(v) || React.isValidElement(v)) {
        const w = prewalk(v);
        if (w !== v) { if (!changed) { props = { ...props }; changed = true; } props[k] = w; }
      }
    }
  }
  if (isAsyncFn(node.type)) return bridge(node.type, props, node.key);
  return changed ? withProps(node, props) : node;
}

function Bridge({ __type, __props }) {
  const pass = state.pass;
  if (!pass) throw new Error('async-server-components: an async component was rendered outside the harness');
  const parent = React.useContext(KeyCtx);
  const n = pass.counters.get(parent) || 0;
  pass.counters.set(parent, n + 1);
  const id = `${parent}/${n}:${__type.name || 'anonymous'}`;
  pass.bridged++;
  let entry = pass.cache.get(id);
  if (!entry) {
    entry = { status: 'pending' };
    pass.cache.set(id, entry);
    let p;
    try { p = __type(__props); } catch (e) { p = Promise.reject(e); }
    pass.pending.push(Promise.resolve(p).then(
      (v) => { entry.status = 'done'; entry.value = prewalk(v); },
      (e) => { entry.status = 'error'; entry.error = e; },
    ));
    return null;
  }
  if (entry.status === 'error') throw entry.error;
  if (entry.status === 'pending') return null;
  return React.createElement(KeyCtx.Provider, { value: id }, entry.value);
}

module.exports = { ACTUAL, React, state, isAsyncFn, bridge, prewalk };
