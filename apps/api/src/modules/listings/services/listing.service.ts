// modules/listings/services/listing.service.ts
// Application service for the listings aggregate. This is where the platform's
// non-negotiables come together for EVERY write:
//   • one ACID transaction on the tenant's shard (UnitOfWork) with RLS set
//   • domain events drained from the aggregate → outbox IN THE SAME TX (Law 4)
//   • idempotency on create (Law 3) · plan-quota enforcement · optimistic locking
//   • ENFORCED ownership/authorization (seller owns the listing, or admin moderates)
//   • structured metrics/timing on every use-case (observability)
// It never touches money tables directly — that is wallet-service's job (Law 2).
import { Inject, Injectable, Optional } from '@nestjs/common';
import { ListingPublicFactsReadModel } from '../read-models/listing-public-facts.read-model';
import { toPublicListing, NO_PUBLIC_FACTS } from '../domain/listing-public.view';
import { StorefrontBrowseGate } from '../storefront-browse.guard';
import { ListingPurchaseReadModel, ListingPurchaseFacts } from '../read-models/listing-purchase.read-model';
import { UNIT_OF_WORK, UnitOfWork, TxContext } from '../../../core/database/unit-of-work';
import { OUTBOX_WRITER, OutboxWriter } from '../../../core/outbox/outbox.writer';
import { QUOTA_SERVICE, QuotaService } from '../../../core/quota/quota.service';
import { IDEMPOTENCY_SERVICE, IdempotencyService } from '../../../core/idempotency/idempotency.service';
import { CACHE_SERVICE, CacheService } from '../../../core/cache/cache.service';
import { METRICS, Metrics, timed } from '../../../core/observability/metrics';
import { uuidv7 } from '../../../core/database/uuid.util';
import { ForbiddenError } from '../../../shared/errors/app-error';
import { memberSuspendedSql } from '../../../shared/sql/member-suspension.sql';
import { Listing, ListingDomainEvent } from '../domain/listing.entity';
import { stockMilli, stockText } from '../domain/listing-stock';
import { ListingConcurrencyError, ListingNotFoundError, PhotoMediaInvalidError, TooManyPhotosError, UnknownRejectReasonError, ArchiveReasonError, ListingInQcError } from '../domain/listing.errors';
import { AuditWriter } from '../../../core/audit/audit.writer';
import { PriceHistory } from '../domain/price-history.entity';
import { ListingAttribute, AttrValue } from '../domain/listing-attribute.entity';
import { ListingRepository } from '../repositories/listing.repository';
import { PriceHistoryRepository } from '../repositories/price-history.repository';
import { ListingAttributeRepository } from '../repositories/listing-attribute.repository';
import { ListingMediaRepository } from '../repositories/listing-media.repository';
import { CreateListingDto } from '../dto/create-listing.dto';

const QUOTA_METRIC = 'max_listings_month';
const MAX_LISTING_PHOTOS = 10; // mirrors CreateListingSchema's mediaIds max(10) — same cap, create-time or after
const cacheKey = (t: string, id: string) => `t:${t}:listing:${id}`;

/** The acting principal for a mutation: the seller, or an admin who may moderate. */
export interface ListingActor { userId: string; canModerate: boolean; }

@Injectable()
export class ListingService {
  constructor(
    @Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork,
    @Inject(OUTBOX_WRITER) private readonly outbox: OutboxWriter,
    @Inject(QUOTA_SERVICE) private readonly quota: QuotaService,
    @Inject(IDEMPOTENCY_SERVICE) private readonly idem: IdempotencyService,
    @Inject(CACHE_SERVICE) private readonly cache: CacheService,
    @Inject(METRICS) private readonly metrics: Metrics,
    private readonly repo: ListingRepository,
    private readonly priceHistory: PriceHistoryRepository,
    private readonly attrs: ListingAttributeRepository,
    private readonly media: ListingMediaRepository,
    private readonly audit: AuditWriter,
    /** PC-56 HOTFIX-4 · A6: who sells / where / the grade, for the PUBLIC projection. Optional only so the hand-built unit specs keep their
     *  positional constructor; Nest always injects it (a missing one = the public view without those three facts, never more keys). */
    @Optional() private readonly publicFacts?: ListingPublicFactsReadModel,
    /** PC-56 STORE-2a · B4 (founder D4): the public catalogue's kill-switch, checked on the NON-OWNER branch of the detail (an owner's own
     *  read is not the storefront). Optional for the same positional-constructor reason as `publicFacts`; Nest always injects it. */
    @Optional() private readonly browseGate?: StorefrontBrowseGate,
    /** PC-56 STORE-2b · B1/B3/B4: what buying a lot depends on (suspension, the regulated rules, who sells) — read by the orders module through
     *  `purchaseFacts`. Optional for the same positional-constructor reason; Nest always injects it. */
    @Optional() private readonly purchase?: ListingPurchaseReadModel,
  ) {}

  /** Drain aggregate events into the outbox within the same transaction. */
  private async flushEvents(tx: TxContext, tenantId: string, listingId: string, events: ListingDomainEvent[]) {
    for (const e of events) {
      await this.outbox.write(tx, {
        tenantId, aggregateType: 'listing', aggregateId: listingId,
        eventType: e.type, payload: { v: 1, ...e },
      });
    }
  }

