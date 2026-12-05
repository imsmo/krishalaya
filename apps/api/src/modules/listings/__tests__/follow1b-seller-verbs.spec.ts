// modules/listings/__tests__/follow1b-seller-verbs.spec.ts · PC-56 FOLLOW-1b · THE SELLER VERBS (unit; no DB).
// Founder D-1 (Q-T1): a seller never releases a platform hold and never takes a lot out of a live auction. Before this wave the
// machine allowed `held → published` and `reserved_auction → published` (the desk's release and the auction's cancel), and the
// seller's own `publish` / `repost` verbs rode those same edges — `repost` refused nothing, `publish` refused only the QC queue.
// D-2 (Law 3): repost is idempotency-keyed like its siblings extend / archive.
// The database guarantee (0258) is proven live in src/__tests__/follow1b-seller-verbs.integration.spec.ts.
import { Listing, ListingProps } from '../domain/listing.entity';
import { canTransition, SELLER_RELAUNCHABLE, PLATFORM_OWNED_STATUSES, ListingStatus, LISTING_STATUSES } from '../domain/listing.state';
import { IllegalListingTransitionError, ListingHeldByPlatformError, ListingInAuctionError } from '../domain/listing.errors';
import { ListingService } from '../services/listing.service';
import { ListingRepository } from '../repositories/listing.repository';

const base: ListingProps = {
  id: 'L1', tenantId: 't1', sellerUserId: 'owner-A', productId: 'p1', categoryId: 'c1', title: 'Groundnut 10 quintal', description: null,
  quantityTotal: 10, quantityAvailable: 10, minOrderQty: 1, unitCode: 'quintal', priceMinor: 600_000n, currencyCode: 'INR',
  organicClaim: 'none', status: 'published', saleType: 'direct', pincode: null, regionId: null, lat: null, lng: null,
  visibility: 'public', aiExtracted: false, publishAt: null, publishedAt: null, expiresAt: null, version: 3,
};
const at = (status: ListingStatus, over: Partial<ListingProps> = {}) => Listing.rehydrate({ ...base, status, ...over });

describe('FOLLOW-1b · the transition table: which edges into `published` a SELLER verb may ride', () => {
  it('SELLER_RELAUNCHABLE is exactly expired · sold_out · hidden · paused; the platform owns held · reserved_auction', () => {
    expect([...SELLER_RELAUNCHABLE].sort()).toEqual(['expired', 'hidden', 'paused', 'sold_out']);
    expect([...PLATFORM_OWNED_STATUSES].sort()).toEqual(['held', 'reserved_auction']);
    for (const s of SELLER_RELAUNCHABLE) expect(PLATFORM_OWNED_STATUSES.has(s)).toBe(false);
  });

  it('the machine still HAS both platform edges (the desk release and the auction cancel use them) — the verbs refuse, not the table', () => {
    expect(canTransition('held', 'published')).toBe(true);
    expect(canTransition('reserved_auction', 'published')).toBe(true);
    expect(canTransition('reserved_auction', 'sold_out')).toBe(true);
    expect(canTransition('held', 'archived')).toBe(true);
  });

  it.each([...LISTING_STATUSES])('repost() from %s: relaunches only SELLER_RELAUNCHABLE; held / reserved_auction by name; the rest illegal', (s) => {
    const l = at(s);
    const now = new Date('2026-12-05T06:00:00Z');
    if (SELLER_RELAUNCHABLE.has(s)) {
      l.repost(7, now);
      expect(l.status).toBe('published');
      expect(l.toProps().expiresAt).toEqual(new Date('2026-12-12T06:00:00Z'));
    } else if (s === 'held') {
      expect(() => l.repost(7, now)).toThrow(ListingHeldByPlatformError);
    } else if (s === 'reserved_auction') {
      expect(() => l.repost(7, now)).toThrow(ListingInAuctionError);
    } else {
      expect(() => l.repost(7, now)).toThrow(IllegalListingTransitionError);
    }
  });

  it('a refused repost changes NOTHING — not the status, not the price, and emits no event', () => {
    for (const s of ['held', 'reserved_auction'] as const) {
      const l = at(s);
      expect(() => l.repost(7, new Date(), 999_999n)).toThrow();
      expect(l.status).toBe(s);
      expect(l.toProps().priceMinor).toBe(600_000n);
      expect(l.pullEvents()).toEqual([]);
    }
  });

  it('publish() refuses held (LISTING_HELD_BY_PLATFORM) and reserved_auction (LISTING_IN_AUCTION), 409, status unchanged', () => {
    const held = at('held');
    let e: any = null;
    try { held.publish(); } catch (x) { e = x; }
    expect(e).toBeInstanceOf(ListingHeldByPlatformError);
    expect(e).toMatchObject({ code: 'LISTING_HELD_BY_PLATFORM', httpStatus: 409 });
    expect(held.status).toBe('held');
    const lot = at('reserved_auction');
    e = null;
    try { lot.publish(); } catch (x) { e = x; }
    expect(e).toBeInstanceOf(ListingInAuctionError);
    expect(e).toMatchObject({ code: 'LISTING_IN_AUCTION', httpStatus: 409 });
    expect(lot.status).toBe('reserved_auction');
    expect(held.pullEvents()).toEqual([]);
    expect(lot.pullEvents()).toEqual([]);
  });

  it('publish() still publishes a draft, a paused, an expired, a hidden and a sold-out listing', () => {
    for (const s of ['draft', 'paused', 'expired', 'hidden', 'sold_out'] as const) {
      const l = at(s);
      l.publish();
      expect(l.status).toBe('published');
    }
  });

  it('the AUCTION paths still move a reserved lot: cancel / no sale releases it; settlement consumes it (all or part)', () => {
    const cancelled = at('reserved_auction');
    cancelled.releaseFromAuction();
    expect(cancelled.status).toBe('published');
    const all = at('reserved_auction');
    all.consumeForAuction(10);
    expect(all.status).toBe('sold_out');
    const part = at('reserved_auction');
    part.consumeForAuction(4);
    expect(part.status).toBe('published');
    expect(part.quantityAvailable).toBe(6);
  });
});

