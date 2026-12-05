// apps/admin-api/src/modules/moderation-queue/__tests__/follow3-hold-remove-notices.spec.ts · PC-56 FOLLOW-3 G-6 (FOLLOW-2a NOT DONE).
// The hold and remove seller notices were English literals in the service (Law 7). They are ui_messages keys now (seed core/0032, en / hi /
// gu), read in the notice's language like 0031's release sentence; the hold's deadline is filled into `{until}`. With no row at all the
// English is EXACTLY the sentence the literal used to produce — the seller-visible text does not change for English.
import * as fs from 'fs';
import * as path from 'path';
import {
  HOLD_NOTICE_KEY, HOLD_NOTICE_FALLBACK_EN, REMOVE_NOTICE_KEY, REMOVE_NOTICE_FALLBACK_EN, fillNotice,
} from '../domain/listing-hold';
import { ListingModerationService } from '../services/listing-moderation.service';

const ROOT = path.join(__dirname, '../../../../../../');
const SEED = fs.readFileSync(path.join(ROOT, 'db/seeds/core/0032_ui_messages_moderation_hold_remove.sql'), 'utf8');

describe('FOLLOW-3 G-6 · the keys, the seed, the order', () => {
  it('one key each, and seed core/0032 carries both in en / hi / gu, the English equal to the domain fallback', () => {
    expect([HOLD_NOTICE_KEY, REMOVE_NOTICE_KEY]).toEqual(['moderation.notice.hold.under_review', 'moderation.notice.remove.removed']);
    for (const [key, en] of [[HOLD_NOTICE_KEY, HOLD_NOTICE_FALLBACK_EN], [REMOVE_NOTICE_KEY, REMOVE_NOTICE_FALLBACK_EN]] as const) {
      for (const lang of ['en', 'hi', 'gu']) expect(SEED).toContain(`('${key}', '${lang}', '`);
      expect(SEED).toContain(`('${key}', 'en', '${en.replace(/'/g, "''")}')`);
    }
    expect(SEED).toMatch(/ON CONFLICT DO NOTHING;\s*$/);
  });
  it('every language of the hold sentence carries the {until} deadline (an ETA, never "shortly")', () => {
    const rows = SEED.split('\n').filter((l) => l.includes(`('${HOLD_NOTICE_KEY}',`));
    expect(rows).toHaveLength(3);
    for (const r of rows) expect(r).toContain('{until}');
  });
  it('the seed runner applies 0032 right after 0031', () => {
    const order = fs.readFileSync(path.join(ROOT, 'db/scripts/seed.js'), 'utf8');
    const a = order.indexOf("'core/0031_ui_messages_moderation_notices.sql'");
    const b = order.indexOf("'core/0032_ui_messages_moderation_hold_remove.sql'");
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(a);
  });
  it('fillNotice fills named placeholders and leaves an unknown one visible', () => {
    expect(fillNotice('until {until}.', { until: 'X' })).toBe('until X.');
    expect(fillNotice('{a} and {b}', { a: '1' })).toBe('1 and {b}');
    expect(fillNotice('no placeholder', { until: 'X' })).toBe('no placeholder');
  });
});