  /** CREATE — idempotent, quota-enforced, atomic, event-emitting. `createdBy` (PC-56 TENANT-2b) records the
   *  STAFF hand when the draft was typed on a member's behalf — the identity QC's no-self-review (QC_OWN_DRAFT)
   *  turns on; omitted (NULL) when the seller lists for themselves. */
  async create(tenantId: string, sellerUserId: string, idemKey: string, dto: CreateListingDto, createdBy?: string): Promise<{ id: string }> {
    return this.idem.remember(idemKey, sellerUserId, 'listings.create', () =>
      timed(this.metrics, 'listing.create', { tenant: tenantId }, async () => {
        await this.quota.assertWithinLimit(tenantId, QUOTA_METRIC);
        const id = uuidv7();
        const listing = Listing.create({
          id, tenantId, sellerUserId, productId: dto.productId, categoryId: dto.categoryId,
          title: dto.title, description: dto.description ?? null,
          quantityTotal: dto.quantityTotal, minOrderQty: dto.minOrderQty, unitCode: dto.unitCode,
          priceMinor: BigInt(dto.priceMinor), currencyCode: dto.currencyCode,
          organicClaim: dto.organicClaim, saleType: dto.saleType,
          pincode: dto.pincode ?? null, regionId: dto.regionId ?? null,
          lat: dto.lat ?? null, lng: dto.lng ?? null, visibility: dto.visibility,
          aiExtracted: false, publishAt: dto.publishAt ? new Date(dto.publishAt) : null,
          publishedAt: null, expiresAt: null,
          createdBy: createdBy ?? null, harvestDate: dto.harvestDate ?? null,
        });
        const attrEntities = (dto.attributes ?? []).map((a) =>
          ListingAttribute.of({ id: uuidv7(), tenantId, listingId: id, attributeId: a.attributeId, value: toAttrValue(a) }));

        await this.uow.run(tenantId, async (tx) => {
          // **A SUSPENDED SELLER ADDS NO NEW SUPPLY (PC-56 TENANT-1b-2).** Inside the transaction, before the insert:
          // the same question the quota check asks — may this seller put produce on this tenant's market right now —
          // and refusing here means the idempotency record is never completed, so a retry re-asks rather than replaying
          // a success that never happened.
          await this.assertSellerNotSuspendedTx(tx, tenantId, sellerUserId);
          await this.repo.insert(tx, listing);
          if (attrEntities.length) await this.attrs.upsertMany(tx, attrEntities);
          if (dto.mediaIds?.length) await this.media.attach(tx, tenantId, id, dto.mediaIds);
          await this.quota.increment(tx, tenantId, QUOTA_METRIC, 1);
          await this.flushEvents(tx, tenantId, id, listing.pullEvents());
        }, { userId: sellerUserId });

        this.metrics.inc('listing.created', { tenant: tenantId });
        return { id };
      }));
  }

  /** ADD PHOTO — attach ONE already-uploaded, clean IMAGE to the caller's OWN, already-created listing
   *  (screen 112 "Listing health → Add more photos" cta; KV-MF-14). Distinct from `mediaIds` at create
   *  time (only ever consumed once, in create()) — before this method existed there was NO way to add a
   *  photo to a listing after it was created, so the cta had nowhere real to go. Ownership-enforced (owner
   *  or moderator, same rule as every other mutation here); the media gate (photoAttachable) mirrors the
   *  trust-document attach flow but requires kind='image'. Capped at MAX_LISTING_PHOTOS total, counting the
   *  gallery FRESH inside the same locked transaction as the listing row (getForUpdate), so two concurrent
   *  taps can't both slip past the cap. Idempotent: re-attaching an already-attached media id is a no-op
   *  (ListingMediaRepository.attachOne's WHERE NOT EXISTS guard) — the returned count is always the CURRENT
   *  live count, whether this call just added the photo or it was already there. */
  async addPhoto(tenantId: string, actor: ListingActor, id: string, mediaAssetId: string): Promise<{ photoCount: number }> {
    return timed(this.metrics, 'listing.add_photo', { tenant: tenantId }, async () => {
      let photoCount = 0;
      await this.uow.run(tenantId, async (tx) => {
        const listing = await this.repo.getForUpdate(tx, tenantId, id);
        this.assertCanMutate(listing, actor);
        const current = await this.media.countForListing(tx, id);
        if (current >= MAX_LISTING_PHOTOS) throw new TooManyPhotosError(MAX_LISTING_PHOTOS);
        if (!(await this.media.photoAttachable(tx, tenantId, mediaAssetId, actor.userId))) throw new PhotoMediaInvalidError();
        await this.media.attachOne(tx, id, mediaAssetId);
        photoCount = await this.media.countForListing(tx, id);
        await this.outbox.write(tx, { tenantId, aggregateType: 'listing', aggregateId: id, eventType: 'listing.photo_attached', payload: { v: 1, listingId: id, mediaAssetId } });
        await this.auditOverride(tx, tenantId, actor, listing, 'listing.photo_attached');
      }, { userId: actor.userId });
      await this.cache.del(cacheKey(tenantId, id));
      return { photoCount };
    });
  }

