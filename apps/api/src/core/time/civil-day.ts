// core/time/civil-day.ts · PC-56 FOLLOW-1d (D-2) · THE calendar day somebody is living in, as `YYYY-MM-DD`.
//
// `new Date().toISOString().slice(0, 10)` is the day in GREENWICH. Between 00:00 and 05:30 IST it is still yesterday there, so a
// rule "effective today" in India was not enforced for five and a half hours a day, and a rule that ended yesterday kept applying
// until 05:30 (survey FOLLOW-1 §1-6, F-8). A civil day is always the day of a PLACE: this function takes the zone, and the
// default is the platform's operating zone, Asia/Kolkata (no daylight saving: UTC+05:30 all year since 1945).
//
// The SQL twin is `(now() AT TIME ZONE 'Asia/Kolkata')::date` — the database clock read in the same zone. Neither depends on the
// process TZ nor on the session's `timezone` setting.
//
// Five modules carried their own copy of the IST half of this (F-18). Two returned exactly this value and now delegate here
// (insights/domain/civil-days.ts `istToday`, payments/domain/commission-proposal.ts `istToday`); the other three compute a
// different thing (an instant, or a day plus a wall-clock time) and are left as they are — see build_follow1d_notes.md.

/** The platform's operating zone: the default jurisdiction of a calendar day on this platform. */
export const INDIA_ZONE = 'Asia/Kolkata';

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    // Throws RangeError for an unknown zone — a misspelt zone is a defect to surface, never a silent fall back to UTC.
    f = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
    formatters.set(zone, f);
  }
  return f;
}

/** The civil day (`YYYY-MM-DD`) in `zone` at the instant `at` (default: now). */
export function civilDay(zone: string = INDIA_ZONE, at: Date = new Date()): string {
  if (Number.isNaN(at.getTime())) throw new RangeError('civilDay: invalid instant');
  let y = ''; let m = ''; let d = '';
  for (const p of formatterFor(zone).formatToParts(at)) {
    if (p.type === 'year') y = p.value; else if (p.type === 'month') m = p.value; else if (p.type === 'day') d = p.value;
  }
  return `${y.padStart(4, '0')}-${m}-${d}`;
}

/** The SQL expression of the same day, on the DATABASE clock: `(now() AT TIME ZONE '<zone>')::date`. The zone is a code constant,
 *  never caller input, so it is inlined (quotes doubled defensively). */
export function civilDaySql(zone: string = INDIA_ZONE): string {
  return `(now() AT TIME ZONE '${zone.replace(/'/g, "''")}')::date`;
}

/** PC-56 FOLLOW-2b · the civil day in `zone` of a GIVEN instant (a bound `timestamptz` parameter or column), in SQL:
 *  `((<instant>)::timestamptz AT TIME ZONE '<zone>')::date`. `<instant>::timestamptz::date` reads the SESSION's zone instead (UTC on a
 *  default server), which is the defect this replaces. `instantSql` is a code-owned expression (`$1`, a column) — never caller text. */
export function civilDayOfSql(instantSql: string, zone: string = INDIA_ZONE): string {
  return `((${instantSql})::timestamptz AT TIME ZONE '${zone.replace(/'/g, "''")}')::date`;
}
