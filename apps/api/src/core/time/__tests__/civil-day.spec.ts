// core/time/__tests__/civil-day.spec.ts · PC-56 FOLLOW-1d (D-2, F-8, F-18) — the Indian calendar day, independent of the process TZ.
import { civilDay, civilDaySql, INDIA_ZONE } from '../civil-day';
import { istToday as insightsIstToday } from '../../../modules/insights/domain/civil-days';
import { istToday as commissionIstToday } from '../../../modules/payments/domain/commission-proposal';

/** The +05:30 arithmetic the two replaced helpers used, kept here only as the reference they are compared with. */
const legacyIst = (now: Date) => new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);

describe('civilDay', () => {
  it('2026-12-05T20:00Z is 01:30 IST on 12-06 → 2026-12-06 (the UTC day is still 12-05)', () => {
    const at = new Date('2026-12-05T20:00:00Z');
    expect(civilDay(INDIA_ZONE, at)).toBe('2026-12-06');
    expect(civilDay(undefined, at)).toBe('2026-12-06');           // the default zone is India's
    expect(at.toISOString().slice(0, 10)).toBe('2026-12-05');      // what the old code read
  });
  it('the IST midnight edges: 18:29:59Z is still the same IST day, 18:30:00Z is the next', () => {
    expect(civilDay(INDIA_ZONE, new Date('2026-12-05T18:29:59.999Z'))).toBe('2026-12-05');
    expect(civilDay(INDIA_ZONE, new Date('2026-12-05T18:30:00.000Z'))).toBe('2026-12-06');
  });
  it('other zones are their own day (a year boundary in Los Angeles and UTC)', () => {
    const at = new Date('2027-01-01T03:00:00Z');
    expect(civilDay('UTC', at)).toBe('2027-01-01');
    expect(civilDay('America/Los_Angeles', at)).toBe('2026-12-31');
    expect(civilDay(INDIA_ZONE, at)).toBe('2027-01-01');
  });
  it('refuses an invalid instant and an unknown zone (never a silent UTC fallback)', () => {
    expect(() => civilDay(INDIA_ZONE, new Date('nope'))).toThrow(RangeError);
    expect(() => civilDay('Mars/Olympus_Mons', new Date())).toThrow(RangeError);
  });
  it('the SQL twin reads the database clock in the zone', () => {
    expect(civilDaySql()).toBe(`(now() AT TIME ZONE 'Asia/Kolkata')::date`);
  });
  it('F-18: the two delegating istToday helpers return exactly what their +05:30 arithmetic returned (a sweep, 1970–2100, both edges)', () => {
    const instants: Date[] = [];
    for (let t = Date.UTC(1970, 0, 1); t < Date.UTC(2100, 0, 1); t += 7_919 * 60_000 * 3) instants.push(new Date(t));
    for (const d of ['2026-12-05T18:29:59.999Z', '2026-12-05T18:30:00.000Z', '2028-02-28T18:30:00Z', '2026-12-31T18:30:00Z']) instants.push(new Date(d));
    for (const at of instants) {
      expect(insightsIstToday(at)).toBe(legacyIst(at));
      expect(commissionIstToday(at)).toBe(legacyIst(at));
    }
    expect(instants.length).toBeGreaterThan(1000);
  });
});