  /** PUBLISH — ownership-enforced, guarded transition; emits the searchable event. */
  async publish(tenantId: string, actor: ListingActor, id: string): Promise<void> {
    await timed(this.metrics, 'listing.publish', { tenant: tenantId }, async () => {
      await this.uow.run(tenantId, async (tx) => {
        const listing = await this.repo.getForUpdate(tx, tenantId, id);
        this.assertCanMutate(listing, actor);
        // PC-56 TENANT-2b: once a listing is IN the queue, a REVIEWER decides it — the bare publish verb records
        // no reviewer, so allowing it from pending_approval would be QC with an unguarded side door. The machine
        // permits the TRANSITION (that is the approve path); the VERB refuses. Withdraw to draft first (redraft).
        if (listing.status === 'pending_approval') throw new ListingInQcError();
        // Publishing is the act that puts a listing in front of buyers, so a suspended seller is refused here even for a
        // draft they wrote before the suspension. Checked INSIDE the transaction, against the LISTING's seller rather
        // than the actor: a moderator publishing on a suspended member's behalf must hit the same wall.
        await this.assertSellerNotSuspendedTx(tx, tenantId, listing.sellerUserId);
        listing.publish();
        await this.repo.update(tx, listing);
        await this.flushEvents(tx, tenantId, id, listing.pullEvents());
        await this.auditOverride(tx, tenantId, actor, listing, 'listing.published');
      }, { userId: actor.userId });
      await this.cache.del(cacheKey(tenantId, id));
    });
  }

  /** REPOST — bring the seller's own expired/sold-out/hidden/paused listing back to 'published' for a FRESH window
   *  (durationDays), keeping its photos/description/attributes. Optionally updates the price in the same tx (writes
   *  price history when it changes). Ownership-checked; the ENTITY refuses every source outside SELLER_RELAUNCHABLE
   *  (a platform hold and a live auction by name — PC-56 FOLLOW-1b, D-1).
   *  PC-56 FOLLOW-1b (D-2, Law 3): idempotency-keyed exactly like its siblings `extend` and `archive` — a retried tap after a lost
   *  response returns the FIRST call's body instead of hitting published → published (illegal) and telling the farmer that a
   *  repost which succeeded "changed". One transition, one `listing.reposted` audit row, whoever reposts. */
  async repost(tenantId: string, actor: ListingActor, idemKey: string, id: string, opts: { newPriceMinor?: bigint; durationDays: number }): Promise<{ id: string; status: string; expiresAt: string | null; priceMinor: string }> {
    return this.idem.remember(idemKey, actor.userId, 'listings.repost', () =>
      timed(this.metrics, 'listing.repost', { tenant: tenantId }, async () => {
        let out: { id: string; status: string; expiresAt: string | null; priceMinor: string } | null = null;
        await this.uow.run(tenantId, async (tx) => {
          const listing = await this.repo.getForUpdate(tx, tenantId, id);
          this.assertCanMutate(listing, actor); // ownership (moderator bypass); source status validated by the entity
          // A repost is a fresh publish of old produce; same rule, same reason.
          await this.assertSellerNotSuspendedTx(tx, tenantId, listing.sellerUserId);
          const old = listing.price.minor;
          const from = listing.status;
          listing.repost(opts.durationDays, new Date(), opts.newPriceMinor);
          await this.repo.update(tx, listing);
          if (opts.newPriceMinor !== undefined && opts.newPriceMinor !== old) {
            await this.priceHistory.append(tx, PriceHistory.record({ id: uuidv7(), tenantId, listingId: id, oldPriceMinor: old, newPriceMinor: opts.newPriceMinor, changedBy: actor.userId }));
          }
          await this.flushEvents(tx, tenantId, id, listing.pullEvents());
          const p = listing.toProps();
          const byStaff = listing.sellerUserId !== actor.userId;
          await this.audit.write(tx, {
            tenantId, actorUserId: actor.userId, action: 'listing.reposted', entityType: 'listing', entityId: id,
            oldValue: { status: from, priceMinor: old.toString() },
            newValue: { status: p.status, priceMinor: p.priceMinor.toString(), expiresAt: p.expiresAt ? p.expiresAt.toISOString() : null, seller: listing.sellerUserId, byStaff },
            reason: byStaff ? 'moderator override' : null,
          });
          out = { id, status: p.status, expiresAt: p.expiresAt ? p.expiresAt.toISOString() : null, priceMinor: p.priceMinor.toString() };
        }, { userId: actor.userId });
        await this.cache.del(cacheKey(tenantId, id));
        return out!;
      }));
  }

  /** EXTEND — push an active listing's expiry out by `days` WITHOUT resetting stats/views (screen 112's EXTEND
   *  cta; KV-BL-031). Ownership-enforced; idempotency-keyed (Law 3) — a retried tap with the SAME Idempotency-Key
   *  returns the cached result rather than extending twice. */
  async extend(tenantId: string, actor: ListingActor, idemKey: string, id: string, days: number): Promise<{ id: string; expiresAt: string | null }> {
    return this.idem.remember(idemKey, actor.userId, 'listings.extend', () =>
      timed(this.metrics, 'listing.extend', { tenant: tenantId }, async () => {
        let expiresAt: Date | null = null;
        await this.uow.run(tenantId, async (tx) => {
          const listing = await this.repo.getForUpdate(tx, tenantId, id);
          this.assertCanMutate(listing, actor);
          listing.extend(days);
          await this.repo.update(tx, listing);
          await this.flushEvents(tx, tenantId, id, listing.pullEvents());
          await this.auditOverride(tx, tenantId, actor, listing, 'listing.extended');
          expiresAt = listing.toProps().expiresAt ?? null;
        }, { userId: actor.userId });
        await this.cache.del(cacheKey(tenantId, id));
        return { id, expiresAt: expiresAt ? (expiresAt as Date).toISOString() : null };
      }));
  }