// ---- the service: the moderator path in apps/api is NOT the desk; the auction path names itself to the database --------------
function build() {
  const tx = { query: jest.fn().mockResolvedValue({ rows: [], rowCount: 1 }) };
  const uow: any = { run: jest.fn((_t: string, fn: any) => fn(tx)) };
  const outbox: any = { write: jest.fn().mockResolvedValue(undefined) };
  const quota: any = { assertWithinLimit: jest.fn(), increment: jest.fn() };
  const store = new Map<string, unknown>();
  const idem: any = { remember: jest.fn(async (k: string, u: string, o: string, fn: any) => {
    const key = `${u}|${o}|${k}`;
    if (store.has(key)) return store.get(key);
    const v = await fn(); store.set(key, v); return v;
  }) };
  const cache: any = { del: jest.fn(), wrap: jest.fn((_k: string, _t: number, load: any) => load()) };
  const metrics: any = { inc: jest.fn(), observe: jest.fn() };
  const repo: any = { update: jest.fn().mockResolvedValue(undefined), getForUpdate: jest.fn() };
  const priceHist: any = { append: jest.fn() };
  const audit: any = { write: jest.fn().mockResolvedValue(undefined) };
  const svc = new ListingService(uow, outbox, quota, idem, cache, metrics, repo, priceHist, {} as never, {} as never, audit);
  return { svc, tx, repo, idem, audit, outbox, priceHist };
}
const owner = { userId: 'owner-A', canModerate: false };
const tenantModerator = { userId: 'staff-Z', canModerate: true };

describe('FOLLOW-1b · ListingService — publish / repost refuse the platform states for EVERY apps/api actor', () => {
  it.each([['held', ListingHeldByPlatformError], ['reserved_auction', ListingInAuctionError]] as const)(
    'publish of a %s listing is refused for the owner AND a tenant moderator (the desk is admin-api only); nothing is written', async (s, Err) => {
      for (const actor of [owner, tenantModerator]) {
        const { svc, repo, outbox, audit } = build();
        repo.getForUpdate.mockResolvedValue(at(s));
        await expect(svc.publish('t1', actor, 'L1')).rejects.toBeInstanceOf(Err);
        expect(repo.update).not.toHaveBeenCalled();
        expect(outbox.write).not.toHaveBeenCalled();
        expect(audit.write).not.toHaveBeenCalled();
      }
    });

  it.each([['held', ListingHeldByPlatformError], ['reserved_auction', ListingInAuctionError]] as const)(
    'repost of a %s listing is refused for the owner AND a tenant moderator; nothing is written', async (s, Err) => {
      for (const actor of [owner, tenantModerator]) {
        const { svc, repo, outbox, priceHist } = build();
        repo.getForUpdate.mockResolvedValue(at(s));
        await expect(svc.repost('t1', actor, `k-${s}-${actor.userId}`, 'L1', { durationDays: 7, newPriceMinor: 700_000n })).rejects.toBeInstanceOf(Err);
        expect(repo.update).not.toHaveBeenCalled();
        expect(outbox.write).not.toHaveBeenCalled();
        expect(priceHist.append).not.toHaveBeenCalled();
      }
    });

  it('the auction release and the auction settlement write with the path NAMED (repo.update(…, "auction")); a seller verb never names one', async () => {
    const { svc, repo, tx } = build();
    repo.getForUpdate.mockResolvedValueOnce(at('reserved_auction'));
    await svc.releaseFromAuctionInTx(tx as never, 't1', 'L1');
    expect(repo.update).toHaveBeenLastCalledWith(tx, expect.anything(), 'auction');
    repo.getForUpdate.mockResolvedValueOnce(at('reserved_auction'));
    await svc.consumeForAuctionInTx(tx as never, 't1', 'L1', 4);
    expect(repo.update).toHaveBeenLastCalledWith(tx, expect.anything(), 'auction');
    repo.getForUpdate.mockResolvedValueOnce(at('expired'));
    await svc.repost('t1', owner, 'k-plain', 'L1', { durationDays: 7 });
    expect(repo.update.mock.calls[repo.update.mock.calls.length - 1]).toHaveLength(2);
    repo.getForUpdate.mockResolvedValueOnce(at('draft'));
    await svc.publish('t1', owner, 'L1');
    expect(repo.update.mock.calls[repo.update.mock.calls.length - 1]).toHaveLength(2);
  });
});