describe('FOLLOW-3 G-6 · the service reads the sentence in the notice language', () => {
  const actor = { userId: 'op-1', roles: ['platform_trust_safety'], ip: '10.0.0.1', requestId: 'r1' } as any;
  const REASON = 'Photos do not match the produce described; held for a desk check before buyers see it again.';
  function build(listing: Record<string, unknown>, texts: Record<string, string | null>) {
    const calls: Record<string, unknown[][]> = {};
    const rec = (n: string) => (...a: unknown[]) => { (calls[n] ??= []).push(a); };
    const repo: any = {
      activeLanguages: jest.fn(async () => ['en', 'gu', 'hi']),
      getListingForUpdate: jest.fn(async () => ({ id: 'L1', tenantId: 't1', title: 'x', priceMinor: '100', quantityAvailable: '1', unitCode: 'kg', sellerUserId: 's1', holdOrderId: null, ...listing })),
      ordersFor: jest.fn(async () => [{ action: 'hold', actorAdminId: 'op-0' }]),
      insertOrder: jest.fn(async (...a: unknown[]) => { rec('insertOrder')(...a); return 'o1'; }),
      applyHold: jest.fn(async () => undefined),
      applyRemoval: jest.fn(async () => undefined),
      recordRiskEvent: jest.fn(async () => undefined),
      uiMessage: jest.fn(async (_c: unknown, key: string, lang: string) => (key in texts ? texts[key] : `${lang}:${key}`)),
      queueNotice: jest.fn(async (...a: unknown[]) => { rec('queueNotice')(...a); return 'n1'; }),
    };
    const audit: any = { write: jest.fn(async (...a: unknown[]) => rec('audit')(...a)) };
    const pool: any = { withTx: async (fn: (c: unknown) => unknown) => fn({}) };
    return { svc: new ListingModerationService(pool, audit, repo), repo, calls };
  }

  it('HOLD: the hi sentence, its {until} filled with the real deadline the hold returns', async () => {
    const hi = 'आपकी लिस्टिंग {until} तक समीक्षा में है।';
    const { svc, repo, calls } = build({ status: 'published', heldAt: null }, { [HOLD_NOTICE_KEY]: hi });
    const out: any = await svc.hold(actor, 'L1', { source: 'spot_audit', reason: REASON, languageCode: 'hi' } as any);
    expect(repo.uiMessage).toHaveBeenCalledWith(expect.anything(), HOLD_NOTICE_KEY, 'hi');
    expect((calls.queueNotice[0][1] as any).body).toBe(`${REASON}\n\nआपकी लिस्टिंग ${out.holdSlaDueAt} तक समीक्षा में है।`);
  });
  it('HOLD with no row in any language: EXACTLY the English the literal produced', async () => {
    const { svc, calls } = build({ status: 'published', heldAt: null }, { [HOLD_NOTICE_KEY]: null });
    const out: any = await svc.hold(actor, 'L1', { source: 'spot_audit', reason: REASON, languageCode: 'en' } as any);
    expect((calls.queueNotice[0][1] as any).body).toBe(`${REASON}\n\nYour listing is under review until ${out.holdSlaDueAt}.`);
  });
  it('REMOVE: the gu sentence; with no row, exactly the old English', async () => {
    const gu = 'તમારી લિસ્ટિંગ દૂર કરવામાં આવી છે. તમે આ નિર્ણય સામે અપીલ કરી શકો છો.';
    const a = build({ status: 'held', heldAt: new Date(Date.now() - 3_600_000).toISOString() }, { [REMOVE_NOTICE_KEY]: gu });
    await a.svc.remove(actor, 'L1', { reason: REASON, languageCode: 'gu' } as any);
    expect(a.repo.uiMessage).toHaveBeenCalledWith(expect.anything(), REMOVE_NOTICE_KEY, 'gu');
    expect((a.calls.queueNotice[0][1] as any).body).toBe(`${REASON}\n\n${gu}`);
    const b = build({ status: 'held', heldAt: new Date(Date.now() - 3_600_000).toISOString() }, { [REMOVE_NOTICE_KEY]: null });
    await b.svc.remove(actor, 'L1', { reason: REASON, languageCode: 'en' } as any);
    expect((b.calls.queueNotice[0][1] as any).body).toBe(`${REASON}\n\nYour listing has been removed. You can appeal this decision.`);
  });
  it('the service holds no literal seller sentence for a hold or a remove any more (Law 7)', () => {
    const src = fs.readFileSync(path.join(__dirname, '../services/listing-moderation.service.ts'), 'utf8');
    expect(src).not.toContain('Your listing is under review');
    expect(src).not.toContain('Your listing has been removed');
  });
});
