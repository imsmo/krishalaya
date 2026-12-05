// src/__tests__/follow3-utc-project.spec.ts · PC-56 FOLLOW-3 G-4 (LINT-1 F6) — each unit run is in the zone its config promises.
// jest.config.js promises Asia/Kolkata and jest.utc.config.js promises UTC (each sets KV_EXPECT_TZ beside TZ). Before this, `TZ=UTC
// npx jest` ran in IST and nothing noticed. If a config change ever makes one run the other's zone, this spec goes red in that run.
describe('FOLLOW-3 G-4 · the unit run is in the zone its config promises', () => {
  const expected = process.env.KV_EXPECT_TZ;
  it('the config said which zone (KV_EXPECT_TZ is set)', () => {
    expect(['Asia/Kolkata', 'UTC']).toContain(expected);
  });
  it('and the process really is in it — by the offset of a fixed instant, not by the TZ string', () => {
    // (0 - x, not -x: a negated 0 is -0, which toBe tells apart from 0.) ICU may name IST "Asia/Calcutta", so the offset is the proof.
    for (const at of ['2026-01-15T12:00:00Z', '2026-07-15T12:00:00Z']) {
      expect([at, 0 - new Date(at).getTimezoneOffset()]).toEqual([at, expected === 'UTC' ? 0 : 330]);
    }
    expect(new Date('2026-02-09T00:00:00+05:30').getHours()).toBe(expected === 'UTC' ? 18 : 0);
  });
});