  /** REMOVE (archive) — take the seller's OWN listing off the marketplace for good (screen 112's Remove cta,
   *  KV-MF-08). Terminal: the domain state machine has no transition OUT of 'archived' (listing.state.ts), so this
   *  cannot be undone — the screen must confirm before calling it. Ownership-enforced (moderator bypass);
   *  idempotency-keyed (Law 3) — a retried tap/double network call returns the same result, never a second
   *  attempt to transition an already-archived listing (which would throw IllegalListingTransitionError). The
   *  domain entity already exposed `archive()` (and the state machine already allowed → 'archived' from every
   *  non-terminal status) — this was the missing service+endpoint wiring (the entity method existed with no
   *  caller, mirroring the pattern already shipped for cms/education/services-marketplace `archive`). */
  async archive(tenantId: string, actor: ListingActor, idemKey: string, id: string, reason?: string): Promise<{ id: string; status: string }> {
    return this.idem.remember(idemKey, actor.userId, 'listings.archive', () =>
      timed(this.metrics, 'listing.archive', { tenant: tenantId }, async () => {
        let status = '';
        await this.uow.run(tenantId, async (tx) => {
          const listing = await this.repo.getForUpdate(tx, tenantId, id);
          this.assertCanMutate(listing, actor);
          // PC-56 TENANT-2b (W124's danger zone): when a hand that is NOT the seller's removes their produce
          // from every buyer surface, the seller is TOLD WHY — the reason is mandatory and travels in the event
          // their notification rides. A seller removing their own listing owes themselves no explanation.
          const trimmed = (reason ?? '').trim();
          const byStaff = listing.sellerUserId !== actor.userId;
          if (byStaff && trimmed.length < 5) throw new ArchiveReasonError();
          listing.archive();
          await this.repo.update(tx, listing);
          await this.flushEvents(tx, tenantId, id, listing.pullEvents());
          await this.outbox.write(tx, {
            tenantId, aggregateType: 'listing', aggregateId: id, eventType: 'listing.archived',
            payload: { v: 1, listingId: id, sellerUserId: listing.sellerUserId, reason: trimmed || null, byStaff },
          });
          await this.audit.write(tx, {
            tenantId, actorUserId: actor.userId, action: 'listing.archived', entityType: 'listing', entityId: id,
            oldValue: null, newValue: { seller: listing.sellerUserId, byStaff }, reason: trimmed || null,
          });
          status = listing.status;
        }, { userId: actor.userId });
        await this.cache.del(cacheKey(tenantId, id));
        return { id, status };
      }));
  }

  /** REDRAFT (PC-56 TENANT-2b) — rejected → draft (the one-tap fix-and-relist W127 promised) and
   *  pending_approval → draft (withdraw a mistaken submission; the bare publish verb refuses from the queue). */
  async redraft(tenantId: string, actor: ListingActor, id: string): Promise<void> {
    await timed(this.metrics, 'listing.redraft', { tenant: tenantId }, async () => {
      await this.uow.run(tenantId, async (tx) => {
        const listing = await this.repo.getForUpdate(tx, tenantId, id);
        this.assertCanMutate(listing, actor);
        listing.redraft();
        await this.repo.update(tx, listing);
        await this.flushEvents(tx, tenantId, id, listing.pullEvents());
        await this.auditOverride(tx, tenantId, actor, listing, 'listing.redrafted');
      }, { userId: actor.userId });
      await this.cache.del(cacheKey(tenantId, id));
    });
  }

  /** PRICE HISTORY (PC-56 TENANT-2b) — W124's card reads the trail 0005 has recorded on every change and
   *  nothing had ever read back. OWNER-OR-MODERATOR only: a competitor must not walk a seller's pricing story. */
  async priceTrail(tenantId: string, viewer: ListingActor, id: string, limit = 20) {
    const l = await this.getById(tenantId, id);
    if (!l) throw new ListingNotFoundError(id);
    if (!viewer.canModerate && l.sellerUserId !== viewer.userId) throw new ListingNotFoundError(id);  // 404, not 403 — no probing
    return this.priceHistory.listForListing(tenantId, id, limit);
  }

  /** CHANGE PRICE — ownership + optimistic-locked, writes price history, emits event. */
  async changePrice(tenantId: string, actor: ListingActor, id: string, newPriceMinor: bigint, expectedVersion: number): Promise<void> {
    await timed(this.metrics, 'listing.change_price', { tenant: tenantId }, async () => {
      await this.uow.run(tenantId, async (tx) => {
        const listing = await this.repo.getForUpdate(tx, tenantId, id);
        this.assertCanMutate(listing, actor);
        this.assertVersion(listing, expectedVersion);
        const old = listing.price.minor;
        if (old === newPriceMinor) return;            // no-op: don't bump version / write history
        listing.changePrice(newPriceMinor);
        await this.repo.update(tx, listing);
        await this.priceHistory.append(tx, PriceHistory.record({ id: uuidv7(), tenantId, listingId: id, oldPriceMinor: old, newPriceMinor, changedBy: actor.userId }));
        await this.flushEvents(tx, tenantId, id, listing.pullEvents());
        await this.auditOverride(tx, tenantId, actor, listing, 'listing.price_changed');
      }, { userId: actor.userId });
      await this.cache.del(cacheKey(tenantId, id));
    });
  }

  /** Reduce stock when an order/auction wins (system-initiated via event handlers). */
  async reduceStock(tenantId: string, id: string, qty: number): Promise<void> {
    await this.uow.run(tenantId, async (tx) => {
      const listing = await this.repo.getForUpdate(tx, tenantId, id);
      listing.reduceStock(qty);
      await this.repo.update(tx, listing);
      await this.flushEvents(tx, tenantId, id, listing.pullEvents());
    });
    await this.cache.del(cacheKey(tenantId, id));
  }