describe('FOLLOW-1b · ListingService.repost is idempotent (D-2, Law 3) — copied from extend / archive', () => {
  it('wraps the call in idem.remember keyed (idemKey, userId, "listings.repost")', async () => {
    const { svc, repo, idem } = build();
    repo.getForUpdate.mockResolvedValue(at('expired'));
    await svc.repost('t1', owner, 'idem-rp-1', 'L1', { durationDays: 7 });
    expect(idem.remember).toHaveBeenCalledWith('idem-rp-1', 'owner-A', 'listings.repost', expect.any(Function));
  });

  it('a retry with the same key returns the SAME body and makes ONE transition, ONE audit row', async () => {
    const { svc, repo, audit } = build();
    repo.getForUpdate.mockImplementation(async () => at('expired'));
    const a = await svc.repost('t1', owner, 'idem-rp-2', 'L1', { durationDays: 7, newPriceMinor: 650_000n });
    const b = await svc.repost('t1', owner, 'idem-rp-2', 'L1', { durationDays: 7, newPriceMinor: 650_000n });
    expect(b).toEqual(a);
    expect(a).toMatchObject({ id: 'L1', status: 'published', priceMinor: '650000' });
    expect(typeof a.expiresAt).toBe('string');
    expect(repo.update).toHaveBeenCalledTimes(1);
    expect(audit.write).toHaveBeenCalledTimes(1);
    expect(audit.write.mock.calls[0][1]).toMatchObject({ action: 'listing.reposted', entityId: 'L1', actorUserId: 'owner-A',
      oldValue: { status: 'expired', priceMinor: '600000' }, newValue: { status: 'published', priceMinor: '650000', byStaff: false } });
  });

  it('a tenant moderator reposting someone else\'s listing is audited once, as an override', async () => {
    const { svc, repo, audit } = build();
    repo.getForUpdate.mockResolvedValue(at('paused'));
    await svc.repost('t1', tenantModerator, 'idem-rp-3', 'L1', { durationDays: 3 });
    expect(audit.write).toHaveBeenCalledTimes(1);
    expect(audit.write.mock.calls[0][1]).toMatchObject({ action: 'listing.reposted', reason: 'moderator override', newValue: { byStaff: true } });
  });
});

describe('FOLLOW-1b · ListingRepository.update names a platform path only for the one statement it is for', () => {
  function fakeTx() { const calls: { sql: string; params?: unknown[] }[] = []; return { calls, query: jest.fn(async (sql: string, params?: unknown[]) => { calls.push({ sql, params }); return { rows: [], rowCount: 1 }; }) }; }
  it('release="auction": set → UPDATE → clear, in that order, transaction-local', async () => {
    const tx = fakeTx();
    await new ListingRepository({} as never).update(tx as never, at('published'), 'auction');
    expect(tx.calls.map((c) => c.sql.replace(/\s+/g, ' ').trim().slice(0, 60))).toEqual([
      "SELECT set_config('krishalaya.listing_release', $1, true)",
      expect.stringMatching(/^UPDATE listings SET/),
      "SELECT set_config('krishalaya.listing_release', '', true)",
    ]);
    expect(tx.calls[0].params).toEqual(['auction']);
  });
  it('no release: the UPDATE alone — a seller verb never names a path', async () => {
    const tx = fakeTx();
    await new ListingRepository({} as never).update(tx as never, at('published'));
    expect(tx.calls).toHaveLength(1);
    expect(tx.calls[0].sql).toMatch(/UPDATE listings SET/);
  });
});
