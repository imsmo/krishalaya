// shared/utils/__tests__/omit.spec.ts · PC-56 LINT-1 — `omit` gives exactly what the destructure-and-drop idiom it replaced gave.
import { omit } from '../omit';

describe('omit', () => {
  it('equals `const { k: _, ...rest } = obj` — same keys, same values, same order, and the input is untouched', () => {
    const row = { id: 'a', cursorTs: '2026-12-05T00:00:00.000000Z', name: 'x', n: 0n, nested: { k: 1 }, nil: null, und: undefined };
    const { cursorTs: dropped, ...rest } = row;
    const got = omit(row, 'cursorTs');
    expect(dropped).toBe(row.cursorTs);
    expect(got).toStrictEqual(rest);
    expect(Object.keys(got)).toEqual(Object.keys(rest));
    expect('cursorTs' in got).toBe(false);
    expect(got.nested).toBe(row.nested);             // shallow, like the rest spread
    expect(row.cursorTs).toBe('2026-12-05T00:00:00.000000Z');
  });

  it('drops several keys; a key the object does not own is a no-op', () => {
    const o: { a: number; b?: number; c: number } = { a: 1, c: 3 };
    expect(omit(o, 'a', 'b')).toStrictEqual({ c: 3 });
  });
});