  async restock(tenantId: string, id: string, qty: number): Promise<void> {
    await this.uow.run(tenantId, async (tx) => {
      const listing = await this.repo.getForUpdate(tx, tenantId, id);
      listing.restock(qty);
      await this.repo.update(tx, listing);
      await this.flushEvents(tx, tenantId, id, listing.pullEvents());
    });
    await this.cache.del(cacheKey(tenantId, id));
  }

  // ---- PC-56 TENANT-11a (F-7): THE AUCTIONED LISTING, MOVED INSIDE THE AUCTION'S OWN TRANSACTION -------------------------
  // The auction module calls these with ITS transaction so the listing and the auction can never disagree (a listing
  // reserved for an auction that rolled back, or an auction settled over a listing still on sale). Each re-checks the row
  // under its lock; the caller invalidates the cache AFTER commit (`invalidate`), so a read never repopulates it with the
  // pre-commit row.

  /** published → reserved_auction, for THIS seller's listing. Returns the lot the auction copies (quantity + unit). */
  async reserveForAuctionInTx(tx: TxContext, tenantId: string, id: string, sellerUserId: string): Promise<{ quantity: string; unitCode: string; title: string; productId: string; currencyCode: string }> {
    const listing = await this.repo.getForUpdate(tx, tenantId, id);
    const p = listing.toProps();
    if (p.sellerUserId !== sellerUserId) throw new ForbiddenError('Only the listing seller\'s produce can be auctioned', { listingId: id });
    listing.reserveForAuction();                          // published only (the state machine refuses anything else)
    await this.repo.update(tx, listing);
    await this.flushEvents(tx, tenantId, id, listing.pullEvents());
    return { quantity: String(p.quantityAvailable), unitCode: p.unitCode, title: p.title, productId: p.productId, currencyCode: p.currencyCode };
  }
  /** reserved_auction → published (cancel / lapse / failed reserve). A no-op for a listing that is not reserved.
   *  PC-56 FOLLOW-1b: one of the TWO auction release paths 0258's trigger lets through — the write names itself ('auction'). */
  async releaseFromAuctionInTx(tx: TxContext, tenantId: string, id: string): Promise<void> {
    const listing = await this.repo.getForUpdate(tx, tenantId, id);
    listing.releaseFromAuction();
    await this.repo.update(tx, listing, 'auction');
    await this.flushEvents(tx, tenantId, id, listing.pullEvents());
  }
  /** Settlement consumes the lot (reserved_auction → sold_out, or published with what remains).
   *  PC-56 FOLLOW-1b: the other auction release path (a settlement that leaves stock re-publishes it) — named 'auction' to 0258. */
  async consumeForAuctionInTx(tx: TxContext, tenantId: string, id: string, qty: number): Promise<void> {
    const listing = await this.repo.getForUpdate(tx, tenantId, id);
    listing.consumeForAuction(qty);
    await this.repo.update(tx, listing, 'auction');
    await this.flushEvents(tx, tenantId, id, listing.pullEvents());
  }
  // ---- PC-56 STORE-2c · B1 (founder D1): STOCK IS RESERVED AT PLACEMENT, RELEASED ON CANCEL — inside the CALLER's transaction ----------------
  // The orders module calls these with ITS transaction (checkout placement; the restock handler's unit of work), so the order and the lot can
  // never disagree. Each LOCKS the listing row (FOR UPDATE) and works on the locked row — never the 300 s cache — and the caller drops the
  // cached copy AFTER commit (`invalidate`). Thousandths as a bigint (domain/listing-stock.ts).
  /** Decrement under the row lock; refuses LISTING_INSUFFICIENT_STOCK {requested, available} (the LOCKED remainder) or a lot no longer on sale. */
  async reserveInTx(tx: TxContext, tenantId: string, id: string, qty: string): Promise<{ available: string; soldOut: boolean }> {
    const listing = await this.repo.getForUpdate(tx, tenantId, id);
    listing.reserve(qty);
    await this.repo.update(tx, listing);
    await this.flushEvents(tx, tenantId, id, listing.pullEvents());
    const p = listing.toProps();
    return { available: stockText(stockMilli(p.quantityAvailable)), soldOut: p.status === 'sold_out' };
  }
  /** Put a reservation back under the row lock (never above the lot's total; a sold-out lot is back on sale). Called once per order. */
  async releaseInTx(tx: TxContext, tenantId: string, id: string, qty: string): Promise<void> {
    const listing = await this.repo.getForUpdate(tx, tenantId, id);
    listing.release(qty);
    await this.repo.update(tx, listing);
    await this.flushEvents(tx, tenantId, id, listing.pullEvents());
  }
  /**
   * PC-56 STORE-2c · B7 — what the PUBLIC auction page names about its lot: the title, the unit, the organisation (slug + display name — never a
   * person) and the district name, and whether the seller is under a suspension (then the auction is not public either — the listing rule).
   * The auctioned lot is `reserved_auction` (not published), so the public listing read 404s on it; this is the one read that may name it.
   */
  async auctionLotFacts(tenantId: string, id: string): Promise<{ title: string; unitCode: string; currencyCode: string; organisation: { slug: string; name: string } | null; district: string | null; sellerSuspended: boolean } | null> {
    const l = await this.getById(tenantId, id);
    if (!l) return null;
    const suspended = this.publicFacts ? await this.publicFacts.sellerSuspended(tenantId, id) : false;
    const facts = this.publicFacts ? await this.publicFacts.forListing(tenantId, id) : NO_PUBLIC_FACTS;
    return { title: l.title, unitCode: l.unitCode, currencyCode: l.currencyCode, organisation: facts.organisation, district: facts.district, sellerSuspended: suspended };
  }

