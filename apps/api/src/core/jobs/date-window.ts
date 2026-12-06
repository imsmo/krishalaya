// core/jobs/date-window.ts · pure helper (clock injected → unit-testable): the [from, to) UTC calendar-day
// window a nightly cadence job should process. Used by the settlement-statements cadence job to generate
// "yesterday's" statements regardless of what time the tick actually fires.
//
// PC-56 FOLLOW-14 F13-1 · THE SETTLEMENT DAY IS THE INDIA CALENDAR DAY. Indian sellers, invoices and GST periods count the IST day,
// so the nightly settlement clock now asks for yesterday's IST day (`previousIstDayWindow`). The strings it returns are CALENDAR DAYS;
// the SQL that reads them turns each into an instant with `($n::date::timestamp AT TIME ZONE 'Asia/Kolkata')` — never through the
// session TimeZone (SettlementLineRepository). `istCalendarDay` is the same day for any clock job that counts in whole Indian days.
// Neither depends on the Node process's TZ: both go through Intl with an explicit zone (specs run under TZ=UTC and TZ=Asia/Kolkata).

/** The zone every settlement day (and every batch-expiry day) is counted in. India has no daylight saving. */
export const SETTLEMENT_TIME_ZONE = 'Asia/Kolkata';

/** Yesterday's UTC calendar day as a `[from, to)` pair of `YYYY-MM-DD` strings, e.g. run at
 *  2026-07-10T02:00Z → { from: '2026-07-09', to: '2026-07-10' }. */
export function previousUtcDayWindow(now: Date): { from: string; to: string } {
  const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const from = new Date(to.getTime() - 24 * 60 * 60 * 1000);
  return { from: toIsoDate(from), to: toIsoDate(to) };
}

/** The India (Asia/Kolkata) calendar day `now` falls on, as `YYYY-MM-DD`: 2026-07-10T18:29Z → '2026-07-10', 18:30Z → '2026-07-11'. */
export function istCalendarDay(now: Date): string {
  // en-CA formats as YYYY-MM-DD; the zone is explicit, so the process TZ never enters.
  return new Intl.DateTimeFormat('en-CA', { timeZone: SETTLEMENT_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** Yesterday's IST calendar day as `[from, to)` calendar days: run at 2026-07-10T02:00Z (07:30 IST) → { from: '2026-07-09', to: '2026-07-10' };
 *  run at 2026-07-10T19:00Z (00:30 IST on the 11th) → { from: '2026-07-10', to: '2026-07-11' }. */
export function previousIstDayWindow(now: Date): { from: string; to: string } {
  const to = istCalendarDay(now);
  return { from: addDays(to, -1), to };
}

/** `YYYY-MM-DD` plus `n` whole days (calendar arithmetic, no zone). */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return toIsoDate(new Date(Date.UTC(y, m - 1, d + n)));
}

function toIsoDate(d: Date): string { return d.toISOString().slice(0, 10); }
