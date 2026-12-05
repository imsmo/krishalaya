// shared/utils/omit.ts · PC-56 LINT-1 — a copy of an object without some keys.
// The same result as the destructure-and-drop idiom (`const { k: _dropped, ...rest } = obj`): a shallow copy of the own enumerable
// properties, in the same order, minus `keys`. Named so the dropped key needs no unused binding (the lint config has no `_` exemption).
export function omit<T extends object, K extends keyof T>(obj: T, ...keys: K[]): Omit<T, K> {
  const out = { ...obj };
  for (const k of keys) delete out[k];
  return out;
}