  /** A defaulted sale puts the lot back on sale (sold_out → published via restock's own rule). */
  async restockInTx(tx: TxContext, tenantId: string, id: string, qty: number): Promise<void> {
    const listing = await this.repo.getForUpdate(tx, tenantId, id);
    listing.restock(qty);
    await this.repo.update(tx, listing);
    await this.flushEvents(tx, tenantId, id, listing.pullEvents());
  }
  // ---- PC-56 TENANT-11c (F-4): THE GROUP LOT'S ONE LISTING, MOVED INSIDE THE LOT'S OWN TRANSACTION -------------------------
  // The group-lots module calls these with ITS transaction so the lot and its listing can never disagree (a lot `listed` over
  // no listing, or a listing on sale for a lot that rolled back). The listing is the COORDINATOR's (they sell the pooled lot),
  // in the lot's unit, for the pledged quantity, with the minimum order = the whole lot — a group lot is sold in one sale, so
  // its proceeds are one order's settlement. `listings.group_lot_id` (0005) is written here, the only writer. The suspended-
  // seller wall and the plan quota apply exactly as on create. Quantities arrive as the lot's decimal string (≤ 3 decimals);
  // this module's entity holds quantities as numbers (as every listing does), and a 3-decimal string round-trips exactly.

  /** Create AND publish the lot's listing. Returns its id; the caller records it on the lot in the same transaction. */
  async createForGroupLotInTx(tx: TxContext, tenantId: string, input: {
    groupLotId: string; sellerUserId: string; productId: string; categoryId: string; title: string; description: string | null;
    quantity: string; unitCode: string; pricePerUnitMinor: bigint; currencyCode: string; createdBy: string;
  }): Promise<{ id: string }> {
    await this.quota.assertWithinLimit(tenantId, QUOTA_METRIC);
    await this.assertSellerNotSuspendedTx(tx, tenantId, input.sellerUserId);
    const qty = Number(input.quantity);
    const listing = Listing.create({
      id: uuidv7(), tenantId, sellerUserId: input.sellerUserId, productId: input.productId, categoryId: input.categoryId,
      title: input.title, description: input.description, quantityTotal: qty, minOrderQty: qty, unitCode: input.unitCode,
      priceMinor: input.pricePerUnitMinor, currencyCode: input.currencyCode, organicClaim: 'none', saleType: 'group_lot',
      pincode: null, regionId: null, lat: null, lng: null, visibility: 'tenant', aiExtracted: false, publishAt: null,
      publishedAt: null, expiresAt: null, createdBy: input.createdBy === input.sellerUserId ? null : input.createdBy, harvestDate: null,
    });
    listing.publish();
    await this.repo.insert(tx, listing);
    await this.repo.setGroupLot(tx, tenantId, listing.id, input.groupLotId);
    await this.quota.increment(tx, tenantId, QUOTA_METRIC, 1);
    await this.flushEvents(tx, tenantId, listing.id, listing.pullEvents());
    return { id: listing.id };
  }
  /** A lot cancelled while listed: its listing leaves the market (published → archived). A listing under auction is the
   *  auction's to decide — refused here (the caller names it); a sold-out one is already off the market (no-op). */
  async withdrawForGroupLotInTx(tx: TxContext, tenantId: string, id: string): Promise<'archived' | 'already_off' | 'in_auction'> {
    const listing = await this.repo.getForUpdate(tx, tenantId, id);
    if (listing.status === 'reserved_auction') return 'in_auction';
    if (listing.status !== 'published' && listing.status !== 'paused') return 'already_off';
    listing.archive();
    await this.repo.update(tx, listing);
    await this.flushEvents(tx, tenantId, id, listing.pullEvents());
    return 'archived';
  }
  // ---- PC-56 TENANT-11d (A1 / A6): MEMBER STOCK FOR A BUYER'S REQUIREMENT — READS ONLY ----------------------------------------
  // The requirements module asks through these (Law 11) and never reads the listings table itself for a decision. Neither moves
  // stock: a requirement's line and its response reserve nothing (the order an accepted response becomes is an ordinary order).
  /** The listing as it stands now, on the caller's transaction (the line's "published, available ≥ quantity" check). */
  async stockForQuoteInTx(tx: TxContext, tenantId: string, id: string): Promise<{ id: string; sellerUserId: string; status: string; quantityAvailable: string; unitCode: string; priceMinor: bigint; productId: string; categoryId: string; title: string } | null> {
    const l = await this.repo.findInTx(tx, tenantId, id);
    if (!l) return null;
    const p = l.toProps();
    return { id: p.id, sellerUserId: p.sellerUserId, status: p.status, quantityAvailable: String(p.quantityAvailable), unitCode: p.unitCode, priceMinor: p.priceMinor,
      productId: p.productId, categoryId: p.categoryId, title: p.title };
  }
  /** A6 — the rule-based member-stock match (see ListingRepository.memberStock). */
  async memberStockForRequirement(tenantId: string, m: { productId: string | null; categoryId: string | null; unitCode: string; excludeSellerId: string; deliveryPincode: string | null; limit: number }) {
    return this.repo.memberStock(tenantId, m);
  }
  /** Drop the cached copy after the caller's commit. */
  async invalidate(tenantId: string, id: string): Promise<void> { await this.cache.del(cacheKey(tenantId, id)); }

