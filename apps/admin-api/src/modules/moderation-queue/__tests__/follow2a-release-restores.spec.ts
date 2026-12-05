// apps/admin-api/src/modules/moderation-queue/__tests__/follow2a-release-restores.spec.ts · PC-56 FOLLOW-2a (H-Q1, 0263) · unit, no DB.
// A HOLD records the status it took; the RELEASE gives it back (paused stays paused; a hold placed before 0263 — prior NULL — releases to
// published, as before). The seller's closing sentence is chosen by the outcome through `ui_messages` keys (Law 7), never a literal.
// The live proof is follow2a-release-restores.integration.spec.ts.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ModerationQueueRepository } from '../repositories/moderation-queue.repository';
import { ListingModerationService } from '../services/listing-moderation.service';
import {
  RELEASE_NOTICE_FALLBACK_EN, RELEASE_NOTICE_KEYS, RELEASE_TARGETS, isReleaseTarget, releaseTo,
} from '../domain/listing-hold';

/* eslint-disable @typescript-eslint/no-explicit-any */
function fakeClient() {
  const sqls: { sql: string; params?: unknown[] }[] = [];
  return { sqls, query: jest.fn(async (sql: string, params?: unknown[]) => { sqls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params }); return { rows: [], rowCount: 1 }; }) };
}

describe('FOLLOW-2a · the release picks the prior status (domain)', () => {
  it('paused → paused; published → published; NULL (a pre-0263 hold) → published; anything else → published', () => {
    expect(releaseTo('paused')).toBe('paused');
    expect(releaseTo('published')).toBe('published');
    expect(releaseTo(null)).toBe('published');
    expect(releaseTo(undefined)).toBe('published');
    expect(releaseTo('archived')).toBe('published');
  });
  it('the release targets are a closed set of two', () => {
    expect([...RELEASE_TARGETS]).toEqual(['published', 'paused']);
    expect([isReleaseTarget('paused'), isReleaseTarget('published'), isReleaseTarget('archived'), isReleaseTarget("published'; --")]).toEqual([true, true, false, false]);
  });
  it('one notice key per outcome, and seed core/0031 carries both in en / hi / gu with the English the domain falls back to', () => {
    expect(RELEASE_NOTICE_KEYS).toEqual({ published: 'moderation.notice.release.live_again', paused: 'moderation.notice.release.back_to_paused' });
    const seed = fs.readFileSync(path.join(__dirname, '../../../../../../db/seeds/core/0031_ui_messages_moderation_notices.sql'), 'utf8');
    for (const t of RELEASE_TARGETS) {
      for (const lang of ['en', 'hi', 'gu']) expect(seed).toContain(`('${RELEASE_NOTICE_KEYS[t]}', '${lang}', '`);
      expect(seed).toContain(`('${RELEASE_NOTICE_KEYS[t]}', 'en', '${RELEASE_NOTICE_FALLBACK_EN[t].replace(/'/g, "''")}')`);
    }
    const order = fs.readFileSync(path.join(__dirname, '../../../../../../db/scripts/seed.js'), 'utf8');
    expect(order).toContain("'core/0031_ui_messages_moderation_notices.sql'");
  });
});

describe('FOLLOW-2a · the repository', () => {
  const repo = new ModerationQueueRepository({} as never);
  it('applyRelease(…, paused): set moderation → UPDATE … status = paused → clear, in that order', async () => {
    const c = fakeClient();
    await repo.applyRelease(c as never, 'L1', 'op-1', 'paused');
    expect(c.sqls.map((s) => s.sql.slice(0, 70))).toEqual([
      "SELECT set_config('krishalaya.listing_release', 'moderation', true)",
      expect.stringMatching(/^UPDATE listings SET status = 'paused', held_at = NULL/),
      "SELECT set_config('krishalaya.listing_release', '', true)",
    ]);
  });
  it('applyRelease refuses anything outside the closed set before any SQL', async () => {
    const c = fakeClient();
    await expect(repo.applyRelease(c as never, 'L1', 'op-1', 'archived' as never)).rejects.toThrow(/not a release target/);
    expect(c.sqls).toEqual([]);
  });
  it('insertOrder writes prior_status (cast to listing_status) as its 11th parameter', async () => {
    const c: any = fakeClient(); c.query = jest.fn(async (sql: string, params?: unknown[]) => { c.sqls.push({ sql, params }); return { rows: [{ id: 'o1' }] }; });
    await repo.insertOrder(c, { tenantId: 't', listingId: 'l', action: 'hold', source: 'spot_audit', sourceRef: null, reason: 'r'.repeat(20), valueAtStakeMinor: 1n, actorAdminId: 'a', priorStatus: 'paused' });
    expect(c.sqls[0].sql).toContain('$11::listing_status');
    expect(c.sqls[0].params[10]).toBe('paused');
  });
});

