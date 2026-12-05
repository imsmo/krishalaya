// apps/web-admin/src/test/follow2b-ops-notices.spec.ts · PC-56 FOLLOW-2b — the pure model behind /ops/notices.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { en } from '../i18n/en';
import { ageParts, kindKey, OPS_NOTICE_KINDS, ownerLabel, reasonOk, refusalKey, refusalOf, scopeOf, SUMMARY_KEYS, summaryLines } from '../features/ops-notices/ops-notices';

const cat = en as Record<string, string>;

describe('FOLLOW-2b · ops notices model', () => {
  it('every kind the database admits (0259) has a label; an unknown kind has none (its code prints)', () => {
    expect([...OPS_NOTICE_KINDS]).toEqual(['setup_call_requested', 'sms_budget_80', 'sms_budget_100', 'notification_failed_final', 'order_dispute_unpausable']);
    for (const k of OPS_NOTICE_KINDS) expect(cat[kindKey(k) as string]).toBeTruthy();
    expect(kindKey('future_kind')).toBeNull();
  });

  it('a tenant-less notice is the platform\'s; a tenant one shows its organisation (or its id when the name is missing)', () => {
    expect(ownerLabel({ scope: 'platform', organisation: null, tenantId: null })).toEqual({ key: 'opsn.owner.platform' });
    expect(ownerLabel({ scope: 'tenant', organisation: null, tenantId: null })).toEqual({ key: 'opsn.owner.platform' });
    expect(ownerLabel({ scope: 'tenant', organisation: 'FPO', tenantId: 't' })).toEqual({ text: 'FPO' });
    expect(ownerLabel({ scope: 'tenant', organisation: null, tenantId: 't' })).toEqual({ text: 't' });
  });

  it('the summary prints only the keys the CHECK admits, in a fixed order, each with a label', () => {
    expect(summaryLines({ capPaise: 5, day: '2026-12-05', name: 'Ramesh', spentPaise: 0, empty: '', nul: null })).toEqual([
      { key: 'day', labelKey: 'opsn.summary.day', value: '2026-12-05' },
      { key: 'spentPaise', labelKey: 'opsn.summary.spentPaise', value: '0' },
      { key: 'capPaise', labelKey: 'opsn.summary.capPaise', value: '5' },
    ]);
    expect(summaryLines(null)).toEqual([]);
    for (const k of SUMMARY_KEYS) expect(cat[`opsn.summary.${k}`]).toBeTruthy();
  });

  it('the summary keys are exactly 0259\'s ck_pon_summary list', () => {
    const sql = readFileSync(join(__dirname, '../../../../db/migrations/0259_follow1d_dispute_unpausable_notice.sql'), 'utf8');
    const at = sql.indexOf('ARRAY[', sql.indexOf('ADD CONSTRAINT ck_pon_summary'));
    const block = sql.slice(at, sql.indexOf(']', at));
    const keys = [...block.matchAll(/'([A-Za-z]+)'/g)].map((m) => m[1]).sort();
    expect([...SUMMARY_KEYS].sort()).toEqual(keys);
  });

  it('age reads in the coarsest honest unit', () => {
    expect(ageParts(0)).toEqual({ key: 'opsn.age.minutes', n: 0 });
    expect(ageParts(-50)).toEqual({ key: 'opsn.age.minutes', n: 0 });
    expect(ageParts(Number.NaN)).toEqual({ key: 'opsn.age.minutes', n: 0 });
    expect(ageParts(3599)).toEqual({ key: 'opsn.age.minutes', n: 59 });
    expect(ageParts(3600)).toEqual({ key: 'opsn.age.hours', n: 1 });
    expect(ageParts(48 * 3600 - 1)).toEqual({ key: 'opsn.age.hours', n: 47 });
    expect(ageParts(48 * 3600)).toEqual({ key: 'opsn.age.days', n: 2 });
    for (const k of ['opsn.age.minutes', 'opsn.age.hours', 'opsn.age.days']) expect(cat[k]).toContain('{n}');
  });

  it('scope filter: all / platform / tenant, anything else is all', () => {
    expect(scopeOf('platform')).toBe('platform');
    expect(scopeOf('tenant')).toBe('tenant');
    expect(scopeOf(undefined)).toBe('all');
    expect(scopeOf('everything')).toBe('all');
    for (const s of ['all', 'platform', 'tenant']) expect(cat[`opsn.scope.${s}`]).toBeTruthy();
  });

  it('refusals are named: a second acknowledge is not "you lack access"', () => {
    expect(refusalOf(409, { code: 'OPS_NOTICE_ALREADY_ACKNOWLEDGED' })).toBe('ALREADY_ACKNOWLEDGED');
    expect(refusalOf(404, { code: 'OPS_NOTICE_NOT_FOUND' })).toBe('NOT_FOUND');
    expect(refusalOf(404, undefined)).toBe('NOT_FOUND');
    expect(refusalOf(400, undefined)).toBe('REASON');
    expect(refusalOf(403, { code: 'STEP_UP_REQUIRED' })).toBe('ELEVATION');
    expect(refusalOf(500, undefined)).toBe('GENERIC');
    for (const c of ['ALREADY_ACKNOWLEDGED', 'NOT_FOUND', 'REASON', 'ELEVATION', 'GENERIC']) expect(cat[refusalKey(c)]).toBeTruthy();
    expect(refusalKey('<script>')).toBe('opsn.refusal.GENERIC');
  });

  it('a reason is 3..300 characters after trimming (the server\'s own rule)', () => {
    expect(reasonOk('ok')).toBe(false);
    expect(reasonOk('   ok   ')).toBe(false);
    expect(reasonOk('done')).toBe(true);
    expect(reasonOk('x'.repeat(300))).toBe(true);
    expect(reasonOk('x'.repeat(301))).toBe(false);
  });

  it('the page asks admin-api for ops-notices and acknowledges through ops-notices/:id/acknowledge; the support page links to it', () => {
    const page = readFileSync(join(__dirname, '../app/ops/notices/page.tsx'), 'utf8');
    const action = readFileSync(join(__dirname, '../app/ops/notices/actions.ts'), 'utf8');
    const support = readFileSync(join(__dirname, '../app/support/page.tsx'), 'utf8');
    expect(page).toContain("adminGet<OpsNotice[]>('ops-notices'");
    expect(action).toContain('`ops-notices/${encodeURIComponent(id)}/acknowledge`');
    expect(action).toContain('body: { reason }');
    expect(support).toContain('href="/ops/notices"');
  });
});