  /**
   * PC-56 STORE-2b — WHAT BUYING THESE LOTS DEPENDS ON, for the orders module (cart add / update / read, the checkout preview, placement): the
   * seller's suspension, the national licence lock, the banned region holding `deliveryRegionId` (when given), the organisation and the
   * district. Never cached (a suspension or a new rule bites at once) and never degraded: a failed read fails the buy. Ids of another
   * organisation (or gone) are absent from the map. A hand-built service without the read model (the older hand-wired specs) answers
   * null = "not wired" — the caller then applies no fact-based refusal (Nest always injects it, so production never sees null).
   */
  async purchaseFacts(tenantId: string, ids: readonly string[], deliveryRegionId?: string | null): Promise<Map<string, ListingPurchaseFacts> | null> {
    if (!this.purchase) return null;
    return this.purchase.forListings(tenantId, ids, deliveryRegionId ?? null);
  }

  /** READ — single listing, cache-aside off a replica. INTERNAL (no visibility gate). */
  async getById(tenantId: string, id: string) {
    return this.cache.wrap(cacheKey(tenantId, id), 300, async () => {
      const l = await this.repo.findById(tenantId, id);
      return l ? l.toProps() : null;
    });
  }

  /**
   * PUBLIC detail read. SECURITY: a non-owner may only see a PUBLISHED + publicly-visible
   * listing. Drafts/hidden/paused/rejected are 404 to non-owners (not 403) so a competitor
   * cannot scrape unpublished inventory/pricing by guessing ids (UUIDv7 is time-ordered).
   * The owner and moderators may view their own/any listing.
   */
  async getPublicById(tenantId: string, id: string, viewer: ListingActor) {
    const l = await this.getById(tenantId, id);
    if (!l) throw new ListingNotFoundError(id);
    const publiclyVisible = l.status === 'published' && (l.visibility === 'public' || l.visibility === 'cross_tenant');
    const isOwnerOrAdmin = viewer.canModerate || l.sellerUserId === viewer.userId;
    if (!publiclyVisible && !isOwnerOrAdmin) throw new ListingNotFoundError(id);
    if (!isOwnerOrAdmin) {
      // PC-56 STORE-2a · B4: the storefront's kill-switch (503 STOREFRONT_BROWSE_OFF) — checked AFTER visibility, so a draft id still 404s
      // the same way whether browsing is on or off (no enumeration through the switch).
      if (this.browseGate) await this.browseGate.assertOpen();
      // PC-56 STORE-2a · B2 (survey F-15 / B10): a SUSPENDED seller's lot is not public — the feed hid it, the direct URL did not. The same
      // predicate as every public path; a failure to read it fails the request (never shows the lot).
      if (this.publicFacts && await this.publicFacts.sellerSuspended(tenantId, id)) throw new ListingNotFoundError(id);
      // PC-56 HOTFIX-4 · A6 (survey F-7): an ALLOW-LIST, never the entity's props with some deleted. TENANT-2b deleted five QC keys and
      // spread the rest — the farm's lat/lng, pincode, region uuid, tenantId, version, aiExtracted and the seller's user id all reached
      // anonymous callers. Now a key reaches a buyer only because domain/listing-public.view.ts names it; the seller is the ORGANISATION (D3).
      const facts = this.publicFacts ? await this.publicFacts.forListing(tenantId, id) : NO_PUBLIC_FACTS;
      return toPublicListing(l, facts);
    }
    return l;
  }

  /** Audit when a moderator (admin) acts on a listing they don't own — governance trail. */
  private async auditOverride(tx: TxContext, tenantId: string, actor: ListingActor, listing: Listing, action: string): Promise<void> {
    if (actor.canModerate && listing.sellerUserId !== actor.userId) {
      await this.audit.write(tx, { tenantId, actorUserId: actor.userId, action, entityType: 'listing', entityId: listing.id, reason: 'moderator override', newValue: { seller: listing.sellerUserId } });
    }
  }

  /** Authorization: the seller owns it, OR the caller may moderate (admin). Else 403. */
  /**
   * **A SUSPENDED SELLER MAY NOT ADD OR RE-EXPOSE SUPPLY (PC-56 TENANT-1b-2).**
   *
   * W154 promises that suspension "pauses listings", and the read side (six public paths, one shared predicate) hides
   * what is already live. This is the other half: without it, a suspended member could keep publishing into a market
   * that hides each new listing, which would look to them like the platform silently swallowing their work.
   *
   * They can still EDIT and still SEE their own catalogue. The refusal is on exposure, not on their own records.
   */
  private async assertSellerNotSuspendedTx(tx: TxContext, tenantId: string, sellerUserId: string): Promise<void> {
    const r = await tx.query<{ suspended: boolean }>(
      `SELECT ${memberSuspendedSql('$2', '$1')} AS suspended`, [sellerUserId, tenantId]);
    if (r.rows[0]?.suspended === true) {
      this.metrics.inc('listing.refused_seller_suspended', { tenant: tenantId });
      throw new ForbiddenError('this member is suspended in this organisation and cannot list', { reason: 'seller_suspended' });
    }
  }

  // ---- PC-56 TENANT-2a · the QC verbs (W126/W127) — pending_approval gains its writers after 133 migrations.