describe('FOLLOW-2a · the service: hold records, release restores, the notice is chosen by outcome', () => {
  const actor = { userId: 'op-1', roles: ['platform_trust_safety'], ip: '10.0.0.1', requestId: 'r1' } as any;
  const REASON = 'Photos do not match the produce described; held for a desk check before buyers see it again.';
  function build(listing: Record<string, unknown>) {
    const calls: Record<string, unknown[][]> = {};
    const rec = (n: string) => (...a: unknown[]) => { (calls[n] ??= []).push(a); };
    const repo: any = {
      activeLanguages: jest.fn(async () => ['en', 'gu', 'hi']),
      getListingForUpdate: jest.fn(async () => ({ id: 'L1', tenantId: 't1', title: 'x', priceMinor: '100', quantityAvailable: '1', unitCode: 'kg', sellerUserId: 's1', holdOrderId: null, ...listing })),
      insertOrder: jest.fn(async (...a: unknown[]) => { rec('insertOrder')(...a); return 'o1'; }),
      applyHold: jest.fn(async (...a: unknown[]) => rec('applyHold')(...a)),
      applyRelease: jest.fn(async (...a: unknown[]) => rec('applyRelease')(...a)),
      uiMessage: jest.fn(async (_c: unknown, key: string, lang: string) => `${lang}:${key}`),
      queueNotice: jest.fn(async (...a: unknown[]) => { rec('queueNotice')(...a); return 'n1'; }),
    };
    const audit: any = { write: jest.fn(async (...a: unknown[]) => rec('audit')(...a)) };
    const pool: any = { withTx: async (fn: (c: unknown) => unknown) => fn({}) };
    return { svc: new ListingModerationService(pool, audit, repo), repo, calls };
  }

  it('HOLD of a paused listing records prior_status = paused on the order', async () => {
    const { svc, calls } = build({ status: 'paused', heldAt: null });
    await svc.hold(actor, 'L1', { source: 'spot_audit', reason: REASON, languageCode: 'gu' } as any);
    expect((calls.insertOrder[0][1] as any).priorStatus).toBe('paused');
  });

  for (const [prior, to, key] of [
    ['paused', 'paused', 'moderation.notice.release.back_to_paused'],
    ['published', 'published', 'moderation.notice.release.live_again'],
    [null, 'published', 'moderation.notice.release.live_again'],
  ] as const) {
    it(`RELEASE of a hold whose prior status is ${prior ?? 'NULL (pre-0263)'} → ${to}; notice key ${key}; audit says ${to}`, async () => {
      const { svc, calls, repo } = build({ status: 'held', heldAt: new Date().toISOString(), holdPriorStatus: prior });
      const out: any = await svc.release(actor, 'L1', { reason: REASON, languageCode: 'gu' } as any);
      expect(out.status).toBe(to);
      expect(calls.applyRelease[0][3]).toBe(to);
      expect(repo.uiMessage).toHaveBeenCalledWith(expect.anything(), key, 'gu');
      expect((calls.queueNotice[0][1] as any).body).toBe(`${REASON}\n\ngu:${key}`);
      expect((calls.audit[0][1] as any).newValue.status).toBe(to);
    });
  }

  it('no ui_messages row in any language → the domain English, never an empty sentence', async () => {
    const { svc, calls, repo } = build({ status: 'held', heldAt: new Date().toISOString(), holdPriorStatus: 'paused' });
    repo.uiMessage.mockResolvedValue(null);
    await svc.release(actor, 'L1', { reason: REASON, languageCode: 'en' } as any);
    expect((calls.queueNotice[0][1] as any).body).toBe(`${REASON}\n\n${RELEASE_NOTICE_FALLBACK_EN.paused}`);
  });

  it('the service holds no literal seller sentence for a release any more (Law 7)', () => {
    const src = fs.readFileSync(path.join(__dirname, '../services/listing-moderation.service.ts'), 'utf8');
    expect(src).not.toContain('Your listing is live again.');
  });
});
