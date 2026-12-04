// PC-56 NOTIFY-1b · the daily SMS budget (founder D-7 · D-8) — the pure rules.
import { BudgetSettings, budgetDayOf, billableSegments, crossings, decide, derivedRef, isExempt, asBudgetClass } from '../sms-budget';

const S: BudgetSettings = { capPaise: 100_000, thresholdPct: 80, pricePaisePerSegment: 25, timezone: 'Asia/Kolkata' };

describe('NOTIFY-1b · SMS budget (D-7 / D-8)', () => {
  it('the budget day is the IST day — 18:29Z is still "yesterday", 18:30Z is "today"', () => {
    expect(budgetDayOf(new Date('2026-12-04T18:29:59Z'), 'Asia/Kolkata')).toBe('2026-12-04');
    expect(budgetDayOf(new Date('2026-12-04T18:30:00Z'), 'Asia/Kolkata')).toBe('2026-12-05');
    expect(budgetDayOf(new Date('2026-12-04T18:30:00Z'), 'UTC')).toBe('2026-12-04');
  });

  it('codes and security notices are exempt; notices are not; an unknown class is a notice', () => {
    expect(isExempt('code')).toBe(true);
    expect(isExempt('security')).toBe(true);
    expect(isExempt('notice')).toBe(false);
    expect(asBudgetClass('bogus')).toBe('notice');
  });

  it('a notice under the cap sends at price × segments; one that would cross it is refused `budget`', () => {
    expect(decide(S, 0, 'notice', 2)).toEqual({ kind: 'send', paise: 50 });
    expect(decide(S, 99_975, 'notice', 1)).toEqual({ kind: 'send', paise: 25 });
    expect(decide(S, 99_976, 'notice', 1)).toEqual({ kind: 'refuse', reason: 'budget' });
  });

  it('AT THE CAP a code and a security notice still send (the exemption, D-8)', () => {
    expect(decide(S, 100_000, 'code', 1)).toEqual({ kind: 'send', paise: 25 });
    expect(decide(S, 500_000, 'security', 1)).toEqual({ kind: 'send', paise: 25 });
  });

  it('no price set → every notice is refused `price_unset`, codes still go (costed at 0)', () => {
    const noPrice = { ...S, pricePaisePerSegment: null };
    expect(decide(noPrice, 0, 'notice', 1)).toEqual({ kind: 'refuse', reason: 'price_unset' });
    expect(decide(noPrice, 0, 'code', 1)).toEqual({ kind: 'send', paise: 0 });
  });

  it('alerts fire ONCE at 80% and ONCE at 100% (the day row remembers)', () => {
    expect(crossings(S, 79_999, { threshold: false, cap: false })).toEqual({ threshold: false, cap: false });
    expect(crossings(S, 80_000, { threshold: false, cap: false })).toEqual({ threshold: true, cap: false });
    expect(crossings(S, 90_000, { threshold: true, cap: false })).toEqual({ threshold: false, cap: false });
    expect(crossings(S, 100_000, { threshold: true, cap: false })).toEqual({ threshold: false, cap: true });
    expect(crossings(S, 120_000, { threshold: true, cap: true })).toEqual({ threshold: false, cap: false });
    // a refusal at the cap raises the 100% notice even if the spend sits just under it
    expect(crossings(S, 99_990, { threshold: true, cap: false }, true)).toEqual({ threshold: false, cap: true });
  });

  it('segments are counted like the provider bills (≥ 1; Unicode at 70)', () => {
    expect(billableSegments('')).toBe(1);
    expect(billableSegments('a'.repeat(160))).toBe(1);
    expect(billableSegments('a'.repeat(161))).toBe(2);
    expect(billableSegments('ક'.repeat(71))).toBe(2);
  });

  it('the notice ref is stable per kind × day (idempotent notices)', () => {
    expect(derivedRef('sms_budget_80:2026-12-05')).toBe(derivedRef('sms_budget_80:2026-12-05'));
    expect(derivedRef('sms_budget_80:2026-12-05')).not.toBe(derivedRef('sms_budget_100:2026-12-05'));
    expect(derivedRef('x')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