  /** SUBMIT FOR QC — the seller (or a moderator) sends a draft to review; the waiting clock W126 measures
   *  starts HERE. Suspension is not checked at submit (nothing reaches buyers yet) — it is checked where it
   *  bites, at approve, against the SELLER (a reviewer approving a suspended member's lot hits the same wall
   *  as publish). */
  async submitForQc(tenantId: string, actor: ListingActor, id: string): Promise<void> {
    await timed(this.metrics, 'listing.qc_submit', { tenant: tenantId }, async () => {
      await this.uow.run(tenantId, async (tx) => {
        const listing = await this.repo.getForUpdate(tx, tenantId, id);
        this.assertCanMutate(listing, actor);
        listing.submitForQc();
        await this.repo.update(tx, listing);
        await this.flushEvents(tx, tenantId, id, listing.pullEvents());
        await this.auditOverride(tx, tenantId, actor, listing, 'listing.qc_submitted');
      }, { userId: actor.userId });
      await this.cache.del(cacheKey(tenantId, id));
    });
  }

  /** QC APPROVE — publishes immediately (W127: "publishes immediately; buyers with alerts are notified" rides
   *  the listing.published outbox event). Reviewer ≠ seller and ≠ staff creator, asserted in the DOMAIN with its
   *  own codes and backstopped by 0138's CHECK. The controller requires `listing.approve` — the permission that
   *  had been granted since 0004 with nothing checking it. */
  async qcApprove(tenantId: string, reviewer: { userId: string }, id: string): Promise<void> {
    await timed(this.metrics, 'listing.qc_approve', { tenant: tenantId }, async () => {
      await this.uow.run(tenantId, async (tx) => {
        const listing = await this.repo.getForUpdate(tx, tenantId, id);
        await this.assertSellerNotSuspendedTx(tx, tenantId, listing.sellerUserId);
        listing.approveQc(reviewer.userId);
        await this.repo.update(tx, listing);
        await this.flushEvents(tx, tenantId, id, listing.pullEvents());
        await this.audit.write(tx, { tenantId, actorUserId: reviewer.userId, action: 'listing.qc_approved', entityType: 'listing', entityId: id, oldValue: { status: 'pending_approval' }, newValue: { status: 'published' } });
      }, { userId: reviewer.userId });
      await this.cache.del(cacheKey(tenantId, id));
    });
  }

  /** QC REJECT — the reason is mandatory AND from the closed lookup vocabulary (Law 6: reasons are rows, not
   *  code). Validated inside the same tx; an unknown code names the vocabulary and decides NOTHING. The member
   *  is notified via the listing.qc_rejected outbox event, reason included — a rejection always teaches. */
  async qcReject(tenantId: string, reviewer: { userId: string }, id: string, reasonCode: string): Promise<void> {
    await timed(this.metrics, 'listing.qc_reject', { tenant: tenantId }, async () => {
      await this.uow.run(tenantId, async (tx) => {
        const known = await tx.query<{ code: string }>(
          `SELECT code FROM lookup_values WHERE type_code = 'listing_reject_reason' AND is_active
            AND (tenant_id IS NULL OR tenant_id = $1) ORDER BY sort_order, code`, [tenantId]);
        const codes = known.rows.map((x) => x.code);
        if (!codes.includes(reasonCode)) throw new UnknownRejectReasonError(reasonCode, codes);
        const listing = await this.repo.getForUpdate(tx, tenantId, id);
        listing.rejectQc(reviewer.userId, reasonCode);
        await this.repo.update(tx, listing);
        await this.flushEvents(tx, tenantId, id, listing.pullEvents());
        await this.audit.write(tx, { tenantId, actorUserId: reviewer.userId, action: 'listing.qc_rejected', entityType: 'listing', entityId: id, oldValue: { status: 'pending_approval' }, newValue: { status: 'rejected', reason: reasonCode } });
      }, { userId: reviewer.userId });
      await this.cache.del(cacheKey(tenantId, id));
    });
  }

  /** PAUSE — the seller's own hand on their own sale (distinct from the platform's `held`, by design — see
   *  listing.state.ts). W123/W124's Pause finally gets its route; the state machine validates published→paused. */
  async pause(tenantId: string, actor: ListingActor, id: string): Promise<void> {
    await timed(this.metrics, 'listing.pause', { tenant: tenantId }, async () => {
      await this.uow.run(tenantId, async (tx) => {
        const listing = await this.repo.getForUpdate(tx, tenantId, id);
        this.assertCanMutate(listing, actor);
        listing.pause();
        await this.repo.update(tx, listing);
        await this.flushEvents(tx, tenantId, id, listing.pullEvents());
        await this.auditOverride(tx, tenantId, actor, listing, 'listing.paused');
      }, { userId: actor.userId });
      await this.cache.del(cacheKey(tenantId, id));
    });
  }

  private assertCanMutate(listing: Listing, actor: ListingActor): void {
    if (actor.canModerate) return;
    if (listing.sellerUserId !== actor.userId) {
      throw new ForbiddenError('You can only modify your own listings',
        { listingId: listing.id });
    }
  }
  private assertVersion(listing: Listing, expected: number): void {
    if (listing.version !== expected) throw new ListingConcurrencyError(listing.id);
  }
}

function toAttrValue(a: any): AttrValue {
  switch (a.kind) {
    case 'text': return { kind: 'text', text: a.text };
    case 'number': return { kind: 'number', number: a.number };
    case 'bool': return { kind: 'bool', bool: a.bool };
    case 'date': return { kind: 'date', date: a.date };
    case 'option': return { kind: 'option', optionId: a.optionId };
    default: throw new Error('UNKNOWN_ATTR_KIND');
  }
}
