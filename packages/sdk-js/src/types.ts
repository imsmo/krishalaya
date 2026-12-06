// @krishalaya/sdk-js · response types mirroring the API read-models. MONEY IS ALWAYS A STRING of bigint minor
// units (Law 2) — never a JS number, so a large balance/price never loses precision in a browser.
export interface Page<T> {
  items: T[]; nextCursor: string | null; total?: number | null;
  /** PC-56 STORE-1b: the cap behind `total` on the public listing feed — `total > totalCap` means "more than totalCap" ("1,000+"). */
  totalCap?: number | null;
  /** PC-56 STORE-1b: the tenant's published MEMBERS-ONLY listings (left off the public feed); null where the read does not say. */
  membersOnlyCount?: number | null;
}

// --- lookups / taxonomy (P1-9) — reference data for rendering pickers/facets with REAL names. ---
/** A global taxonomy node (category tree). `defaultName` is the canonical label; server-side reads of name-resolved
 * surfaces may localize elsewhere. `path` (ltree) + `depth` give the tree shape. */
export interface CategoryNode {
  id: string; parentId: string | null; code: string; defaultName: string; path: string; depth: number;
  commerceKind: string; requiresLicense: boolean; requiresCertificate: boolean; minAge: number | null;
  isActive: boolean; sortOrder: number;
}
/** One option for a dropdown/select attribute (e.g. a "Variety" value). */
export interface AttributeOption { id: string; attributeId: string; code: string; defaultName: string; sortOrder: number; isActive: boolean; }
/** An attribute definition bound to a category, with its options + per-binding flags (filterable/card/required). */
export interface AttributeDef {
  id: string; code: string; defaultName: string; dataType: string; unitCode: string | null;
  required: boolean; showInFilters: boolean; showOnCard: boolean; options: AttributeOption[];
  [k: string]: unknown;
}
/** A controlled-vocabulary value (e.g. a doc_type), LOCALE-RESOLVED server-side: `name` is in the caller's language
 * when a translation exists, else the canonical default. */
export interface LookupValue { id: string; code: string; name: string; sortOrder: number; meta: Record<string, unknown>; }
/** An admin-region node (state→district→…), LOCALE-RESOLVED `name`. `lat`/`lng` are the centroid when known. */
export interface RegionNode { id: string; code: string | null; level: number; parentId: string | null; name: string; lat: number | null; lng: number | null; }

/** DEV-26/Q20: a tenant's public white-label branding for the active request's tenant context (resolved via
 *  `X-Tenant-Slug`, same as `categories()`/listings browse). `null` when no tenant context resolved OR the
 *  tenant hasn't configured a logo — `logoUrl: null` is a real absence, never a fabricated value (Law 12); the
 *  caller applies LOGO-4's own fallback (name-block / initial-tile), never the platform's own mark. */
export interface TenantBranding {
  displayName: string; logoUrl: string | null;
  /** PC-56 TENANT-13d: the PUBLISHED white-label brand, or null when the tenant has never published (the platform brand with its name). */
  brand?: PublishedBrand | null;
}
/** PC-56 TENANT-13d (A5): what a storefront renders — the published version only, never a draft. */
export interface PublishedBrand {
  version: number; displayName: string; appShortName: string;
  /** API path (prefix your API origin): version-pinned, content-type locked */
  logoPath: string; logoMime: 'image/png' | 'image/svg+xml';
  colours: { primary: string; accent: string; ink: string; surface: string };
  /** hidden only when the tenant chose it AND its plan includes white_label_unbranded right now; trust surfaces keep the mark regardless */
  poweredByHidden: boolean;
  publishedAt: string;
}

/** The OWNER view's row (`browse({ mine: true })`) and the legacy detail type mobile still compiles against.
 *  @deprecated as the PUBLIC feed's row — PC-56 STORE-2a (HOTFIX-4 Q3, decided as engineering): the public feed NO LONGER SENDS
 *  `sellerUserId` or `regionId` (a buyer sees the ORGANISATION and a district name — `PublicListingCard`, read with `listings.search`).
 *  The two keys stay NON-optional here only so the mobile app (another panel, tsc baseline 89) compiles until its own adaptation wave; on a
 *  public `browse()` they are ABSENT at runtime. Named in the STORE-2a report §6/§8. */
export interface ListingCard {
  id: string; title: string; priceMinor: string; currencyCode: string; unitCode: string;
  quantityAvailable: number; organicClaim: boolean; saleType: string; regionId: string | null;
  sellerUserId: string; boosted: boolean;
  /** Present on owner/detail reads (optimistic-concurrency token for price edits). */
  version?: number;
  status?: string;
  /** Detail-read (GET listings/:id) NON-PII public links. `null` = none for this listing; `undefined` on list reads.
   *  qrToken → /trace/:qrToken provenance page; auctionId/status/endsAt → the live auction. */
  qrToken?: string | null;
  auctionId?: string | null;
  auctionStatus?: string | null;
  auctionEndsAt?: string | null;
  /** Owner/moderator reads (`getOwn`). PC-56 HOTFIX-4 (survey C-1): the PUBLIC detail read (`get`) is NOT this shape — it is the
   *  allow-listed `PublicListingDetail` below (the old comment claimed these were "stripped" while every other prop, lat/lng included, was
   *  spread to anonymous callers). This card is the browse FEED's row and the owner's own record. */
  expiresAt?: string | null;
  publishedAt?: string | null;
  harvestDate?: string | null;
  qcSubmittedAt?: string | null;
  rejectReason?: string | null;
  createdBy?: string | null;
}
/** PC-56 HOTFIX-4 · A6 (survey F-7, founder D3) — what ANY non-owner reads from `GET /v1/listings/:id`: an ALLOW-LIST. The seller is the
 *  ORGANISATION (slug + display name); the place is a district NAME. There is deliberately no lat/lng, pincode, region id, tenant id,
 *  version, AI flag or seller user id on this type — the API never sends them to a buyer, and a view built from it cannot print them. */
export interface PublicListingDetail {
  id: string; title: string; description: string | null; categoryId: string; productId: string;
  /** PC-56 STORE-2a (founder D2): the CONFIRMED grade's name only (null when no person confirmed one) — same as `gradeConfirmed.name` */
  grade: string | null; unitCode: string;
  /** bigint minor units as a STRING + its currency (Law 2) */
  priceMinor: string; currencyCode: string;
  quantityAvailable: number; minOrderQty: number; harvestDate: string | null;
  /** PC-56 STORE-2a: the lot's size ("Available 34 of 40") */
  quantityTotal: number;
  /** PC-56 STORE-5b · D1 (founder Q7): the PUBLIC claim — `certified` only while a verified organic certificate covers the lot,
   *  `self_declared` for a certified claim without one ("organic (self-declared)"), `natural`, or `none` */
  organicClaim: 'none' | 'natural' | 'certified' | 'self_declared' | null; organic: boolean;
  saleType: string; status: string;
  district: string | null;
  organisation: { slug: string; name: string } | null;
  publishedAt: string | null;
  /** PC-56 STORE-2a (founder D2): the grade a PERSON confirmed and whose staff graded it; null otherwise. Never an AI suggestion. */
  gradeConfirmed: { name: string; gradedBy: string | null } | null;
  /** PC-56 STORE-2a (B30): the lot's measured attributes */
  attributes: PublicLotAttribute[];
  /** NON-PII public links (trace QR token, the auction) — `null` = none. */
  qrToken: string | null; auctionId: string | null; auctionStatus: string | null; auctionEndsAt: string | null;
}
/** PC-56 STORE-2a (B30) — one measured attribute of a lot: master-data name, the DB's text of the value, its unit. */
export interface PublicLotAttribute { code: string; name: string; kind: 'text' | 'number' | 'bool' | 'date' | 'option'; value: string; unit: string | null }
/** PC-56 STORE-2a — the PUBLIC feed's row (`listings.search`): the ORGANISATION sells it, the place is a district name, the grade is the
 *  CONFIRMED one, the lock says whether a licence is required to buy. No seller user id, no region uuid, no coordinates. */
export interface PublicListingCard {
  id: string; title: string; priceMinor: string; currencyCode: string; unitCode: string; quantityAvailable: number;
  /** either organic claim (legacy boolean) — `organic` is the split. PC-56 STORE-5b · D1: `certified` only while a certificate covers the lot;
   *  `self_declared` = a certified claim without one */
  organicClaim: boolean; organic: 'certified' | 'self_declared' | 'natural' | null;
  saleType: string; status: string; boosted: boolean;
  grade: string | null; district: string | null;
  organisation: { slug: string; name: string } | null;
  licenceRequired: boolean;
}
/** PC-56 STORE-2a — one facet value under the active filters. */
export interface FacetValue { id: string; name: string; count: number }
export interface ListingFacets {
  grade: FacetValue[]; ungraded: number;
  /** PC-56 STORE-5b: `certified` counts COVERED lots; `selfDeclared` the certified claims without a covering certificate */
  organic: { certified: number; selfDeclared?: number; natural: number; none: number };
  district: FacetValue[];
  /** the sale types present under the filters (`id` = the sale type) */
  saleType: Array<{ id: string; count: number }>;
}
/** PC-56 STORE-2a — a page of the public feed: `total` is the count UNDER THE FILTERS, capped (`total > totalCap` = "cap+"); `facets` are
 *  null when the count is above the cap (withheld, never sampled). */
export interface ListingSearchPage extends Page<PublicListingCard> { facets: ListingFacets | null }
export interface ListingSearchQuery {
  q?: string;
  /** a category id whose whole subtree is browsed */
  category?: string;
  /** an admin-region id whose subtree is browsed */
  district?: string;
  /** a grade option id, or 'none' (no confirmed grade) */
  grade?: string;
  organic?: 'certified' | 'natural' | 'any';
  saleType?: string; priceMinMinor?: string; priceMaxMinor?: string;
  sort?: 'newest' | 'price_asc' | 'price_desc'; cursor?: string; limit?: number;
}
/** PC-56 STORE-2a (B16) — a lot no longer on sale: why, and what it was. NO price, NO quantity. */
export interface ListingTombstone {
  id: string; tombstone: true; status: 'sold_out' | 'paused' | 'expired' | 'withdrawn'; title: string;
  organisation: { slug: string; name: string } | null; category: { id: string; name: string } | null;
}
/** PC-56 STORE-2a (B5 / B13 public half) — the regulated marker of a lot's product. Shown, never used to hide; enforcement is STORE-2b. */
export interface RegulatedMarker { licenceRequired: boolean; licenceRequiredIn: string[]; bannedRegions: string[]; safetyLabel: string | null }
/** PC-56 STORE-2a (B6) — the ORGANISATION's seller page (canon W280 collapsed to the organisation). `reviews` null = the reviews flag is OFF. */
export interface OrganisationPage {
  profile: { displayName: string; legalName: string; verified: boolean; sinceYear: number; district: string | null; memberFarmers: number; currencyCode: string };
  listingCount: number; listingCountCap: number;
  reviews: { avg: number; count: number; capped: boolean; cap: number } | null;
}
export interface ListingQuery {
  q?: string; categoryId?: string; regionId?: string; saleType?: string; organic?: boolean;
  priceMinMinor?: string; priceMaxMinor?: string; sort?: 'newest' | 'price_asc' | 'price_desc'; cursor?: string; limit?: number;
  /** Owner view ("my listings"): the caller's own listings across every status (drafts/paused/etc), not just the
   *  public `published` feed. Requires an authenticated caller — the API 401s a `mine: true` call with no bearer
   *  token even though GET /listings is otherwise a public/anonymous route. */
  mine?: boolean;
}
export interface ProductCard { id: string; name: string; categoryId: string; defaultUnit: string; brandId: string | null; gstRatePct: number | null; isPerishable: boolean; isPlatform: boolean; }

/** A selectable paid-boost tier (price + days are server truth, from the seeded lookup meta). Money minor-unit string. */
export interface BoostTier { id: string; code: string; name: string; priceMinor: string; days: number; }
/** Result of paying for a boost from the wallet (server-resolved price; boost recorded immediately). */
export interface BoostWalletPayResult { ok: boolean; boostId: string; endsAt: string; priceMinor: string; days: number; txnId: string; }
/** One day's counted views (UTC day, YYYY-MM-DD). */
export interface ViewsByDayPoint { day: string; views: number }

/** A seller's own-listing engagement analytics. Real metrics only (no fabricated impression/view count). */
export interface ListingAnalytics {
  listingId: string; status: string; publishedAt: string | null;
  offers: number; priceChanges: number; boostsPurchased: number;
  /** Real per-impression view count (P1-15), fed by the event pipeline; 0 until the first view lands. */
  views: number; lastViewedAt: string | null;
  /** Real saved/watchlist count for this listing (mid-funnel demand signal); 0 until the first save. */
  savedCount: number;
  /** Real per-UTC-day view buckets, trailing 7 days (listing_view_daily); empty until the first view, gaps
   *  omitted (the client fills missing days with 0). Never fabricated. */
  viewsByDay: ViewsByDayPoint[];
  activeBoost: { endsAt: string } | null;
}

/** One buyer-inquiry thread on the seller's own listing (KV-BL-031, screen 112). Owner-only; keyset-paginated. */
export interface ListingInquiry {
  conversationId: string; buyerUserId: string | null; lastMessagePreview: string | null; unreadCount: number;
}

/** A document (lab report / certification / other) linked to a listing to raise its trust badge (KV-BL-031).
 *  verifiedAt stays null until an ops verification flow (out of scope here) sets it. */
export interface ListingTrustDocument {
  id: string; listingId: string; mediaAssetId: string; docType: 'lab_report' | 'certification' | 'other'; verifiedAt: string | null;
}

// --- buyer favourites (module: buyer) ---
export type SavedEntityType = 'listing' | 'product' | 'seller' | 'worker' | 'course' | 'tip';
/** A buyer's saved item (polymorphic favourite). */
export interface SavedItem { id: string; entityType: SavedEntityType; entityId: string; createdAt: string; }
/** A buyer's saved search (re-runnable filter set). */
export interface SavedSearch { id: string; name: string; query: Record<string, unknown>; notifyNewMatches: boolean; createdAt: string; }

// --- public seller profile + listing gallery (discovery) ---
/** Public seller storefront. PC-56 HOTFIX-4 · A7 (survey F-8, founder D3 "organisation only, everywhere"): a MEMBER SELLER of the context
 *  organisation only (404 otherwise), named as the ORGANISATION — no person's name, no join date, no region id. */
export interface SellerPublicProfile {
  sellerId: string;
  organisation: { slug: string; name: string; district: string | null };
  rating: { count: number; avgStars: number }; listingsActive: number;
  /** @deprecated HOTFIX-4 (D3): NEVER SENT — the API names the organisation, not the person. Optional only so the mobile app (tsc baseline
   *  89) keeps compiling until its D3 wave; it reads `undefined` and already falls back to its generic label. */
  displayName?: string | null;
  /** @deprecated HOTFIX-4 (D3): never sent (no "since" date on a buyer surface). */
  memberSince?: string | null;
  /** @deprecated HOTFIX-4 (D3): never sent (no region id; the organisation's district name is in `organisation`). */
  regionId?: string | null;
}
/** One signed gallery image for a public listing (short-lived presigned GET url). */
export interface GalleryItem { mediaId: string; url: string; sortOrder: number; }

/** Public farm-to-fork provenance (from the SECURITY DEFINER trace_scan projection — NON-PII). */
/** PC-56 HOTFIX-7 · B10 / B25 — the PUBLIC trace (v2, `trace_scan_v2`): the ORGANISATION that recorded it (never a person), when the lot was
 *  opened, whether it is anchored, and each journey step with its ALLOW-LISTED meta (per step; a phone, a coordinate or a free note is never
 *  published). No uuid at all: `listingId`, `declaredInputs` and `certificateIds` are gone (5b decides a vocabulary). A lot of an organisation
 *  that is not live answers 404 TRACE_SCAN_NOT_FOUND; an organisation that has not published traceability answers 404 TRACE_NOT_PUBLISHED. */
export interface TraceProvenance {
  qrToken: string;
  /** PC-56 STORE-5b: + `slug` (a store's chrome checks the lot is its own organisation's) */
  organisation: { displayName: string; slug?: string };
  createdAt: string;
  /** PC-56 STORE-5b · D4: the product line ("<title> · <quantity> <unit> lot") and the place (village + district NAMES) — null when not recorded */
  product?: { title: string; quantity: number | null; unit: string | null } | null;
  place?: { village: string | null; district: string | null } | null;
  /** PC-56 STORE-5b · B11: every event's number, hash and hash version (1 = before 0219, not recomputable; 2 = canonical) */
  events: Array<{ no?: number; eventCode: string; meta: Record<string, string | number>; at: string; eventHash?: string | null; hashVersion?: number }>;
  /** PC-56 STORE-5b · D1: the lot's certificates (the EFFECTIVE status) — the certificate page reads one by id */
  certificates?: Array<{ id: string; typeCode: string; status: CertificateStatus; validUntil: string | null }>;
  /** PC-56 STORE-5b · D3: the platform's daily SEAL of the chain head — `matchesHead` = it stamps the head as it stands (a platform seal, never
   *  a public ledger) */
  anchor?: { value: string | null; anchoredAt: string | null; anchoredEventCount: number | null; matchesHead: boolean };
  sealed?: boolean;
  /** @deprecated HOTFIX-7's boolean — STORE-5b answers `anchor` / `sealed` instead (absent from v3 answers) */
  anchored?: boolean;
}
/** PC-56 STORE-5b · B11 — W304: the server's recompute of the chain. */
export interface TraceVerification {
  qrToken: string; organisation: { displayName: string; slug: string };
  events: Array<{ no: number; eventCode: string; at: string; hashVersion: number; eventHash: string | null; prevHash: string | null; recomputed: 'ok' | 'mismatch' | 'unverifiable_v1' }>;
  chain: 'ok' | 'broken_at'; brokenAt: number | null; v1Count: number;
  anchor: { value: string | null; anchoredAt: string | null; anchoredEventCount: number | null; matchesHead: boolean };
  formula: 'v2';
}
/** PC-56 STORE-5b · D1 — a certificate's status as a reader should believe it (a verified certificate past validity reads `expired`). */
export type CertificateStatus = 'pending' | 'verified' | 'rejected' | 'expired';
/** PC-56 STORE-5b · D1 (founder Q7) — W305: the public certificate. "checked by <organisation> (<role>)" — the organisation's check, the
 *  verifier's ROLE code, never the person; never "platform-verified". */
export interface PublicCertificate {
  id: string; organisation: { displayName: string; slug: string };
  typeCode: string; certNo: string | null; issuingBody: string | null; validFrom: string | null; validUntil: string | null;
  status: CertificateStatus;
  subjectType: 'product' | 'farm' | 'tenant' | 'listing' | null;
  coversListing: string | null;
  checkedBy: { organisation: string; role: string | null; at: string | null } | null;
  rejectionReason: string | null;
}

export interface AuthTokens { accessToken: string; refreshToken: string; expiresInSec: number; }
/** PC-56 STORE-1a · B1/B4 — what `POST /v1/auth/otp` really answers: a code was sent, how long until a resend is accepted (the
 *  server's cooldown), and how long the code lives (the server's OTP TTL — the screen prints this, never a canon literal). `devCode`
 *  only outside production (AUTH_EXPOSE_OTP). */
export interface OtpRequestResult { sent: true; resendInSec: number; ttlSec: number; devCode?: string }
/** The channels the API's DTO names. `ivr` (voice) and `whatsapp` are REFUSED BY NAME today (409 OTP_CHANNEL_UNAVAILABLE). */
export type OtpChannel = 'sms' | 'whatsapp' | 'ivr';
/** PC-56 STORE-1a · B2 — `details` of a 401 OTP_INVALID: which of the three it was, and how many tries this code has left. */
export interface OtpInvalidDetails { reason: 'wrong' | 'expired' | 'locked'; attemptsLeft: number; retryAfterSec?: number }
/** PC-56 STORE-1a · A4 — one of the caller's sessions, as the API exposes it: a coarse device FAMILY code (never a user-agent string,
 *  never an IP, never a place), whether it is the session making the call, and when it was last active. */
export interface AuthSessionSummary {
  id: string; deviceFamily: 'android' | 'ios' | 'web' | null; current: boolean;
  lastSeenAt: string; createdAt: string; expiresAt: string; revokedAt: string | null;
}
/** PC-56 STORE-1a · A3 — the storefront's resolved LIVE tenant (anonymous; from the request's slug / host context). `countryCode` and
 *  `defaultLang` are null until a SECURITY DEFINER read exposes them (no migration in STORE-1a); `phoneDefaultCountry` is the country a
 *  bare national number is read as by the API's own normaliser. */
export interface StorefrontTenant {
  tenantId: string; slug: string | null; displayName: string;
  countryCode: string | null; defaultLang: string | null; phoneDefaultCountry: string;
}
/** PC-56 STORE-1b · D4 — a LIVE organisation's public profile (`GET /v1/storefront/profile`). No person, no PII. `verified` is the
 *  platform's own approval (the admin realm's `approved_at`); `legalName` is the only other name a column holds (no vernacular-name column
 *  exists). `logoPath` (published brand, version-pinned) wins over `logoUrl`. `currencyCode` = the organisation's country currency. */
export interface StorefrontProfile {
  displayName: string; legalName: string; verified: boolean; sinceYear: number; district: string | null; memberFarmers: number;
  logoUrl: string | null; logoPath: string | null; currencyCode: string;
}
/** PC-56 STORE-1b · D3 — the platform home's PRECOMPUTED counts; `computedAt` null = never computed (say so, never print zeros as fact). */
export interface StorefrontStats { liveListings: number; verifiedOrganisations: number; districts: number; computedAt: string | null }
/** PC-56 STORE-SWEEP-a · B3 (founder D3 / D7, migration 0223) — the platform's published facts (`GET /v1/storefront/platform-facts`). Every field
 *  is the value set in the admin realm, or null = NOT PUBLISHED YET (the page says so, per fact — never a placeholder, never a guessed mailbox). */
export interface PlatformFacts {
  legal: { entityName: string | null; registeredOffice: string | null };
  grievance: { officerName: string | null; address: string | null; email: string | null; ackHours: number | null; resolveDays: number | null };
  contact: { securityEmail: string | null; partnersEmail: string | null; pressEmail: string | null; generalEmail: string | null };
}
/** PC-56 LEGAL-1 — the four public policy pages a storefront prints (`GET /v1/storefront/policies/:slug`). */
export type PolicySlug = 'terms' | 'privacy' | 'refunds' | 'shipping';
/** PC-56 LEGAL-1 — one PUBLISHED policy page: the context store's own (`source: 'tenant'`) or the platform's (`'platform'`). `body` is markdown
 *  (rendered by the storefront's safe renderer — never as HTML). `language` = the language of `title`/`body`; `fallbackLanguage` equals it when
 *  the body is NOT in `requestedLanguage` (else null). Not published = 404 POLICY_NOT_PUBLISHED; an unknown slug = 404 POLICY_NOT_FOUND. */
export interface PolicyPage {
  slug: PolicySlug; source: 'tenant' | 'platform'; title: string; body: string;
  language: string | null; requestedLanguage: string | null; fallbackLanguage: string | null;
  version: number; publishedAt: string;
}
/** PC-56 STORE-1b · D1 — a discovery-feed card: names the ORGANISATION (never a seller, user or farmer); money = bigint minor string. */
export interface DiscoveryCard {
  listingId: string; tenantSlug: string; organisation: string; title: string; priceMinor: string; currencyCode: string; unitCode: string;
  organic: boolean; grade: string | null; district: string | null;
}
/** PC-56 STORE-1b · D1 — a verified organisation in the public directory. */
export interface OrganisationCard {
  slug: string; displayName: string; district: string | null; logoUrl: string | null; logoPath: string | null; memberFarmers: number;
}
/** PC-56 STORE-1b · B2 — the ALLOW-LISTED public flags. Keys are the flag keys verbatim (the API's allow-list loop).
 *  PC-56 STORE-1c (founder D1): `org_self_signup` — the PLATFORM switch for self-serve organisation signup — is always answered;
 *  `group_lots` is answered only when a tenant is in context (a tenant store), so it is absent on a platform page. */
export interface StorefrontFlags {
  group_lots?: boolean; org_self_signup: boolean;
  /** PC-56 HOTFIX-4 · A8 — tenant-scoped (absent with no organisation in context). `online_payments` OFF (the seed) = no Pay step: orders are
   *  placed, the seller confirms, payment happens on delivery (founder D2). */
  online_payments?: boolean; buyer_charges?: boolean; offers?: boolean; auctions?: boolean; reviews?: boolean;
  /** PC-56 STORE-2a (founder D4, 0207) — the PLATFORM kill-switch for the public catalogue; always answered (a flag-store failure reads ON).
   *  OFF = browse, search, listing, seller and inputs pages say browsing is temporarily unavailable. */
  storefront_browse?: boolean;
  /** PC-56 STORE-2b (founder D2, 0208) — the PLATFORM kill-switch for buying (cart + checkout); always answered (a flag-store failure reads ON).
   *  OFF = the cart and checkout say buying is paused on this platform for now. */
  storefront_cart?: boolean;
  /** PC-56 STORE-3a · B6 (founder D2) — tenant-scoped, fail-closed: the order page's dispute door shows only when ON (seed: OFF). */
  disputes?: boolean;
  /** PC-56 STORE-4c · B1 (founder Q12) — tenant-scoped, fail-closed: chat and calls (the headers' Messages link) only when ON (seed: OFF).
   *  A person's notifications and preferences are NOT behind it. */
  communication?: boolean;
  /** PC-56 HOTFIX-7 · B25 — tenant-scoped, fail-closed: has this organisation published farm-to-fork traces (seed: OFF)? OFF = the trace page
   *  says "not published" (the scan's TRACE_NOT_PUBLISHED), never "not found". */
  traceability?: boolean;
  /** PC-56 STORE-5b · B5 (founder D1) — tenant-scoped, fail-closed: does this organisation publish its certificates (seed: OFF)? OFF = the
   *  certificate page says "not published" (CERTIFICATE_NOT_PUBLISHED), never "not found". */
  certificates_public?: boolean;
  /** PC-56 STORE-6a (founder D4, 0221) — the PLATFORM kill-switch for the storefront's service worker; always answered (a flag-store failure
   *  reads ON). OFF = `/sw.js` serves a self-unregistering worker. Seeded ON (a named Law 10 exception: live since PC-24c). */
  storefront_pwa?: boolean;
  /** PC-56 STORE-6a (founder D2, 0221) — tenant-scoped, fail-closed: may the public pages a person opened on this organisation's store be kept on
   *  their phone (20 pages / 7 days, never signed in, no photos) and shown offline with an "as of" band (seed: OFF)? Absent with no tenant. */
  storefront_offline_reads?: boolean;
  /** PC-56 STORE-6b (founder D3 / Q8, 0222) — tenant-scoped, fail-closed: does this organisation's store show the install invitation (a bottom
   *  sheet on the second visit of a device, "Not now" honoured 30 days per device; seed: OFF)? Absent with no tenant (the platform host: OFF). */
  storefront_install_prompt?: boolean;
  /** PC-56 STORE-SWEEP-b (founder D1, B11) — tenant-scoped, fail-closed: does this organisation record deliveries here (seed: OFF)? ON = the
   *  order page's delivery section reads the buyer's journey (`orders.tracking`); OFF = "this organisation does not record deliveries here";
   *  absent (no tenant, or an older API) = the storefront says it could not read, never a guess. */
  logistics?: boolean;
}
/** PC-56 STORE-1c · D2 — one PUBLIC plan of a country. Money = bigint minor-unit STRINGS + the currency and its exponent (from the DB). */
export interface StorefrontPlan {
  code: string; name: string; monthlyMinor: string; annualMinor: string; setupFeeMinor: string; currency: string; exponent: number;
}
/** PC-56 STORE-1c · D2 — the public catalogue of one country, and the trial length the platform's signup policy states (null = not set). */
export interface StorefrontPlans { country: string; plans: StorefrontPlan[]; trialDays: number | null }
/** PC-56 HOTFIX-6 · B7 (survey STORE-4 C-4 / B18): `GET /v1/users/me` serves `fullName`, `languageCode`, `countryCode`, a MASKED `phone`
 *  (`maskPhone`) and a MASKED `email` (`a***@x.in`), `status` and the role codes — NOT `displayName` / `locale` (kept for the existing callers;
 *  the API never fills them). The new fields are optional so mobile and web-tenant compile unchanged. */
export interface UserProfile {
  id: string; displayName: string | null; roles: string[]; locale: string;
  fullName?: string | null; languageCode?: string | null; countryCode?: string | null;
  /** Masked by the server — never the full number. */ phone?: string | null; phoneVerified?: boolean;
  /** Masked by the server (`a***@x.in`). */ email?: string | null; status?: string;
}

// --- payments (module 4) — money is bigint minor-unit STRINGS (Law 2) ---
export type PaymentPurpose = 'wallet_recharge' | 'direct_order' | 'subscription' | 'boost' | 'emd' | 'course';
/** Returned by createIntent — feed gatewayOrderId into the gateway SDK (Razorpay), then poll status. */
/** PC-56 STORE-2c · B3: for an ORDER, `attempt` (1-based) and `expiresAt` (when this attempt stops being live — `platform.payment_attempt_ttl_seconds`). */
export interface PaymentIntent { paymentId: string; gatewayOrderId: string; provider: string; amountMinor: string; status: string; attempt?: number | null; expiresAt?: string | null; }
/** PC-56 STORE-2c · B3 — the buyer-facing failure vocabulary (`failureReason` is one of these CODES; the page localizes it — never the gateway's
 *  English). `chargedNothing` is true only for a failure before any debit (then "nothing was charged" may be said). */
export const PAYMENT_FAILURE_REASONS = Object.freeze(['cancelled', 'timed_out', 'declined', 'insufficient_funds', 'authentication_failed', 'limit_exceeded', 'gateway_error', 'unknown'] as const);
export type PaymentFailureReason = (typeof PAYMENT_FAILURE_REASONS)[number];
export interface PaymentSummary {
  id: string; status: string; amountMinor: string; currencyCode: string; purpose?: string; createdAt?: string; provider?: string; gatewayOrderId?: string | null;
  refundedMinor?: string; referenceType?: string | null; referenceId?: string | null;
  /** STORE-2c · B3 — present on every read (null when not failed / not an order payment). */
  failureCode?: string | null; failureReason?: PaymentFailureReason | null; chargedNothing?: boolean | null; expiresAt?: string | null; attempt?: number | null;
}
/** PC-56 STORE-3a · B3 (survey B11) — what happened to the money of an order's captured payment, as its buyer may read it:
 *  `none` (nothing captured, or the capture stands) · `initiated` (the refund to source was booked and asked of the provider) · `refunded` ·
 *  `partial`. Instants are null when not recorded (a refund made before 0210). `gatewayRefundId` is the provider's reference (`rfnd_…`) the buyer
 *  may quote to their bank — present once the source confirmed it; null for a wallet refund. */
export interface OrderRefund {
  state: 'none' | 'initiated' | 'refunded' | 'partial'; amountMinor: string; currencyCode: string | null;
  initiatedAt: string | null; completedAt: string | null; gatewayRefundId: string | null;
}
/** PC-56 STORE-2c · B3 / C5 — an order's attempts as its buyer sees them; `nextAttempt` is the number the storefront's next key carries.
 *  STORE-3a · B3: + `refund` (optional in the TYPE only — the API sends it on every read since STORE-3a). */
export interface OrderPaymentAttempts { latest: PaymentSummary | null; attempts: number; nextAttempt: number; liveAttempt: boolean; ttlSeconds: number | null; refund?: OrderRefund; }
/** A GST trade invoice for an order (totals minor-unit strings; tax split in taxBreakup). NON-PII. */
export interface InvoiceSummary { id: string; invoiceNo: string; orderId: string; sellerGstin: string | null; buyerGstin: string | null; totalMinor: string; taxBreakup: Record<string, unknown>; pdfMediaId: string | null; createdAt: string; }
/** A short-lived presigned PDF download URL for an invoice. */
export interface InvoiceDownload { invoiceNo: string; url: string; expiresInSec: number; }
// failureReason/failureReasonLocalized (KV-BL-023, 03_API_CONTRACT_DELTA.md §payouts): both null unless status
// is 'failed'/'reversed'. failureReason is the raw provider text (kept, additive); failureReasonLocalized is the
// stable, locale-resolved label (payout_failure_reason lookup_values, via mapProviderFailureCode() server-side).
export interface PayoutSummary { id: string; status: string; amountMinor: string; currencyCode: string; purpose?: string; createdAt?: string; failureReason?: string | null; failureReasonLocalized?: string | null;
  /** PC-56 FOLLOW-22 N-2: the word to SHOW (render this, not `status`). `not_paid` = a loan / co-op payout that failed with no wallet leg;
   *  `reversed` only for a member's withdrawal, whose money went back to the wallet. Optional: an older server omits it. */
  displayStatus?: string; moneyReturned?: boolean; }
/** Reconciled wallet balance (server-truth, bigint minor-unit strings). */
export interface WalletBalance { userId: string; currencyCode: string; availableMinor: string; heldMinor: string; isFrozen: boolean; }
/** One ledger entry in the caller's wallet statement. amountMinor is SIGNED (+credit / −debit). */
export interface WalletLedgerEntry { entryId: string; txnId: string; txnType: string | null; accountCode: string; amountMinor: string; balanceAfterMinor: string; currencyCode: string; referenceType: string | null; referenceId: string | null; description: string | null; createdAt: string; }
export interface BankAccount { id: string; accountKind: 'bank' | 'upi'; upiId?: string | null; accountLast4?: string | null; ifsc?: string | null; holderName?: string | null; isPrimary: boolean; }
/** A money-insights bucket: a month ('YYYY-MM') or a txn-type code, with the total (bigint minor-unit string). */
export interface InsightBucket { key: string; amountMinor: string; count: number; }
/** Aggregated earnings (credits) or spending (debits, positive magnitudes) over a bounded window.
 *  `byCrop` is present only on earnings requested with `groupBy:'crop'` — key = order product title (P0-3). */
export interface WalletInsights { fromIso: string; toIso: string; currencyCode: string; totalMinor: string; byMonth: InsightBucket[]; byType: InsightBucket[]; byCrop?: InsightBucket[]; }
/** P0-3 statement export payload: a downloadable ledger file. `content` is base64 (pdf) or utf8 (csv). */
export interface WalletStatementFile { filename: string; contentType: string; encoding: 'base64' | 'utf8'; content: string; rowCount: number; }
/** A UPI AutoPay mandate (standing instruction). vpaMasked is "ab***@psp" — never the raw VPA. No money lives here. */
export interface AutopayMandate { id: string; status: 'pending' | 'active' | 'paused' | 'cancelled' | 'expired'; purpose: string; vpaMasked: string; provider: string; maxAmountMinor: string; currencyCode: string; frequency: string; validUntil: string | null; createdAt: string; }
/** One UPI AutoPay collection attempt (P0-4). Money moved through the wallet ledger (ledgerTxnId); never holds money. */
export interface MandateExecution { id: string; mandateId: string; amountMinor: string; currencyCode: string; status: 'pending' | 'collected' | 'failed'; providerPaymentRef: string | null; ledgerTxnId: string | null; failureReason: string | null; createdAt: string; }
/** The caller's OWN saved instruments (P0-4). Nothing sensitive: masked UPI handles + bank last-4 / IFSC only. */
export interface SavedMandateInstrument { kind: 'upi_autopay'; id: string; handleMasked: string; status: string; purpose: string; maxAmountMinor: string; currencyCode: string; }
export interface SavedBankInstrument { kind: 'bank' | 'upi'; id: string; last4: string | null; ifsc: string | null; upiMasked: string | null; holderName: string | null; isPrimary: boolean; verified: boolean; }
export interface SavedInstruments { mandates: SavedMandateInstrument[]; accounts: SavedBankInstrument[]; }

// --- KYC (module 1, identity) — never carries raw doc numbers, only masked + media refs ---
export type KycStatus = 'pending' | 'verified' | 'rejected' | 'expired';
export interface KycDocument { id: string; status: KycStatus; docTypeId?: string; mediaId?: string; docNoMasked?: string | null; rejectReason?: string | null; createdAt?: string; }
/** A selectable KYC document type from the seeded 'doc_type' catalogue (id to submit + name to show). */
export interface KycDocType { id: string; code: string; name: string; }
/** PC-54 W54-1: a reviewer-queue row — the FULL submission props (userId visible to the Approve holder; doc number stays MASKED). */
export interface KycReviewItem extends KycDocument { userId: string; roleId?: string | null; issuedBy?: string | null; validFrom?: string | null; validUntil?: string | null; verifyMethod?: string | null; reviewedBy?: string | null; reviewedAt?: string | null; }

// --- PC-56 TENANT-9a · THE KYC DESK (W121, W122, W2319–W2325). Every figure is the API's live answer; refusals are codes. ---
export type KycSubjectKind = 'user' | 'organisation';
export type KycDeskAct = 'verify' | 'reject' | 'request_more' | 'reveal';
export type KycOrgTypeState = 'verified' | 'pending' | 'rejected' | 'expired' | 'missing';
export interface KycOrgLine { docTypeCode: string; isRequired: boolean; state: KycOrgTypeState; documentId: string | null; validUntil: string | null; docTypeName: string | null; docNoMasked: string | null; daysLeft: number | null; renewalPendingId: string | null }
export interface KycDeskOverview {
  today: string; countryCode: string | null;
  organisation: { verified: boolean; reason: 'all_required_verified' | 'no_requirement_declared' | 'required_types_missing'; missingRequired: string[]; verifiedAt: string | null; lines: KycOrgLine[];
    unlisted: Array<{ id: string; docTypeCode: string; docTypeName: string; status: string; validUntil: string | null; docNoMasked: string | null }>; documentCount: number };
  members: { people: number; fullyVerified: number; pending: number; oldestPendingDays: number | null; rejectedOpen: number; topRejectReason: string | null; expiredOpen: number; expiringSoon: number; remindersSent: number };
  /** PC-56 TENANT-SW-c (W157): median(decided_at − submitted_at) of the desk's decisions over `windowDays`; `seconds: null` = none in the window. */
  median: { seconds: number | null; decisions: number; windowDays: number };
  /** Live take-next claims right now. */
  underReview: number;
  can: { manage: boolean; review: boolean; reveal: boolean };
}
/** PC-56 TENANT-SW-c: a live take-next claim on a queue row / a record — "being reviewed by <masked>", or yours. */
export interface KycClaimView { id?: string; mine: boolean; byMasked: string | null; expiresAt: string | null }
export interface KycDeskRow {
  id: string; subjectKind: KycSubjectKind; userId: string | null; subjectName: string | null; docTypeCode: string; docTypeName: string; docNoMasked: string | null;
  status: KycStatus; lastDecision: string; reasonCode: string | null; validUntil: string | null; submittedBy: string; submittedByName: string | null; createdAt: string;
  cursorTs: string; hasMedia: boolean; scanStatus: string | null;
  /** PC-56 TENANT-SW-c: on a queue row, the live claim (masked for anyone but the holder). */
  claim?: KycClaimView | null;
}
export interface KycDeskQueueQuery { subjectKind?: KycSubjectKind; roleCode?: string; status?: KycStatus; docTypeCode?: string; expiringWithin?: number; cursor?: string; limit?: number }
export interface KycActVerdict { act: KycDeskAct; allowed: boolean; refusals: string[]; to: 'verified' | 'rejected' | null }
export interface KycDeskRecord {
  doc: KycDeskRow & { validFrom: string | null; issuedBy: string | null; verifyMethod: string | null; reviewedBy: string | null; reviewedByName: string | null; reviewedAt: string | null;
    rejectReason: string | null; supersedesId: string | null; supersededById: string | null; mediaMime: string | null; mediaBytes: string | null; roleId: string | null };
  roles: Array<{ roleCode: string; recorded: string; effective: string; evidenced: boolean }>;
  history: Array<{ act: string; fromStatus: string | null; toStatus: string; reasonCode: string | null; note: string | null; decidedBy: string | null; decidedByName: string | null; via: string; decidedAt: string }>;
  today: string; acts: KycActVerdict[]; can: { manage: boolean; review: boolean; reveal: boolean };
  /** PC-56 TENANT-SW-c (W158): the database's recusal verdict for YOU on this member — `KYC_RECUSED_ONBOARDER` / `KYC_RECUSED_DECLARED` / null. */
  recusal?: { code: 'KYC_RECUSED_DECLARED' | 'KYC_RECUSED_ONBOARDER' | null; onboarderRecorded: boolean };
  claim?: KycClaimView | null;
  /** "What unlocks on verify": the 0125 money gate, READ — per role this document type evidences, its effective KYC and the payout purposes it governs. */
  unlocks?: Array<{ roleCode: string; effective: string; purposes: string[]; unlocksOnVerify: boolean }>;
  /** "already verified … — reused": the subject's other verified, in-date documents evidencing the same roles. */
  evidenceReuse?: Array<{ documentId: string; docTypeCode: string; roles: string[]; viaProvider: boolean; verifiedAt: string | null }>;
}
/** PC-56 TENANT-SW-c · W157 "Take next" / W158 "Skip (take next)". */
export interface KycClaim { id: string; documentId: string; claimedBy: string; claimedAt: string; expiresAt: string; releasedAt: string | null; releaseKind: string | null }
export interface KycClaimResult { claim: KycClaim | null; documentId: string | null; reason: 'claimed' | 'already_holding' | 'queue_empty'; minutes: number; skipped?: string }
export type KycSkipReason = 'needs_specialist' | 'evidence_unclear' | 'language' | 'conflict_to_declare' | 'other';
export interface KycDeskCatalogue {
  docTypes: Array<{ code: string; name: string; subjectKind: KycSubjectKind; validity: 'required' | 'optional'; evidences: string[] }>;
  heldRoles: string[] | null; subjectName: string | null;
  reasons: Array<{ code: string; acts: string[]; needsNote: boolean; name: string }>;
}
export interface KycSubmitInput { subjectKind?: KycSubjectKind; userId?: string; docTypeCode?: string; roleCode?: string; mediaId?: string; docNoMasked?: string; issuedBy?: string; validFrom?: string; validUntil?: string }
export interface KycSubmitReview {
  ready: boolean; refusals: Array<{ field: string | null; code: string }>;
  fields: Array<{ name: string; entered: string | null; stored: string | null; normalised: boolean }>;
  subjectKind: KycSubjectKind | null; evidences: string[]; self: boolean;
  follows: { id: string; kind: 'renewal' | 'resubmission'; validUntil: string | null } | null;
  validity: { required: boolean; validFrom: string | null; validUntil: string | null; daysValid: number | null };
  scan: string | null; diff: Array<{ field: string; before: string | null; after: string | null }> | null;
}
export interface KycSubmitResult { id: string; status: string; evidences: string[]; follows: KycSubmitReview['follows']; roleWrites: Array<{ roleCode: string; from: string; to: string }> }
export interface KycActPreview extends KycActVerdict { document: { id: string; status: string; docTypeCode: string | null; subjectKind: string } }
export interface KycActResult { id: string; status: string; roleWrites: Array<{ roleCode: string; from: string; to: string }>; url: string | null; expiresInSec: number | null }

// --- Business KYC (buyer, P0-5). Server stores + returns MASKED GSTIN/PAN only — never the raw tax id. ---
export type BusinessType = 'proprietorship' | 'partnership' | 'pvt_ltd' | 'llp' | 'fpo' | 'cooperative' | 'trader' | 'huf' | 'other';
export interface BusinessKycStatus {
  status: 'none' | 'pending' | 'verified' | 'rejected' | 'expired';
  businessType: BusinessType | null;
  legalName: string | null;
  gstinMasked: string | null;
  panMasked: string | null;
  docMediaIds: string[];
  rejectReason: string | null;
  reviewedAt: string | null;
  submittedAt: string | null;
  /** PC-56 KYC-1c (D-8): true only when the buyer's tax invoices will carry their GSTIN — the profile is VERIFIED and the FULL GSTIN is
   *  held (a profile from before KYC-1c holds only a mask). The full GSTIN itself is never returned. Absent (an older server) ⇒ false. */
  gstinOnInvoice?: boolean;
}

// --- eKYC (Aadhaar/PAN provider verification). The server returns ONLY masked values — never the raw id. ---
/** PC-56 KYC-1b (D-6): an Aadhaar check is DigiLocker-shaped — the app opens `redirectUrl` (the vendor's consent screen); no Aadhaar
 *  number and no OTP pass through the app. The server fetches the result itself (`completeEkyc`). */
export type EkycStatus = 'pending' | 'created' | 'redirected' | 'callback_received' | 'verified' | 'failed' | 'expired';
export type EkycDocType = 'aadhaar' | 'pan' | 'gstin';
export interface EkycStartResult { id: string; docType: 'aadhaar'; status: 'redirected'; redirectUrl: string; maskedId: null; nameMatch: null; }
/** A session as the server reports it after its own fetch (or a synchronous PAN / GSTIN check): masked + last-4 only, OUR name verdict. */
export interface EkycVerifyResult { id: string; status: EkycStatus; docType: EkycDocType; maskedId: string | null; nameMatch: boolean | null; failureReason?: string | null; }
/** PC-56 KYC-1b (E-4): a bank account's payout gate, by name. */
export type BankGateReason = 'switched_off' | 'not_checked' | 'in_progress' | 'name_mismatch' | 'failed' | 'invalid' | 'rejected';
export interface BankCheckView {
  validationId: string | null;
  status: 'not_started' | 'requested' | 'created' | 'verified' | 'name_mismatch' | 'failed' | 'invalid' | 'manual_approved' | 'manual_rejected';
  gate: { verified: boolean; code: 'BANK_VERIFIED' | 'BANK_NOT_VERIFIED'; reason: BankGateReason | null };
}
/** PC-56 FOLLOW-1e (F-13) · one row of the bank-check desk's queue (`GET kyc/desk/bank-checks`): a ₹1 check whose registered name did not
 *  pass the organisation's rule, waiting for a SECOND person. It carries NO registered name and NO account number — only the last four
 *  digits, the member's KYC name and the holder name they typed. The registered name exists only in a `reveal` answer. */
export interface BankCheckDeskRow {
  validationId: string; bankAccountId: string; userId: string | null; accountLast4: string | null; kycName: string | null; holderNameTyped: string | null;
  nameMatchScore: number | null; nameRule: string | null; requestedBy: string; createdAt: string;
}
/** The bank's registered name, fetched live from the vendor for ONE reveal (audited with the reason), stored nowhere. */
export interface BankCheckReveal { registeredName: string | null; nameMatchScore: number | null }
/** Every refusal the desk can name (the API's `bankReviewRefusals`). OWN_ACCOUNT and MAKER_IS_CHECKER are the second-person rule. */
export type BankCheckRefusal = 'NO_PERMISSION' | 'NOT_A_MISMATCH' | 'OWN_ACCOUNT' | 'MAKER_IS_CHECKER' | 'NOTE_REQUIRED';
export interface EkycSessionSummary { id: string; docType: EkycDocType; flow?: 'otp' | 'digilocker' | 'sync'; maskedId: string | null; status: EkycStatus; nameMatch: boolean | null; }

// --- notifications (communication module) ---
/** An inbox notification. The rendered title/body/deepLink live in `payload` (server-rendered, localized);
 * `status` includes 'read' once acknowledged. */
export interface NotificationItem {
  id: string; eventCode: string; channel: string; status: string; languageCode?: string | null;
  payload: Record<string, unknown>; createdAt?: string; readAt?: string | null;
  // [PC-56 TENANT-8b] the inbox lists IN-APP items only (F-9); these say what the rest of the delivery log says.
  sentAt?: string | null;
  /** The row's instant to the microsecond — carry it to `ladder` / `markRead` so the lookup is exact (one partition). */
  at?: string;
  tier?: NotificationTier | null; module?: string; localDay?: string | null; localTime?: string | null; fanoutKey?: string | null;
  /** The other channels of this delivery instance, each with what its own row says. */
  alsoOn?: NotificationAlsoOn[];
  /** PC-56 STORE-4c · C2 — the words this item was SENT with (its recorded template version rendered with its own payload, in the version's
   *  language). Null when the row names no version. Absent from older servers. */
  rendered?: { title: string | null; body: string } | null;
}
export interface NotificationPreference { eventCode: string; channel: string; isEnabled: boolean; }
/** `timezone` blank → the cooperative's zone (F-22: never an `Asia/Kolkata` literal); the database refuses an unknown one. */
export interface QuietHours { starts: string; ends: string; timezone: string; }
export interface QuietHoursInput { starts: string; ends: string; timezone?: string; }

/* ================================================================================================================= */
/* PC-56 TENANT-8b · THE INBOX (W204 · W431 · W432 · W433 · W434 + the notification form / mutate chains)             */
/* ================================================================================================================= */
export type NotificationTier = 'critical' | 'important' | 'informational' | 'promotional';
export type NotificationOutcome = 'queued' | 'held' | 'released' | 'suppressed' | 'sent' | 'delivered' | 'failed' | 'read';
/** PC-56 STORE-4c (founder D2, 0215): + `no_consent` — a promotional notice to a person without a `marketing` grant (never sent). */
export type SuppressedReason = 'quiet_hours' | 'channel_off' | 'routine_collapsed' | 'opted_out' | 'no_consent';
export interface NotificationAlsoOn { channel: string; status: string; outcome: NotificationOutcome; suppressedReason: SuppressedReason | null; failureReason: string | null }
export interface InboxPage { items: NotificationItem[]; nextCursor: string | null; zone: string | null; today: string | null }
export interface InboxFilters { tiers: NotificationTier[]; modules: string[] }
export interface InboxQuery { state?: 'unread' | 'read'; tier?: string; module?: string; channel?: string; cursor?: string; limit?: number; status?: string; unreadOnly?: boolean }
export interface NotificationBell {
  /** Capped at 100 by the server — the badge reads 99+ (W432). */
  unread: number; latest: NotificationItem[];
  /** Your push / SMS / WhatsApp / IVR legs held by quiet hours right now, and the earliest release. */
  held: number; nextRelease: string | null;
  /** The release's kill-switch is fired: held rows wait (nothing is lost) until it is turned off. */
  releaseStopped: boolean; zone: string | null; today: string | null;
}
export interface LadderStep { kind: NotificationOutcome; at: string | null; reason: string | null; until?: string | null }
export interface LadderChannel { channel: string; status: string; outcome: NotificationOutcome; suppressedReason: SuppressedReason | null; failureReason: string | null; steps: LadderStep[] }
export interface NotificationLadder {
  id: string; eventCode: string; tier: NotificationTier | null; module: string; payload: Record<string, unknown>; createdAt: string;
  /** False for a row written before the delivery instance was recorded: only its own channel can be shown. */
  grouped: boolean; releaseStopped: boolean; channels: LadderChannel[];
}
export interface DeliveryHealth {
  hours: number; leftPlatform: number; delivered: number; awaitingReceipt: number; failed: number; suppressed: number; inapp: number;
  /** Sends that carry a cost — a COUNT: there is no currency column, so no ₹ sum is printed. */
  costedSends: number;
  suppressedByReason: Record<string, number>; failedByReason: Record<string, number>;
}
export interface MatrixCell { channel: string; sentOn: boolean; enabled: boolean | null; explicit: boolean }
/** `consent` — PC-56 STORE-4c (founder D2): on a PROMOTIONAL event only — the purpose it needs (`marketing`) and whether the person's latest
 *  decision is a grant. A promotional cell is OFF until the person opts in. Optional: web-tenant's W433 compiles unchanged. */
/** PC-56 NOTIFY-1c (founder D-10) · why a locked notice can never be switched off: it is about the person's own money, account security or own order. */
export const NOTICE_LOCK_CLASSES = ['money', 'security', 'own_order'] as const;
export type NoticeLockClass = (typeof NOTICE_LOCK_CLASSES)[number];
export interface MatrixEvent { code: string; defaultName: string; priority: NotificationTier; locked: boolean; cells: MatrixCell[]; consent?: { purpose: string; granted: boolean };
  /** PC-56 NOTIFY-1c · set when `locked` (null when the person may switch it off). Older servers omit it. */
  lockClass?: NoticeLockClass | null }
/** PC-56 NOTIFY-1c (founder D-11) · the one-click unsubscribe's answer (the signed link from a promotional email is the only credential). */
export interface UnsubscribeView { category: 'promotional'; unsubscribed: boolean; changed: boolean; expiresAt: string }
/** PC-56 NOTIFY-1c (founder D-12) · a tenant's own messaging sender (behind `tenant_own_sender`). */
export type TenantSenderChannel = 'email' | 'sms';
export type TenantSenderStatus = 'pending' | 'verified' | 'failed' | 'disabled';
export interface TenantSender {
  id: string; tenantId: string; channel: TenantSenderChannel; fromDomain: string | null; fromLocalPart: string | null; smsHeader: string | null;
  displayName: string; status: TenantSenderStatus; providerIdentityStatus: string | null; dkimStatus: string | null; dkimTokens: string[];
  lastCheckedAt: string | null; failureReason: string | null; verifiedAt: string | null; createdAt: string; updatedAt: string;
  disabledAt: string | null; disabledReason: string | null;
  fromAddress: string | null; dnsRecords: Array<{ type: 'CNAME'; name: string; value: string }>;
}
export interface TenantSenderList { senders: TenantSender[]; emailVerificationAvailable: boolean }
export interface TenantSenderInput { channel: TenantSenderChannel; displayName: string; fromDomain?: string; fromLocalPart?: string; smsHeader?: string }
/** PC-56 STORE-4c · B4 — `matrix({ audience: 'buyer' })` lists only the events a buyer can receive; no audience → every catalogued event. */
export type MatrixAudience = 'buyer';
export interface EffectiveQuietWindow { starts: string; ends: string; timezone: string; source: 'own' | 'tenant_default'; sanitised: boolean; requestedZone: string | null }
export interface NotificationMatrix {
  channels: string[];
  tiers: Array<{ tier: NotificationTier; events: MatrixEvent[] }>;
  counts: { events: number; locked: number; critical: number; explicit: number };
  routineRule: { decided: true; on: boolean; flag: string };
  quietHours: { effective: EffectiveQuietWindow | null; own: QuietHours | null; tenantDefault: { starts: string; ends: string } | null; tenantZone: string | null; held: string[]; neverHeld: string[] };
  language: { current: string | null; active: Array<{ code: string; nameEnglish: string; nameNative: string }>; tenantLanguages: string[] };
}
export interface QuietWindowReview extends FormReview {
  maths: { lengthMinutes: number; off: boolean; crossesMidnight: boolean; next: { start: string; end: string; current: boolean } | null; zone: string | null; zoneFromTenant: boolean };
  stored: { starts: string | null; ends: string | null; timezone: string | null };
}
export interface PreferenceReview extends FormReview { changes: Array<NotificationPreference & { before: boolean; locked: boolean }> }
export interface LanguageReview extends FormReview { tenantSpeaks: boolean }
/** The notification FORM chain's three acts (W2683–W2686) and the mutate chains' acts (W2687–W2692). */
export const NOTIFICATION_FORMS = ['window', 'preferences', 'language'] as const;
export type NotificationForm = (typeof NOTIFICATION_FORMS)[number];
export const INBOX_ACTS = ['read', 'readAll'] as const;
export type InboxAct = (typeof INBOX_ACTS)[number];

// --- orders (module 5) — money is bigint minor-unit STRINGS (Law 2) ---
/** The ORGANISATION a buyer bought from (the order's tenant) — never a person (PC-56 HOTFIX-4 D3 / HOTFIX-5 B3). */
export interface OrderOrganisation { slug: string; name: string }
/** One row in the buyer/seller order timeline (CQRS read-model).
 *  PC-56 HOTFIX-5 · B3 (survey F-7 / F-14): a BUYER's row names the `organisation` and carries no person id; `currencyCode` (Rule Zero — the
 *  minor units are in it), `paymentState` and `acceptanceDeadline` are on every row. `counterparty` (the other party's userId) is present ONLY
 *  on the SELLER's own list and the moderator's tenant-wide list — never on a buyer's. */
export interface OrderListItem {
  id: string; orderNo: string; status: string; totalMinor: string;
  // The API sends these four on EVERY row since HOTFIX-5; they are optional in the TYPE only so pre-HOTFIX-5 object literals (mobile's
  // fixtures — the 89-error tsc baseline) still compile. Read them as present.
  currencyCode?: string; paymentState?: OrderPaymentState; acceptanceDeadline?: string | null; organisation?: OrderOrganisation | null;
  /** PC-56 STORE-3a · C1: the order's source (`direct` · `auction` · `offer` · …) — an auction order's acceptance deadline is not its own. */
  source?: string;
  /** @deprecated for buyer lists — absent there (HOTFIX-5 · B3). The seller's / moderator's list still carry it. */
  counterparty?: string | null; createdAt?: string;
  /** The order's primary (first) line item — crop title + qty for the list card (screen 56). null when no items. */
  primaryItem?: { title: string; quantity: number; unitCode: string } | null;
  /** Total number of line items on the order (drives a "+N more" hint). */
  itemCount?: number;
}
/** Buyer trust summary for the seller's accept/reject decision (screen 57). Coarse, non-PII signals only. */
export interface OrderBuyerSummary { ordersAsBuyer: number; completedAsBuyer: number; businessType: string | null; }
/** A line item on an order — snake_case mirrors the order_items read row; money fields are bigint strings. */
export interface OrderItemLine {
  listing_id: string; product_id: string | null; title_snapshot: string; quantity: number; delivered_quantity: number | null;
  unit_code: string; unit_price_minor: string; line_total_minor: string; gst_rate_pct: number | null; batch_id: string | null;
}
/** PC-56 HOTFIX-4 · A1 — the ORDER's own answer to "has the buyer paid?" (never a payment vocabulary guessed by a client):
 *  none = placed with no online payment (the seller confirms; payment on delivery) · pending = awaiting the online payment ·
 *  paid = captured into escrow · refunded · cancelled · expired (the unpaid order's window ran out). */
export type OrderPaymentState = 'none' | 'pending' | 'paid' | 'refunded' | 'cancelled' | 'expired';
/** Full order detail (server-serialized). Every *Minor is a bigint string (Law 2). HOTFIX-4 · A2: the rows sum to the total —
 *  subtotal + delivery + tax − discount + platformFee + buyerCommission = total. */
export interface OrderDetail {
  id: string; orderNo: string; status: string; paymentState: OrderPaymentState; source: string; currencyCode: string;
  /** PC-56 HOTFIX-5 · B3: the seller's / moderator's view only — ABSENT from the BUYER's view (the organisation is named instead). */
  buyerUserId?: string; sellerUserId?: string;
  /** PC-56 HOTFIX-5 · B3: who sold it — the organisation (the order's tenant), never a person. */
  organisation?: OrderOrganisation | null;
  subtotalMinor: string; deliveryFeeMinor: string; discountMinor: string; taxMinor: string; commissionMinor: string;
  platformFeeMinor: string; buyerCommissionMinor: string; totalMinor: string;
  checkoutGroupId?: string | null;
  acceptanceDeadline?: string | null; qualityWindowEnds?: string | null; createdAt?: string; completedAt?: string | null;
  items: OrderItemLine[];
  /** PC-56 STORE-3a · B4 (survey B3): what the order still needs paid and the auction deposit already applied to it — the payments module's ONE
   *  rule (total − the deposit applied in escrow; '0' applied for every non-auction order). Server figures: never computed by a client.
   *  Optional in the TYPE only (mobile's 89-error baseline); the API sends both on every read. */
  amountDueMinor?: string; depositAppliedMinor?: string;
  /** PC-56 STORE-3a · B2: the CODE of the recorded cancel reason (`cancel_reason` vocabulary, 0210) — both views. */
  cancelReasonCode?: string | null;
  /** PC-56 STORE-3a · B2: the buyer's own words for `other` — the SELLER's / staff's view only (absent from the buyer's). */
  cancelNote?: string | null;
  /** PC-56 STORE-3b · B3: the offer / auction this order came from (an offer order links back to its thread). Optional in the type. */
  offerId?: string | null; auctionId?: string | null;
}
/** PC-56 STORE-3a · B1 (founder D4) — the buyer's order tabs (apps/api orders/domain/order-groups.ts). */
export const ORDER_GROUPS = Object.freeze(['all', 'active', 'attention', 'completed', 'cancelled'] as const);
export type OrderGroup = (typeof ORDER_GROUPS)[number];
/** One tab's bounded count: `capped` = more than the API's cap exist (print "cap+", never a guessed number). */
export interface OrderGroupCount { count: number; capped: boolean }
export type OrderGroupCounts = Record<OrderGroup, OrderGroupCount>;
/** PC-56 STORE-3a — the order acts' refusals, BY NAME, for a client's code → message map:
 *  CANCEL_REASON_REQUIRED · CANCEL_REASON_UNKNOWN {reasonId} · CANCEL_NOTE_REQUIRED {reasonCode} (422) · ORDER_COMPLETE_REQUIRES_ESCROW {orderId}
 *  (409 — the buyer's "received" on an order never paid into escrow; nothing moved) · ORDER_ILLEGAL_TRANSITION {from, to} (409 — it has moved
 *  forward) · ORDER_FORBIDDEN (403 — not a party) · ORDER_CONCURRENCY_CONFLICT (409 — retry with the same key). */
export const ORDER_REFUSAL_CODES = Object.freeze([
  'CANCEL_REASON_REQUIRED', 'CANCEL_REASON_UNKNOWN', 'CANCEL_NOTE_REQUIRED', 'ORDER_COMPLETE_REQUIRES_ESCROW', 'ORDER_ILLEGAL_TRANSITION', 'ORDER_FORBIDDEN',
  'ORDER_CONCURRENCY_CONFLICT',
] as const);
export type OrderRefusalCode = (typeof ORDER_REFUSAL_CODES)[number];

// --- logistics (module 5) — shipment + proof-of-delivery ---
export interface Shipment {
  id: string; orderId: string; status: string; partnerId?: string | null; vehicleId?: string | null; riderUserId?: string | null;
  awbNo?: string | null; scheduledPickupAt?: string | null; pickedUpAt?: string | null; deliveredAt?: string | null;
  podMediaId?: string | null; requiresOtp: boolean; chargeMinor?: string | null;
}

// --- order tracking (module 5) — stamped status timeline + shipment location feed (GET orders/:id/tracking) ---
/** One order-status transition with its real timestamp (per-step time). */
export interface OrderEventPoint { fromStatus: string | null; toStatus: string; at: string; note: string | null; }
/** One shipment tracking point: a status transition or a rider location ping (lat/lng when posted). */
export interface ShipmentEventPoint { status: string; at: string; lat: number | null; lng: number | null; note: string | null; }
/** PC-56 HOTFIX-9 (founder Q3): the read is VIEWER-SHAPED — a BUYER always receives `riderUserId: null`, every event `note: null` and every
 *  `lat`/`lng: null` (no person, no note, no coordinate); the seller and staff keep the full row. `riderAssigned` says a rider is assigned
 *  (never who) and `deliveryAttempts` counts failed attempts — both optional here so no older caller breaks. */
export interface TrackingShipment {
  id: string; status: string; riderUserId: string | null; awbNo: string | null;
  scheduledPickupAt: string | null; pickedUpAt: string | null; deliveredAt: string | null;
  riderAssigned?: boolean; deliveryAttempts?: number;
}
/** The order-tracking feed. No ETA field exists (the app shows ETA as "—" rather than fabricating one). */
export interface OrderTracking {
  orderId: string; status: string; createdAt: string; completedAt: string | null;
  orderEvents: OrderEventPoint[];
  shipment: TrackingShipment | null;
  shipmentEvents: ShipmentEventPoint[];
}
/** NOTIFY-1a — the buyer's delivery code (`GET orders/:id/delivery-code`; the order's own BUYER only, `logistics` flag ON, `no-store`).
 *  `deliveryCode` is a 6-digit string ONLY while the shipment is out for delivery; null otherwise. Never log it, never cache it. */
export type OrderDeliveryCodeState = 'out_for_delivery' | 'code_unavailable' | 'not_out_for_delivery' | 'no_shipment';
export interface OrderDeliveryCode { deliveryCode: string | null; state: OrderDeliveryCodeState; computedAt: string; }

// --- reviews (module 5) ---
export interface ReviewSummary { averageStars: number; count: number; }
/** One PUBLIC review (PII-free: no reviewer id / order id). Stars 1–5; optional body/sub-ratings/tags; the
 *  seller's public response if any. Dates are ISO strings. */
export interface PublicReview {
  /** PC-56 HOTFIX-7 · B5: ABSENT on the public (organisation-keyed) list — a public row carries no uuid; present on a signed-in read. */
  id?: string; stars: number; subRatings: Record<string, number>; body: string | null; tags: string[];
  isVerifiedPurchase: boolean; sellerResponse: string | null; sellerRespondedAt: string | null;
  helpfulCount: number; createdAt: string;
  /** PC-56 STORE-5a · D5 — the ONLY thing said about the reviewer: "Verified buyer" (from `isVerifiedPurchase`, which is kept). No name, no city. */
  label?: 'verified_buyer' | null;
  /** PC-56 STORE-5a · D2 — who replied: the ORGANISATION (never a person's name or id); null when there is no reply. */
  respondedBy?: 'organisation' | null;
}
/** A review as seen by a party (the reviewed seller/buyer or its author) — includes ids for management. */
/** PC-56 HOTFIX-7 · B5 — the API projects each read by the VIEWER: the author gets `orderId` + `status` (never `targetId` / `reviewerUserId`); the
 *  organisation's side (the reviewed seller, an organisation role) gets `reviewerUserId` + `orderId` + `targetId`; a stranger gets the public row
 *  (no person, no order). So every person / order field is optional. */
export interface ReviewItem extends PublicReview {
  id: string; targetType?: string;
  orderId?: string | null; reviewerUserId?: string; targetId?: string; status?: string;
  /** PC-56 STORE-5a · D3 — the server's lock instant (the author's, the organisation's and the desk's shapes); after it the edit is refused. */
  editLocksAt?: string | null;
}
/** PC-56 STORE-5a · B2 — the author's own review of one order (`reviews.mine`): + whether it is still editable (the SERVER's decision). */
export interface ReviewMine extends ReviewItem { editable: boolean; }
/** PC-56 STORE-5a · B2 — the caller's eligibility for one order: may they review it, until when, is the window open (the server's decision),
 *  did they already (their own review's id). Never the counterparty's id. */
export interface ReviewEligibility { eligible: boolean; expiresAt: string | null; windowOpen: boolean; reviewed: boolean; reviewId?: string; }
/** PC-56 STORE-5a · B2 — W3145's confirm: the SERVER's review as it will publish (nothing is written). */
export interface ReviewPreview {
  orderId: string; organisation: { name: string | null }; stars: number;
  subRatings: Array<{ code: string; label: string; stars: number }>; body: string | null;
  label: 'verified_buyer'; editLocksAt: string | null; expiresAt: string | null;
}
/** The review input (submit and preview). */
export interface ReviewInput { orderId: string; stars: number; subRatings?: Record<string, number>; body?: string; tags?: string[]; }
/** PC-56 HOTFIX-7 · B5 — the PUBLIC review reads' key: the ORGANISATION (the tenant in context). `seller` / `buyer` (a person's uuid) are
 *  refused by the API (422 REVIEW_PUBLIC_SELLER_REFUSED / REVIEW_PUBLIC_BUYER_REFUSED). */
export type PublicReviewTarget = 'organisation' | 'seller' | 'buyer';

// --- cart + checkout (module 3) — money is bigint minor-unit STRINGS (Law 2) ---
/** PC-56 STORE-2b · B1 — why a cart line cannot be bought, BY NAME (never a bare boolean). */
export type CartLineReason = 'sold_out' | 'paused' | 'expired' | 'withdrawn' | 'suspended' | 'licence_required' | 'not_found';
export interface CartItem {
  listingId: string; title: string | null;
  /** @deprecated a float — read `quantityDecimal` (STORE-2b). Kept for mobile's compiled baseline. */
  quantity: number;
  /** `currentPriceMinor` when the listing is readable, else the agreed price (kept for older clients). */
  unitPriceMinor: string; lineTotalMinor: string;
  priceChanged: boolean;
  /** @deprecated a float — read `quantityAvailable` (STORE-2b). */
  available: number;
  /** derived: `reason === null` (kept for older clients) */
  purchasable: boolean;
  /** PC-56 HOTFIX-4 · C4: the listing's currency (null when the listing is gone) — money is printed from the data, never an 'INR' literal.
   *  Always sent since HOTFIX-4; optional only so pre-HOTFIX-4 fixtures (mobile) compile — absent reads as "unknown", never as INR. */
  currencyCode?: string | null;
  // ── PC-56 STORE-2b (founder D4; survey F-13 / F-14 / F-18 / F-24). Always sent since 2b; optional only so older fixtures (mobile) compile. ──
  /** the quantity as a DECIMAL STRING to 3 places ("2.500") — never a float */
  quantityDecimal?: string;
  unitCode?: string | null;
  /** the listing's minimum order, decimal string ("5.000"; "0.000" = none); null when the listing is gone */
  minOrderQty?: string | null;
  /** what is available now, decimal string; null when the listing is gone */
  quantityAvailable?: string | null;
  /** the price the buyer AGREED (added at, or explicitly accepted) and the listing's price NOW — both minor-unit strings */
  addedPriceMinor?: string;
  currentPriceMinor?: string | null;
  /** current − added, signed minor-unit string, computed by the server; null when unchanged */
  priceDeltaMinor?: string | null;
  /** why the line cannot be bought; null when it can */
  reason?: CartLineReason | null;
  /** below the listing's minimum / above what is available (placement would refuse) */
  belowMin?: boolean; overAvailable?: boolean;
  /** who sells — the ORGANISATION, never a person — and the district */
  organisation?: { slug: string; name: string } | null; district?: string | null;
}
/** PC-56 STORE-2b · B2 — the accept-price act's answer: what was accepted (a no-op when unchanged) and the re-read cart. */
export interface AcceptPriceResult {
  accepted: { listingId: string; changed: boolean; previousPriceMinor: string; acceptedPriceMinor: string; currencyCode: string | null; acceptedAt: string | null };
  cart: Cart;
}
/** PC-56 STORE-2b · B6 — the cart / checkout refusal codes the API answers BY NAME (each with its details), for a client's code → message map. */
export const CART_REFUSAL_CODES = Object.freeze([
  'BELOW_MIN_ORDER',          // { listingId, minOrderQty, unitCode, requested }
  'PRICE_CHANGED',            // { listingId, addedPriceMinor, currentPriceMinor, currencyCode }
  'LICENCE_REQUIRED',         // { listingId }
  'BANNED_IN_REGION',         // { listingId, region }
  'WRONG_STORE',              // { listingId, listingTenantSlug, listingTenantName }
  'LISTING_NOT_PURCHASABLE',  // { listingId, reason: CartLineReason }
  'LISTING_INSUFFICIENT_STOCK', // { listingId, requested, available }
  'STOREFRONT_CART_OFF',      // 503 — buying is paused on the platform
] as const);
export type CartRefusalCode = (typeof CART_REFUSAL_CODES)[number];
/** PC-56 STORE-2c — the money wave's refusals, BY NAME (each with its details), for a client's code → message map:
 *   MIXED_CURRENCY {currencies} · LISTING_INSUFFICIENT_STOCK {listingId, requested, available} (the LOCKED remainder at placement) ·
 *   PAYMENT_ATTEMPT_LIVE {paymentId, expiresAt} · WALLET_INSUFFICIENT_BALANCE {requiredMinor, availableMinor} ·
 *   CHARGE_METHOD_UNSUPPORTED {chargeCode?, method, supported}. */
export const CHECKOUT_MONEY_REFUSAL_CODES = Object.freeze([
  'MIXED_CURRENCY', 'LISTING_INSUFFICIENT_STOCK', 'PAYMENT_ATTEMPT_LIVE', 'WALLET_INSUFFICIENT_BALANCE', 'CHARGE_METHOD_UNSUPPORTED',
] as const);
export type CheckoutMoneyRefusalCode = (typeof CHECKOUT_MONEY_REFUSAL_CODES)[number];
/** `currencyCode`: the one currency every line shares; null when the cart is empty or mixes currencies (then no subtotal is printed). */
export interface Cart { items: CartItem[]; subtotalMinor: string; currencyCode?: string | null; }
/** Checkout converts the cart into one order per seller (+ a group if multi-seller). The authoritative totals
 * (charges/discount/tax) live on each created order — read them back via orders.get. */
export interface CheckoutResult {
  /** HOTFIX-4 · C2: `paymentState` says the next step — `pending` = the Pay step; `none` = placed, the seller confirms (no Pay step). */
  orders: Array<{ id: string; orderNo: string; totalMinor: string; status: string; paymentState: OrderPaymentState }>; checkoutGroupId: string | null;
  /** PC-56 TENANT-10b: present when a coupon was entered but NOT applied — the order was placed at full price. Render
   *  `messageKey` (kind copy in the buyer's language), never `code`. */
  couponNotice?: { code: string; outcome: string; messageKey: string };
}

/** One seller's slice of the read-only checkout totals preview (server-computed; money minor-unit strings). */
export interface CheckoutPreviewSeller {
  sellerUserId: string;
  items: Array<{ listingId: string; title: string; quantity: number; unitCode: string; unitPriceMinor: string; lineTotalMinor: string }>;
  subtotalMinor: string; deliveryFeeMinor: string; platformFeeMinor: string; discountMinor: string; totalMinor: string;
  /** HOTFIX-4 · A5: a buyer-charged commission (+ GST) when the frozen rule charges the buyer — part of `totalMinor`, printed as its own row.
   *  Always sent; optional only so older fixtures compile. */
  buyerCommissionMinor?: string;
  /** @deprecated the machine code of a declined coupon — render `couponNotice.messageKey` instead (PC-56 TENANT-10b). */
  couponError?: string;
  /** PC-56 TENANT-10b: the same decision checkout will make (per-user limit, budget, the cooperative's funds). */
  couponNotice?: { code: string; outcome: string; messageKey: string };
}
/** Server-authoritative bill BEFORE checkout (no order, no money moved). Totals = sum of the seller slices. */
export interface CheckoutPreview {
  currencyCode: string; sellers: CheckoutPreviewSeller[];
  subtotalMinor: string; deliveryFeeMinor: string; platformFeeMinor: string; discountMinor: string;
  /** HOTFIX-4 · A5 (survey C-5 / F-5c): in `grandTotalMinor`, now carried — grand = subtotal + delivery + platformFee + buyerCommission − discount */
  buyerCommissionMinor?: string;
  /** HOTFIX-4 · A5: a zone organisation's delivery fee is not knowable without the buyer's address — the preview says so (delivery 0 here
   *  is "not quoted yet", never "free"). Pass `deliveryAddressId` to quote the zone placement will charge. */
  deliveryNeedsAddress?: boolean;
  grandTotalMinor: string;
  couponCode: string | null;
  /** PC-56 STORE-2c · C4: the quality window (hours) the placed order will carry — the API's figure, printed by the review page. */
  qualityWindowHours?: number;
}
/** HOTFIX-4 · A9: a multi-seller checkout's group — every order it created (one per seller), so no order is orphaned unnamed. */
export interface CheckoutGroupDetail {
  id: string; totalMinor: string; currencyCode: string; createdAt: string;
  orders: Array<{ id: string; orderNo: string; status: string; totalMinor: string; createdAt: string }>;
}
/** One serviceable delivery option for the destination, with its server-computed fee (minor-unit string). */
export interface DeliveryMethod { id: string; name: string; feeMinor: string; }
/** Read-only delivery-methods lookup for the active cart + destination (no order, no money moved). When empty, no zone serves the
 *  destination. HOTFIX-4 (survey C-5): for a ZONE organisation the preview without an address carries `deliveryNeedsAddress` and quotes
 *  no delivery — pass the chosen `deliveryAddressId` to the preview; there is no "generic fee" fallback to print. */
export interface DeliveryMethodsResult { currencyCode: string; subtotalMinor: string; methods: DeliveryMethod[]; }
/** Result of paying an order from the buyer's wallet (the order confirms shortly after, async). */
export interface WalletPaymentResult { orderId: string; paymentId: string; status: string; amountMinor: string; currencyCode: string; }

// --- addresses (module 1, identity) — the buyer's delivery address book ---
export interface Address {
  id: string; line1: string; line2?: string | null; village?: string | null; regionId?: string | null;
  pincode?: string | null; countryCode?: string; contactName?: string | null; contactPhone?: string | null;
  lat?: number | null; lng?: number | null; labelId?: string | null; isDefault: boolean;
  /** PC-56 STORE-4a · B3: the `address_label` value's CODE (`home` / `farm` / `shop` / `warehouse` / `delivery`, or an organisation's own) —
   *  the storefront words it by code in three languages; null when the address has no label. */
  labelCode?: string | null;
  /** PC-56 STORE-4a · B3 (0214): the note whoever delivers reads (≤ 280); copy-on-write carries it. */
  deliveryNote?: string | null;
}
/** PC-56 STORE-4a · B3: the note's bound (0214 `addresses.delivery_note varchar(280)`). */
export const ADDRESS_DELIVERY_NOTE_MAX = 280;
/** PC-56 STORE-4a · B3 — the five platform `address_label` codes (0214; an organisation may add its own). */
export const ADDRESS_LABEL_CODES = Object.freeze(['home', 'farm', 'shop', 'warehouse', 'delivery'] as const);
/** PC-56 STORE-4a · B6 — the address book's named refusals. */
export const ADDRESS_REFUSAL_CODES = Object.freeze(['ADDRESS_LABEL_UNKNOWN', 'ADDRESS_NOT_FOUND', 'ADDRESS_INVALID', 'VALIDATION_FAILED'] as const);
export type AddressRefusalCode = (typeof ADDRESS_REFUSAL_CODES)[number];
/** PC-56 HOTFIX-6 · B7 — the address book's inputs: `countryCode` (two letters — the form sends the session store's country, never a literal)
 *  and the ONE postal rule (`pincode` 4–10 digits, any country — apps/api shared/utils/postal-code.ts). */
/** PC-56 STORE-4a · B3 (Rule Zero): `countryCode` is REQUIRED — the API's and the database's 'IN' default are gone (0214); a caller sends the
 *  person's or the session store's country, never a literal. `labelId` an `address_label` value (`ADDRESS_LABEL_UNKNOWN` otherwise);
 *  `deliveryNote` ≤ 280 (null / '' clears it on an edit). */
export interface AddressCreateInput {
  line1: string; line2?: string; village?: string; regionId?: string; pincode?: string; countryCode: string;
  contactName?: string; contactPhone?: string; lat?: number; lng?: number; labelId?: string | null; deliveryNote?: string | null; isDefault?: boolean;
}
export type AddressUpdateInput = Partial<AddressCreateInput>;
/** PC-56 HOTFIX-6 · B3 — an edit's answer. COPY-ON-WRITE: an address some order / shipment / booking points at is never edited in place —
 *  `copied: true` and `id` is the NEW address (`previousId` the retired one, which keeps its values for those deliveries). Optional fields so
 *  the existing `Address`-typed callers keep compiling. */
export interface AddressWriteResult { ok?: boolean; id: string; copied?: boolean; previousId?: string | null }
/** PC-56 HOTFIX-6 · B4 — a remove's answer: the NEWEST remaining address became the default when the default was removed (`defaultId`). */
export interface AddressRemoveResult { ok: boolean; defaultId?: string | null }

// --- offers (module 3) — negotiation; money is bigint minor-unit STRINGS (Law 2) ---
/** A listing offer. `quantity` is a decimal string (up to 3 dp); prices are bigint minor-unit strings.
 * `convertedOrderId` is set once an accept turns the offer into an order. */
export interface ListingOffer {
  offerId: string; listingId: string; buyerUserId: string; quantity: string;
  offeredPriceMinor: string; counterPriceMinor: string | null; round: number; status: string;
  expiresAt?: string | null; convertedOrderId?: string | null; createdAt?: string;
  /** PC-56 HOTFIX-5 · B4 (Rule Zero): the LISTING's currency (an offer has no currency of its own) — the minor units above are in it. */
  currencyCode: string | null;
  // ---- PC-56 STORE-3b (all OPTIONAL in the type — web-tenant and mobile compile unchanged; the API sends every one on every read) ----
  /** B6: the listing's title and unit, and the ORGANISATION the offer is with (the tenant — never a person). */
  listingTitle?: string | null; unitCode?: string | null; organisation?: OrderOrganisation | null;
  /** B6: the per-unit price on the table now (after an accept: the agreed price) and the SERVER's quantity × it (the order line's floor). */
  currentPriceMinor?: string; offerValueMinor?: string;
  /** B6: is it the CALLER's turn, and which acts the caller may take now (empty when not their turn, past the round's deadline, or over). */
  yourTurn?: boolean; allowedActs?: OfferAct[];
  /** B1 (founder D1): this round's deadline (= expiresAt), the platform's hours per round and when the whole negotiation ends. */
  respondBy?: string | null; roundTtlHours?: number; maxLifeEndsAt?: string | null;
  /** B4 (founder D3): the thread, oldest first (an offer made before 0211: round 1 synthesised from the offer). */
  rounds?: OfferRound[];
  /** B4 (founder D3): the decline reason's code (`OFFER_DECLINE_REASONS`) and which side declined. */
  declineReasonCode?: string | null; declinedBy?: 'buyer' | 'seller' | null;
  /** B5: an accepted offer's order is being created by the relay (`creating`) or exists (`converted`). */
  conversion?: 'creating' | 'converted' | null;
  /** B6: the converted order's status (the BUYER's read only). */
  convertedOrderStatus?: string | null;
}
/** PC-56 STORE-3b — the offer state machine's six statuses (apps/api offers/domain/listing-offer.state.ts). */
export const OFFER_STATUSES = Object.freeze(['open', 'countered', 'accepted', 'rejected', 'expired', 'converted'] as const);
export type OfferStatus = (typeof OFFER_STATUSES)[number];
export type OfferAct = 'accept' | 'counter' | 'decline';
/** One act of the negotiation (0211 `listing_offer_rounds`): who, which round, the per-unit price (null for decline / expire), when. */
export interface OfferRound { round: number; party: 'buyer' | 'seller' | 'system'; act: 'offer' | 'counter' | 'accept' | 'decline' | 'expire'; priceMinor: string | null; at: string }
/** PC-56 STORE-3b · founder D3 — the decline reasons (0211 `offer_decline_reason`), usable by either side; `other` carries no note. */
export const OFFER_DECLINE_REASONS = Object.freeze(['price', 'lot_committed', 'quantity', 'timing', 'changed_mind', 'other'] as const);
export type OfferDeclineReason = (typeof OFFER_DECLINE_REASONS)[number];
/** PC-56 STORE-3b · B7 — the caller's outgoing offers per status + all, each bounded (`capped`: more than the API's cap exist). */
export type OfferCounts = Record<'all' | OfferStatus, { count: number; capped: boolean }>;
/** PC-56 STORE-3b — the offer acts' refusals, BY NAME: OFFER_NOT_YOUR_TURN {party} · OFFER_EXPIRED · OFFER_NOT_NEGOTIABLE {status} (409) ·
 *  OFFER_STOCK_SHORT {available} · OFFER_LISTING_UNAVAILABLE {status} · OFFER_SELLER_UNAVAILABLE · OFFER_MAX_LIFE {endsAt} (409) ·
 *  OFFER_EXPIRY_TOO_LATE {max} · OFFER_DECLINE_REASON_UNKNOWN {reasonCode} (422) · OFFER_INVALID (400) · OFFER_FORBIDDEN (403). */
export const OFFER_REFUSAL_CODES = Object.freeze([
  'OFFER_NOT_YOUR_TURN', 'OFFER_EXPIRED', 'OFFER_NOT_NEGOTIABLE', 'OFFER_STOCK_SHORT', 'OFFER_LISTING_UNAVAILABLE', 'OFFER_SELLER_UNAVAILABLE',
  'OFFER_MAX_LIFE', 'OFFER_EXPIRY_TOO_LATE', 'OFFER_DECLINE_REASON_UNKNOWN', 'OFFER_INVALID', 'OFFER_FORBIDDEN',
] as const);
export type OfferRefusalCode = (typeof OFFER_REFUSAL_CODES)[number];

// --- messaging (communication) ---
// 'listing' (KV-BL-031): a buyer-inquiry thread scoped to one listing — see 03_API_CONTRACT_DELTA.md.
export type ConversationContext = 'order' | 'requirement' | 'dispute' | 'booking' | 'direct' | 'support_ticket' | 'listing';
export interface Conversation {
  id: string; contextType: string; contextId: string | null; isLocked: boolean; createdAt?: string;
  // Enriched inbox-summary fields (server read-model, P0-1). Present on the list endpoint; optional so a bare
  // open()/get() response (which omits them) still satisfies the type.
  isArchived?: boolean; unreadCount?: number;
  lastMessageAt?: string | null; lastMessageBody?: string | null;
  lastMessageHasAttachment?: boolean; lastMessageHasVoice?: boolean;
  counterpartyName?: string | null; counterpartyRole?: string | null;
  /** The other participant's raw user id (KV-BL-031: backs listings.inquiries()'s buyerUserId). Present on
   *  enriched inbox-summary reads; optional so a bare open()/get() response still satisfies the type.
   *  PC-56 HOTFIX-6 · B2: STAFF ONLY — a buyer's read never carries it (nor a person's name: the buyer's `counterpartyName` is the
   *  organisation's, and `counterpartyRole` is `organisation | platform`). */
  counterpartyUserId?: string | null;
  /** PC-56 HOTFIX-6 · B2: the context label — the order number on an order thread (else null). PC-56 STORE-4b: the listing's title on a listing thread. */
  contextLabel?: string | null;
  /** PC-56 STORE-4b · D2c: who locked the thread — `owner` (the opener may lift it) · `moderator` · `dispute` (only a moderator lifts these). */
  lockKind?: ConversationLockKind | null;
  /** PC-56 STORE-4b · B2: the caller wrote the last message (the list prints "You: "). */
  lastMessageFromYou?: boolean;
  /** PC-56 STORE-4b · D2b: the last message was reported — its preview is blank (hidden pending review). */
  lastMessageHidden?: boolean;
}
/** PC-56 STORE-4b · D2c. */
export type ConversationLockKind = 'owner' | 'moderator' | 'dispute';
/** PC-56 HOTFIX-6 · B2: who wrote a message, as a BUYER reads it (never a person). Staff reads carry `senderUserId` instead. */
export type MessageFrom = 'you' | 'organisation' | 'platform' | 'system';
/** A chat message. Exactly one of body/voiceMediaId/attachmentMediaId carries the content; media are referenced
 * by id only (the bytes live in S3). NO raw PII. */
export interface Message {
  /** STAFF ONLY since PC-56 HOTFIX-6 (B2): a buyer's read carries `from` instead. */
  senderUserId?: string | null;
  from?: MessageFrom;
  id: string; conversationId: string; body: string | null;
  voiceMediaId: string | null; attachmentMediaId: string | null; isAiGenerated: boolean; isFlagged: boolean; createdAt?: string;
  /** PC-56 STORE-4b · D2b: a reported message, HIDDEN pending review for this reader (body and media are null). */
  hidden?: boolean;
  /** PC-56 STORE-4b · D2b: MODERATOR ONLY — the `report_reason` code and the reporter. Never present on anyone else's read. */
  flagReason?: string | null;
  flaggedBy?: string | null;
}
/** A privacy-proxy (masked) call record — the provider bridges the two real numbers SERVER-SIDE; NO phone number
 * is ever returned to the client. */
export interface MaskedCall {
  id: string; contextType: string | null; contextId: string | null; durationSecs?: number | null; createdAt?: string;
  /** STAFF ONLY since PC-56 STORE-4b (D3): a buyer's log carries `direction` instead — never a person id. */
  callerUserId?: string; calleeUserId?: string;
  /** PC-56 STORE-4b · D3: the buyer's shape — which way the call went. */
  direction?: 'outgoing' | 'incoming';
}
/** PC-56 HOTFIX-6 · B1 — `POST /v1/masked-calls` answers the call it placed from a CONVERSATION: no person id (the callee is the server's
 *  decision — the conversation's one other participant). */
export interface MaskedCallStarted { id: string; conversationId: string; contextType: string | null; contextId: string | null }

// --- auctions (module 3) — money is bigint minor-unit STRINGS (Law 2); EMD held/applied/refunded server-side ---
// PC-56 TENANT-11a: every price is PER UNIT of `unitCode` (founder decision F-12); the lot is `quantity` (3-place text)
// and its value is quantity × price (`*LotValueMinor`, computed by the server — never on the client). The EMD is PER LOT.
export type AuctionKind = 'english_open' | 'sealed';
export type AuctionGroup = 'live' | 'scheduled' | 'awaiting_approval' | 'ended' | 'cancelled';
export type AuctionConsentChannel = 'voice' | 'otp' | 'written';
/** The seller's recorded consent for an act staff perform on their behalf (schedule · approve · decline). A voice or
 *  written consent carries its evidence media; an otp consent is the verification itself. */
export interface AuctionConsent { channel: AuctionConsentChannel; mediaId?: string; note?: string }
export interface AuctionSettlement {
  orderId: string; quantity: string; unitCode: string; hammerUnitMinor: string; orderValueMinor: string; emdAppliedMinor: string;
  balanceDueMinor: string; balanceDueAt: string; collection: 'online' | 'offline'; settledAt: string;
  outcome: SettlementOutcome; outcomeAt: string | null;
}
/** The settlement's outcome (0186; PC-56 STORE-3c 0212 + `cancelled_paid`: a PAID order later cancelled — the deposit returned, the balance
 *  refunded). `open` = the balance still owed. */
export type SettlementOutcome = 'open' | 'paid' | 'defaulted' | 'returned' | 'cancelled_paid';
export interface Auction {
  auctionId: string; auctionNo?: string | null; listingId: string; kind: string; status: string;
  quantity?: string; unitCode?: string;
  /** Per unit. `reservePriceMinor` is null for everyone but the seller and the auction desk (`reserveHidden` says so). */
  startPriceMinor: string; reservePriceMinor: string | null; reserveHidden?: boolean; hasReserve?: boolean; minIncrementMinor: string;
  /** EMD (earnest-money deposit) the bidder must have held to bid, per LOT: a flat `emdMinor` (bigint minor-unit string)
   * when > "0", else a percentage of the lot value via `emdPctBps` (basis points). Both can be "0"/null (no EMD). */
  emdMinor: string; emdPctBps: number | null;
  autoExtendSecs?: number; extendTriggerSecs?: number; minBidders?: number | null; requiresSellerApproval?: boolean;
  decisionWindowHours?: number; decisionDueAt?: string | null; entryPaused?: boolean;
  startsAt: string; endsAt: string; endedAt?: string | null; settledAt?: string | null; lapsedAt?: string | null; defaultedAt?: string | null;
  cancelledAt?: string | null; cancelReason?: string | null;
  winningBidId: string | null; settledOrderId?: string | null; createdAt?: string;
  // list + detail read facts (server-computed)
  listingTitle?: string | null; highBidMinor?: string | null; highLotValueMinor?: string | null; sealedHidden?: boolean; bidderCount?: number;
  reserveMet?: boolean | null;
}
/** GET /auctions/:id — the detail the live monitor (W138) and the settlement (W139) read. */
export interface AuctionDetail extends Auction {
  listingStatus: string | null; sellerIsViewer: boolean; extensionCount: number;
  /** The EMD this auction holds right now, from the ledger — seller / desk only (null otherwise). */
  emdHeldMinor: string | null;
  settlement: AuctionSettlement | null;
  /** While the seller decides: what approval would write (server-computed) — seller / desk only. */
  settlementPreview: { hammerUnitMinor: string; orderValueMinor: string; emdAppliedMinor: string; balanceDueMinor: string } | null;
  consents: Array<{ act: 'schedule' | 'approve' | 'decline'; channel: AuctionConsentChannel; hasEvidence: boolean; recordedAt: string }>;
  viewerCan: { cancel: boolean; decide: boolean; decideNeedsConsent: boolean; pauseEntry: boolean } | null;
}
export interface AuctionPage extends Page<Auction> { counts: Record<AuctionGroup, number> | null }
/** One bid in the stream. Bidders are B1…Bn (entry order, stable); `bidderUserId` is the caller's OWN id on their own
 * rows and null on everyone else's (F-17). `amountMinor` is null when a sealed auction masks another bidder's amount
 * until close. The seller and the desk see `emdMinor`, and after close the masked phone + short name. */
export interface BidHistoryItem {
  id: string; bidderUserId: string | null; amountMinor: string | null; createdAt?: string;
  bidderLabel?: string; isMine?: boolean; lotValueMinor?: string | null; reserveMet?: boolean | null; isHighest?: boolean;
  emdMinor?: string | null; bidderPhoneMasked?: string | null; bidderShortName?: string | null;
}
export interface BidStreamPage extends Page<BidHistoryItem> { bidders: number | null; sealedHidden: boolean | null; identitiesRevealed: boolean | null }
/** Result of placing a bid. `extended` = the soft-close auto-extended the end time. */
export interface PlaceBidResult { bidId: string; auctionId: string; amountMinor: string; lotValueMinor?: string; quantity?: string; unitCode?: string; extended: boolean; endsAt: string; }
/** One row of "my bids". PC-56 STORE-3c · B3: ONE ROW PER AUCTION the caller bid in (the old per-bid fields are kept, filled from the caller's
 *  BEST bid, for the mobile app); `emdHeldMinor` is the LEDGER's held amount ('0' when no longer held) — never the rule. Money minor-unit strings. */
export interface MyBid {
  bidId: string; auctionId: string; listingId: string; amountMinor: string; emdHeldMinor: string;
  auctionStatus: string; endsAt: string; isWinning: boolean; createdAt: string; quantity?: string; unitCode?: string;
  /** PC-56 HOTFIX-5 · B4 (Rule Zero): the lot's (its listing's) currency — the minor units above are in it. */
  currencyCode: string | null;
  // ---- PC-56 STORE-3c · B3 (all optional for older callers) ----
  auctionNo?: string | null; listingTitle?: string | null; organisation?: { slug: string; name: string } | null; exponent?: number | null;
  status?: string; kind?: string; decisionDueAt?: string | null; isOpen?: boolean; sealedHidden?: boolean;
  /** null while a sealed auction hides amounts */
  currentBidMinor?: string | null; minNextBidMinor?: string; myBestMinor?: string; myBestAt?: string; myBidCount?: number;
  leading?: boolean; outbid?: boolean; won?: boolean;
  /** the deposit AS THE LEDGER HAS IT (by its idempotency keys) — state, amount and when */
  emd?: MyBidEmd;
  /** the deposit this auction ASKS (the rule) — shown separately from what the ledger holds */
  emdRule?: { flatMinor: string | null; pctBps: number | null };
  /** the winner's settlement only (null for everyone else) */
  settlement?: MyBidSettlement | null;
}
export type MyBidEmdState = 'held' | 'released' | 'applied' | 'forfeited' | 'returned' | 'none';
export interface MyBidEmd { state: MyBidEmdState; amountMinor: string; at: string | null }
export interface MyBidSettlement {
  orderId: string; outcome: SettlementOutcome; collection: 'online' | 'offline'; orderValueMinor: string; emdAppliedMinor: string; balanceDueMinor: string;
  /** the settlement's own due time (48 h after it) */
  balanceDueAt: string;
  /** LIVE: what the order still needs paid (total − the deposit applied in escrow) — the ONE rule the pay step charges */
  amountDueMinor: string | null; outcomeAt: string | null;
}
/** PC-56 STORE-3c · B10 — the auctions' refusals, BY NAME: BID_SEALED_MUST_RAISE {yourLastMinor} (founder D1: a sealed bid only raises your own)
 *  · BID_TOO_LOW {minMinor} · ALREADY_HIGH_BIDDER · AUCTION_ENDED · AUCTION_NOT_BIDDABLE {status} · AUCTION_ENTRY_PAUSED · SELLER_CANNOT_BID ·
 *  WALLET_INSUFFICIENT_BALANCE (the deposit) · ORDER_PAYMENT_AMOUNT_MISMATCH {expected, got} (a payment that is not the amount DUE). */
export const AUCTION_REFUSAL_CODES = Object.freeze([
  'BID_SEALED_MUST_RAISE', 'BID_TOO_LOW', 'ALREADY_HIGH_BIDDER', 'AUCTION_ENDED', 'AUCTION_NOT_BIDDABLE', 'AUCTION_ENTRY_PAUSED', 'SELLER_CANNOT_BID',
  'WALLET_INSUFFICIENT_BALANCE', 'ORDER_PAYMENT_AMOUNT_MISMATCH',
] as const);
export type AuctionRefusalCode = (typeof AUCTION_REFUSAL_CODES)[number];
/** The nine auction statuses (apps/api auction.state.ts) — the storefront labels every one in three languages. */
export const AUCTION_STATUSES = Object.freeze(['scheduled', 'live', 'extended', 'ended', 'awaiting_approval', 'settled', 'cancelled', 'failed_reserve', 'defaulted'] as const);
export type AuctionStatusCode = (typeof AUCTION_STATUSES)[number];
/** An auction the caller is WATCHING (follow). `status`/`endsAt` are the live auction's, `watchedAt` is when the
 * caller started watching. No money lives here. */
export interface WatchedAuction { auctionId: string; status: string; endsAt: string; watchedAt: string; }

// --- labour (module 6) — money is bigint minor-unit STRINGS (Law 2) ---
/** A worker's self-managed profile. `ageVerified18` is set out-of-band (KYC/admin) — NOT client-settable; the
 * server hard-gates accepting work on it. */
export interface WorkerProfile {
  id: string; userId: string; ageVerified18: boolean; villageRegionId: string | null; travelKm: number | null;
  stayAwayOk: string | null; minWageExpectationMinor: string | null; autoAcceptAboveMinor: string | null;
  hasSmartphone: boolean | null; ratingAvg: number | null; bookingsCompleted: number | null; noShowCount: number | null;
  /** The worker's OWN consent to be shown to employers with identity (name/rating/job-count). Present on the
   * `myWorker()` self-read; the worker toggles it via updateMyWorker({ discoverable }). Default false (DPDP). */
  discoverable?: boolean;
  /** The caller's self-declared skill ids — present on the `myWorker()` read. */
  skillIds?: string[]; createdAt?: string;
}
/** P0-2 consented employer marketplace CARD. `displayName`/`ratingAvg`/`bookingsCompleted` are populated by the
 * server ONLY for workers who opted in (`discoverable=true`); otherwise they are null and the card is anonymous
 * (region/travel/availability only). This is what the employer browse (listWorkers/getWorker) returns. */
export interface WorkerCard {
  id: string; userId: string; villageRegionId: string | null; travelKm: number | null; stayAwayOk: string | null;
  ageVerified: boolean; discoverable: boolean; createdAt?: string;
  minWageExpectationMinor: string | null;
  displayName: string | null; ratingAvg: number | null; bookingsCompleted: number | null;
}
/** A labour booking (a job). Workers browse `box=open`; the employer owns `box=mine`. `respondBy` is the
 * accept/decline window deadline (server-enforced). P0-2 added `startTime` (HH:MM work start, null=unspecified),
 * `notes` (special instructions), and `employerName` (read-only display name joined on read paths). */
export interface LabourBooking {
  id: string; bookingNo: string; employerUserId: string; demandTypeId: string | null; taskSkillId: string | null;
  workersNeeded: number; startDate: string; endDate: string | null; wageKind: string; wageOfferedMinor: string;
  minWageMinor: string; currencyCode: string; womenOnly: boolean; status: string; respondBy: string | null; version?: number; createdAt?: string;
  startTime?: string | null; notes?: string | null; employerName?: string | null;
  // ---- PC-56 TENANT-11b (A11) ----
  /** The task's name ("groundnut weeding") and the village label the employer wrote. */
  taskName?: string | null; villageLabel?: string | null;
  /** Seats: needed and filled (accepted / paid). `filledCount` null on reads that did not count. */
  neededCount?: number; filledCount?: number | null;
  dailyHours?: number; overtimeRateMultiplier?: number;
  /** The worker-visible dignity declarations (A7). */
  declarations?: LabourDeclarations;
  /** Only for the booking's parties and the desk: the farm (clock-in fence) and who posted it. */
  farmLat?: number; farmLng?: number; onBehalf?: boolean;
  /** "Money already set aside": what the escrow still holds for this booking (null = never escrowed; "0" = released). */
  escrowedMinor?: string | null; platformFeeMinor?: string | null; escrow?: LabourEscrow | null;
  rosterConfirmedAt?: string | null; startedAt?: string | null; completedAt?: string | null;
  cancel?: { reasonCode: string | null; reasonText: string | null; at: string } | null;
  /** Detail read (parties / desk): the cost preview the escrow is built on, the payouts so far, recorded consents, and the acts the viewer may take. */
  costPreview?: LabourCostPreview; payoutsSummary?: { rows: number; paidMinor: string; awaitingTopup: number } | null;
  consents?: Array<{ act: string; channel: string; mediaId: string | null; recordedAt: string }>;
  viewerCan?: LabourViewerCan | null;
  /** The same-day fairness fee — REFUSED BY NAME (the founder has not set its rule): always `{ built: false }`. */
  fairnessFee?: { built: false };
}
export interface LabourDeclarations { transport: boolean; meals: boolean; toilet: boolean; drinkingWater: boolean; womanSupervisor: boolean; pickupPoint: string | null; pickupTime: string | null }
export interface LabourEscrow { status: 'held' | 'released'; expectedMinor: string; feeMinor: string; toppedUpMinor: string; paidMinor: string; releasedMinor: string; heldMinor: string; releaseReason: 'completed' | 'cancelled' | null; releasedAt: string | null; confirmedAt: string }
export interface LabourCostPreview {
  workers: number; days: number; units: string; rateMinor: string; wagesMinor: string; platformFeeMinor: string; employerTotalMinor: string;
  /** The fee rule in effect. `capMinor` null = the canon's "₹100 cap rule" is NOT SET (no amount was ever stated). */
  feeRule: { kind: string; amountMinor: string; capMinor: string | null; capRuleNote: string } | null;
}
export interface LabourViewerCan {
  assign: boolean; confirmRoster: boolean; start: boolean; complete: boolean; cancel: boolean; pay: boolean; confirmAttendance: boolean;
  /** The viewer is the desk acting FOR the employer: the act needs the employer's recorded consent. */
  needsConsent: boolean; payNeedsApprove: boolean;
}
/** A desk act FOR an employer carries the employer's recorded consent (voice / written need evidence media; otp is the check). */
export interface EmployerConsentInput { channel: 'voice' | 'otp' | 'written'; mediaId?: string; note?: string }
/** GET /labour/bookings page with the per-status tab counts (counts=1) and the statuses a booking can never reach. */
export interface LabourBookingPage { items: LabourBooking[]; nextCursor: string | null; counts: Record<string, number> | null; unreachableStatuses: string[] }
/** A2 / A4 — one pay run. `movedMinor` is what moved THIS run; a re-run over the same days is "0". */
export interface LabourPayRunLine {
  assignmentId: string; workerId: string; daysConfirmed: number; baseMinor: string; otMinor: string; paidThisRunMinor: string;
  status: 'paid' | 'partial' | 'awaiting_topup' | 'zero' | 'nothing_new' | 'task_on_completion';
  otStatus: 'none' | 'paid' | 'awaiting_topup' | 'not_priced'; zeroReason: string | null; payoutId: string | null;
}
export interface LabourPayRun extends LabourBooking {
  movedMinor: string; totalPaidMinor: string; workersPaid: number; lines: LabourPayRunLine[]; outstanding: number;
  daysAwaitingConfirm?: number; releasedMinor: string; toppedUpMinor: string; source: 'escrow' | 'employer_main'; markedPaid?: boolean;
}
/** A11 — GET /labour/summary (desk / booking.manage). Null figures carry the reason. */
export interface LabourSummary {
  asOfDay: string; openJobs: number; workersNeeded: number; inProgressToday: number; clockedInNow: number;
  awaitingConfirm: { bookings: number; days: number; wagesUnlockedMinor: string; perTaskDays: number };
  fill30d: { rateBps: number | null; reason: string | null; posted: number; seatsNeeded: number; seatsFilled: number; medianHoursToFill: number | null; medianReason: string | null };
}
/** One attendance day of an assignment (employer / desk read, the per-day confirm list). */
export interface LabourDay { id: string; workDate: string; clockInAt: string | null; clockOutAt: string | null; hoursRegular: number | null; hoursOvertime: number; status: 'clocked_in' | 'clocked_out' | 'confirmed'; paid: boolean }
/** A worker's assignment to a booking (the "job offer"). The worker accepts/rejects within the booking's window. */
export interface LabourAssignment {
  id: string; bookingId: string; workerId: string; status: string; wageMinor: string; acceptedAt: string | null; createdAt?: string;
  /** PC-56 TENANT-11b · the worker's own read (box=mine): what the escrow holds for the job — "money already set aside". */
  escrowedMinor?: string;
  /** PC-56 TENANT-11b · the roster read (employer / desk only): a SHORT name and the 1b MASK of the phone — never the raw phone. */
  workerShortName?: string | null; workerPhoneMasked?: string | null;
  confirmedDays?: number; awaitingConfirmDays?: number; clockedInNow?: number; paidDays?: number;
  paidMinor?: string; awaitingTopupMinor?: string; zeroReason?: string | null; plannedMinor?: string;
}
/** A geo-fenced clock-in receipt. `distanceM` is the SERVER-computed metres from the farm (≤100m fence). */
// An attendance day. clock-in carries distanceM/method; clock-out/confirm + work-history carry the lifecycle
// (status clocked_in→clocked_out→confirmed) + SERVER-computed hours/overtime (P0-9). Fields are optional because
// the same shape serves all four endpoints. Hours are numbers (not money — wages settle only in the ledger).
export interface LabourAttendance {
  id: string; assignmentId: string; bookingId: string; workDate: string;
  clockInAt?: string | null; clockOutAt?: string | null; distanceM?: number; method?: string;
  status?: 'clocked_in' | 'clocked_out' | 'confirmed'; breakMinutes?: number;
  hoursRegular?: number | null; hoursOvertime?: number; confirmedByEmployer?: boolean; paid?: boolean; createdAt?: string;
}
/** The labour taxonomy catalogue for client pickers (real server ids + human labels). */
export interface LabourLookups {
  workTypes: { id: string; code: string; name: string }[];
  skills: { id: string; code: string; name: string; tier: number; parentId: string | null; hazardous: boolean }[];
  regions: { id: string; code: string | null; name: string }[];
  skillLevels: string[];
  /** PC-56 TENANT-11b — the cancel reasons (`other` needs the employer's words) and the platform fee rule in effect. */
  cancelReasons?: { code: string; name: string; textRequired: boolean }[];
  feeRule?: { kind: string; amountMinor: string; capMinor: string | null; capRuleNote: string } | null;
}

// --- ambassadors (module 7 — village acquisition agents) — money is bigint minor STRINGS (Law 2) ---
/** The caller's own ambassador profile (PII-minimised: no name/phone). monthlyStipendMinor is bigint minor. */
export interface AmbassadorProfile {
  id: string; userId: string; clusterRegionIds: string[]; tierId: string | null; mentorAmbassadorId: string | null;
  trainingCompletedAt: string | null; kioskEnabled: boolean; aepsEnabled: boolean; monthlyStipendMinor: string;
  lastActivityAt: string | null; isActive: boolean; createdAt?: string;
}
/** A referral the ambassador created/owns. status: invited→signed_up→activated→rewarded (server-enforced). */
export interface Referral { id: string; referrerUserId: string; refereeUserId: string | null; code: string; status: string; createdAt?: string; }
/** A commission/stipend earning accrued to the ambassador (server-computed). amountMinor is bigint minor. */
export interface AmbassadorEarning { id: string; ambassadorId: string; eventCode: string; referenceType: string | null; referenceId: string | null; amountMinor: string; payoutId: string | null; createdAt?: string; }
/** A commission plan (read-only catalogue for display). */
export interface CommissionPlan { id: string; code: string; name?: string; [k: string]: unknown; }
/** A geo-stamped field visit logged by an ambassador. */
export interface AmbassadorVisit { id: string; ambassadorId: string; visitedUserId: string | null; purpose: string; notes: string | null; lat: number | null; lng: number | null; regionId: string | null; visitedAt: string; createdAt?: string; }
/** A per-period goal for one metric. `targetValue` is a count, or bigint minor units for 'earnings_minor'. */
export interface AmbassadorTarget { id: string; ambassadorId: string; metric: string; periodStart: string; periodEnd: string; targetValue: string; createdAt?: string; }
/** A leaderboard row: an ambassador ranked by commission earned (bigint minor) in the window. */
/** PC-56 TENANT-10a · F-14: `earnedMinor` is `null` for another ambassador's row unless the caller manages ambassadors —
 *  "not shown", never zero. `displayName` is the short name (given name + family initial); `isSelf` marks the caller's row. */
export interface LeaderboardEntry { ambassadorId: string; userId: string; tierId: string | null; earnedMinor: string | null; events: number; rank: number; displayName?: string | null; isSelf?: boolean; }
/** The result of an assisted onboarding: the created/resolved farmer + the attribution referral id. */
export interface AssistedOnboardingResult { user: { id: string; [k: string]: unknown }; ambassadorId: string; referralId: string | null; }
/** P1-16-AI · AI-suggested listing fields from a farmer's document. ADVISORY — never auto-applied; the ambassador
 *  edits + confirms. `draft` carries the model's normalised fields; `needsReview`/`degraded` flag low-confidence
 *  or model-unavailable so the UI shows manual entry. Money fields inside `draft` stay STRING minor units (Law 2). */
export interface SuggestedListingDraft {
  draft: Record<string, unknown>; confidence: number; needsReview: boolean;
  modelCode: string; modelId: string | null; degraded: boolean;
}
// --- ambassadors admin (P1-12) — tenant-operator surface; money is bigint minor STRINGS, moved server-side (Law 2/11) ---
export type AmbassadorTargetMetric = 'onboardings' | 'sales_facilitated' | 'earnings_minor' | 'visits';
/** PC-56 TENANT-10a: name the recruit by EXACTLY ONE of `phone` (the console's form — an existing member) or `userId`. */
export interface EnrollAmbassadorInput { userId?: string; phone?: string; clusterRegionIds?: string[]; tierId?: string | null; mentorAmbassadorId?: string | null; kioskEnabled?: boolean; aepsEnabled?: boolean; monthlyStipendMinor?: string; }
/** `reason` (3–300 chars) is optional on an edit and lands on the `ambassador.updated` audit row with the before/after. */
export interface UpdateAmbassadorInput { clusterRegionIds?: string[]; tierId?: string | null; mentorAmbassadorId?: string | null; kioskEnabled?: boolean; aepsEnabled?: boolean; monthlyStipendMinor?: string; trainingCompleted?: boolean; reason?: string; }
export interface SetTargetInput { ambassadorId: string; metric: AmbassadorTargetMetric; periodStart: string; periodEnd: string; targetValue: string; }
/** The result of an ambassador commission payout (server-computed, wallet-moved). */
export interface AmbassadorPayoutResult { payoutId: string; ambassadorId: string; paidMinor: string; earningCount: number; }

/* ================================================================================================================= */
/* PC-56 TENANT-10a · W159 AMBASSADORS · W162 REFERRALS                                                               */
/* ================================================================================================================= */
export type AmbassadorRosterSort = 'recent' | 'owed';
/** One W159 roster row: the profile + how the person is named (short name, MASKED phone — the full number never crosses
 *  the wire) + tier code + cluster region names + owed (unpaid, minor) + onboarded in 30 days + last recorded act. */
export interface AmbassadorRosterRow extends AmbassadorProfile {
  displayName: string | null; phoneMasked: string; tierCode: string | null;
  clusterRegions: Array<{ id: string; name: string }>; clusterRegionNames: string[];
  owedMinor: string; onboarded30d: number;
}
/** W159's KPI tiles. `uncoveredVillages` is null BY NAME — no table records the cooperative's own village set. */
export interface AmbassadorSummary {
  activeCount: number; villagesCovered: number; uncoveredVillages: null; uncoveredReason: 'tenant_village_set_not_recorded';
  owedThisWeekMinor: string; owedAsOf: string; onboarded30d: number; newMembers30d: number; kioskCount: number; aepsCount: number;
  tierCounts: Record<string, number>; inactive60d: number; total: number;
}
/** The recruit form's member lookup (masked). A person who is NOT a member of this cooperative is never named to it:
 *  `isMember: false` with every other field null. */
export interface AmbassadorCandidate { userId: string | null; displayName: string | null; phoneMasked: string | null; isMember: boolean; ambassadorId: string | null }
/** The recruit / edit review (W2482; with refusals it IS W2481) — the shared chain's review shape, plus the member found. */
export interface AmbassadorReview extends DairyReview { member: AmbassadorCandidate | null }
/** The raw form entries a review is asked about (every value optional; a mistyped one is answered with its refusal). */
export interface AmbassadorReviewInput { phone?: string; tierId?: string; clusterRegionIds?: string[]; mentorAmbassadorId?: string; kioskEnabled?: boolean; aepsEnabled?: boolean; monthlyStipendMinor?: string; trainingCompleted?: boolean }
/** A13 · the weekly earnings run's result (each ambassador paid in its own transaction). */
export type AmbassadorPayoutBatchLine =
  | { ambassadorId: string; outcome: 'paid'; payoutId: string; paidMinor: string; earningCount: number }
  | { ambassadorId: string; outcome: 'nothing_to_pay' }
  | { ambassadorId: string; outcome: 'failed'; code: string };
export interface AmbassadorPayoutBatchResult { batchId: string; attempted: number; paid: number; nothingToPay: number; failed: number; totalPaidMinor: string; lines: AmbassadorPayoutBatchLine[] }
/** One W162 desk row. `referee` is null for an `invited` row ("not yet joined" — no invitee column exists). `reward` is
 *  always `not_configured` (F-11: no reward rule exists on this platform). */
export interface ReferralDeskRow {
  id: string; code: string; status: string; createdAt: string; activatedAt: string | null;
  referrer: { userId: string; displayName: string | null; phoneMasked: string; isAmbassador: boolean };
  referee: { userId: string; displayName: string | null; phoneMasked: string } | null;
  reward: { state: 'not_configured' };
}
/** W162's KPI tiles — a cohort over the last 30 days of invites. `rewardsPaid30dMinor` is null BY NAME. */
export interface ReferralDeskSummary {
  invites30d: number; signedUp30d: number; awaitingActivation: number; activated30d: number;
  rewardsPaid30dMinor: null; rewardsPaidReason: 'reward_rule_not_configured'; byStatus: Record<string, number>; total: number;
}
// --- group lots (FPO pooling, P1-12; PC-56 TENANT-11c) — quantities are decimal STRINGS (≤ 3 dp, integer milli-units on the
// server, never a JS float); money is bigint minor STRINGS (Law 2). The settlement pays every pledger from the REAL sale, in two
// hands (prepare → confirm by a second person).
export type GroupLotStatus = 'pledging' | 'ready' | 'listed' | 'sold' | 'settled' | 'cancelled';
/** The six group-lot statuses (apps/api group-lot.state.ts) — PC-56 STORE-3c: the storefront labels every one in three languages. */
export const GROUP_LOT_STATUSES = Object.freeze(['pledging', 'ready', 'listed', 'sold', 'settled', 'cancelled'] as const);
/** PC-56 STORE-3c · B8 — a group lot as a BUYER may see it (`GET /v1/storefront/group-lots/:id`, `group_lots` flag): a pledger COUNT, never who;
 *  the organisation, never the coordinator; the server's progress in basis points; the listing once listed (its public read prices it). */
export interface StorefrontGroupLot {
  id: string; lotNo: string | null; product: { name: string | null }; targetQuantity: string; pledgedQuantity: string; unitCode: string;
  progressBps: number; pledgerCount: number; pledgeDeadline: string; status: GroupLotStatus; coordinationFeeBps: number;
  currencyCode: string | null; exponent: number | null; listingId: string | null; organisation: { slug: string; name: string } | null;
  cancelReasonCode: string | null;
}
/** A pooled FPO lot as the list prints it. progressBps = pledged ÷ target in integer basis points. */
export interface GroupLot {
  id: string; lotNo: string | null; coordinatorUserId: string; productId: string; targetQuantity: string; pledgedQuantity: string;
  unitCode: string; pledgeDeadline: string; status: GroupLotStatus; coordinationFeeBps: number; progressBps: number; createdAt?: string | null;
  listingId: string | null; listedAt: string | null; soldAt: string | null; saleOrderId: string | null; grossProceedsMinor: string | null; settledAt: string | null;
  extendedOnce: boolean; originalDeadline: string | null; lastNudgedAt: string | null; readyAt: string | null; readyReason: string | null;
  cancelReasonCode: string | null; cancelReasonText: string | null; cancelledAt: string | null; appointed: boolean;
  productName?: string | null; coordinatorShortName?: string | null; memberCount?: number;
  listing?: { id: string; status: string | null } | null;
  auction?: { id: string; auctionNo: string; status: string; endsAt: string } | null;
  viewerIsCoordinator?: boolean;
}
export interface GroupLotPage extends Page<GroupLot> { counts: Partial<Record<GroupLotStatus, number>> | null }
/** A pledge row — the coordinator's / tenant_admin's view only (F-19): short name, masked phone, KYC of the producer role. */
export interface GroupLotPledge {
  id: string; memberShortName: string | null; memberPhoneMasked: string | null; quantity: string; status: 'active' | 'withdrawn' | 'released';
  kycStatus: string | null; kycRole: string | null; createdAt: string; withdrawnAt: string | null; settledShareMinor: string | null;
  recordedByCoordinator: boolean; isMine: boolean;
}
export interface GroupLotSettlementLine { pledgeId: string; quantity: string; shareMinor: string; isMine: boolean; memberShortName: string | null }
export interface GroupLotSettlementView {
  id: string; status: 'prepared' | 'confirmed' | 'refused'; grossMinor: string; feeBps: number; feeMinor: string; netMinor: string; quantity: string; unitCode: string;
  preparedBy: string; preparedAt: string; preparedByMe: boolean; confirmedAt: string | null; confirmReason: string | null;
  refusedAt: string | null; refuseReason: string | null; settlementTxnId: string | null; lines: GroupLotSettlementLine[]; linesRestricted: boolean;
}
export interface GroupLotViewerCan {
  coordinate: boolean; ready: boolean; list: boolean; extend: boolean; nudge: boolean; cancel: boolean; pledgeSelf: boolean; pledgeOnBehalf: boolean;
  withdraw: boolean; prepare: boolean; confirm: boolean; refuse: boolean; confirmBlocked: 'maker' | 'coordinator' | null;
}
export interface GroupLotDetail extends GroupLot {
  myPledge: { quantity: string; status: 'active' | 'withdrawn' | 'released'; createdAt: string; settledShareMinor: string | null } | null;
  /** null for a member — they read progress and their own pledge only (`pledgesRestricted`). */
  pledges: GroupLotPledge[] | null; pledgesRestricted: boolean;
  summary: { activeCount: number; activeQuantity: string; allVerified: boolean | null; withdrawnCount: number } | null;
  settlement: GroupLotSettlementView | null;
  /** B — a pooled figure only from ≥ `needed` confirmed pooled sales of this product; the solo estimate is not built. */
  pooled: { available: boolean; salesCount: number; needed: number; basedOn?: number; pooledPerUnitMinor: string | null; solo: { built: false } };
  nudge: { audienceRule: string; nextAt: string | null; voice: { built: false } };
  viewerCan: GroupLotViewerCan;
}
export interface GroupLotConsentInput { channel: 'voice' | 'otp' | 'written'; mediaId?: string; note?: string }
export interface CreateGroupLotInput {
  productId: string; targetQuantity: string; unitCode: string; pledgeDeadline: string; coordinationFeeBps?: number;
  /** tenant_admin appoints another member; that member's recorded consent is required. */
  coordinatorUserId?: string; consent?: GroupLotConsentInput;
}
/** A1 — omit `farmerUserId` to pledge as yourself; a coordinator records a pledge FOR a member. */
export interface GroupLotPledgeInput { farmerUserId?: string; quantity: string }
export interface GroupLotCancelReason { code: string; defaultName: string; textRequired: boolean }
export interface GroupLotNudgeResult { recipients: number; truncated: boolean; audienceRule: string; nextAt: string | null; voice: { built: false } }
export interface GroupLotPrepared { lot: GroupLot; settlement: { id: string; status: string; grossMinor: string; feeMinor: string; netMinor: string; lines: Array<{ pledgeId: string; quantity: string; shareMinor: string }> } }
export interface GroupLotConfirmed { lot: GroupLot; settlementId: string; movedMinor: string; alreadyConfirmed: boolean; settlementTxnId: string | null }

// --- audit trail (read-only auditor surface — P1-12) ---
/** One append-only audit_log entry (read-only). `id` is a bigint as a string. oldValue/newValue are arbitrary
 *  JSON snapshots of the change. ip/user_agent are intentionally NOT exposed. */
export interface AuditEntry {
  id: string; actorUserId: string | null; actorRole: string | null; action: string;
  entityType: string | null; entityId: string | null; oldValue: unknown; newValue: unknown;
  reason: string | null; requestId: string | null; createdAt: string;
  /** [PC-56 TENANT-9c] false = the row predates 0181 and no writer recorded a role ("not recorded"). */
  actorRoleRecorded?: boolean;
  /** [PC-56 TENANT-9c] the diff paths NOT shown (masked, `••••`); empty on a recorded reveal. */
  maskedFields?: string[];
  /** [PC-56 TENANT-9c] true unless this is the answer to a recorded reveal. */
  masked?: boolean;
}
/** [PC-56 TENANT-9c] the window the trail page ran over — civil days in the cooperative's zone, ≤ 92 days. */
export interface AuditWindow { from: string; to: string; days: number; maxDays: number; zone: string; defaulted: boolean }

// --- AI review queue (human-in-the-loop ops surface — P1-12) ---
export type AiReviewStatus = 'pending' | 'in_review' | 'accepted' | 'rejected';
export type AiReviewQueueKind = 'fraud_flag' | 'low_confidence_grade' | 'price_anomaly' | 'dispute_triage' | 'drift' | 'manual';
/** A human-in-the-loop review item. `inferenceId` links the AI decision under review (null for manual items).
 *  A reviewer claims a pending item then resolves it accepted/rejected; the resolution drives the originating
 *  module server-side. */
export interface AiReviewItem {
  id: string; inferenceId: string | null; queueKind: AiReviewQueueKind | string; priority: number;
  status: AiReviewStatus; reviewerUserId: string | null; decisionNote: string | null;
  resolvedAt: string | null; createdAt?: string | null;
}
export interface EnqueueReviewInput { queueKind: AiReviewQueueKind; priority?: number; subjectType?: string | null; subjectId?: string | null; }
/** PC-56 FOLLOW-1d (D-3): the note is REQUIRED — 20 to 1,000 characters once trimmed (the API's DTO and 0115's ck_ai_review_decision_note). */
export interface ResolveReviewInput { decision: 'accepted' | 'rejected'; note: string; }

// --- unified cross-entity search (P1-14) ---
export type SearchEntityType = 'listings' | 'products';
export type SearchEngine = 'opensearch' | 'postgres';
/** One ranked cross-entity hit. `ref` carries the type-specific source fields (e.g. price for a listing). */
export interface SearchHit { type: SearchEntityType | string; id: string; title: string; createdAt: string; score: number; ref?: Record<string, unknown>; }

// --- education (module 9 — courses/lessons/enrollments) — money is bigint minor STRINGS (Law 2) ---
/** A course (training). `priceMinor` 0 = free. Browse returns published courses. */
export interface Course {
  id: string; instructorId: string; defaultTitle: string; topicId: string | null; audienceRoleIds: string[];
  level: string; priceMinor: string; currencyCode: string; certEnabled: boolean; coverMediaId: string | null;
  status: string; createdAt?: string;
  /* PC-56 TENANT-7a · the desk's memory (migration 0170) and the registry decoration every read carries. */
  isPlatformLibrary?: boolean;
  submittedAt?: string | null; submittedBy?: string | null;
  reviewedAt?: string | null; reviewedBy?: string | null; reviewNote?: string | null;
  publishedAt?: string | null; archivedAt?: string | null;
  topicCode?: string | null; topicName?: string | null; lessonCount?: number | null;
  /** The price as MAJOR text at the currency's own scale, computed by the API — the console never divides money. */
  priceMajor?: string | null;
}

/* ================================================================================================================= */
/* PC-56 TENANT-7a · W178 / W179 / W416 + the course form and mutate chains                                          */
/* ================================================================================================================= */

/** The form as a person fills it: a topic CODE, a price in MAJOR units at the tenant's scale, a flag as text. */
export interface CourseFormInput { defaultTitle?: string; topicCode?: string; level?: string; priceMajor?: string; certEnabled?: string; coverMediaId?: string }
export interface CourseTopic { id: string; code: string; name: string }
export interface CourseStats { courseId: string; learners: number; completed: number; certificates: number }
export interface CourseDesk {
  byStatus: Record<'draft' | 'review' | 'published' | 'paused' | 'archived', number>;
  libraryPublished: number;
  learners30d: number; completions30d: number; certificates30d: number; certificatesLifetime: number;
  windowDays: number;
  topics: CourseTopic[];
}
export const COURSE_ACTS = ['submit', 'publish', 'return', 'pause', 'resume', 'archive'] as const;
export type CourseAct = (typeof COURSE_ACTS)[number];
export type CourseActRefusal = 'NO_PERMISSION' | 'NOT_OWNER' | 'ILLEGAL_FROM_STATUS' | 'GATE_NOT_PASSED' | 'MAKER_IS_CHECKER' | 'REASON_REQUIRED';
export interface CourseActVerdict { act: CourseAct; allowed: boolean; refusals: CourseActRefusal[]; to: string }
export type CourseGateState = 'pass' | 'fail' | 'not_measured';
export interface CourseGateCheck { code: string; state: CourseGateState; /** set on the per-language `SUBTITLES` check (7b) */ lang?: string | null; measured: { met: number; of: number } | null; named: string[]; declared: Record<string, string> | null }
export interface CourseGate { ready: boolean; checks: CourseGateCheck[]; blocking: string[] }
export interface CourseActs { course: Course; gate: CourseGate; acts: CourseActVerdict[]; stats: CourseStats | null }
/** The shared FORM pattern's review (6d-4's shape, lifted to `shared/form-review` by 7a). Structurally `DairyReview`. */
export interface FormReview {
  ready: boolean;
  fields: Array<{ name: string; entered: string | null; stored: string | null; normalised: boolean }>;
  refusals: Array<{ field: string | null; code: string }>;
  diff: Array<{ field: string; before: string | null; after: string | null }> | null;
  entityType: string;
}
/** A lesson within a course. `contentKind` ∈ video|pdf|article|quiz|live|audio. `quiz` is an opaque JSON payload
 * (parsed defensively client-side). `mediaId` resolves to a presigned URL via the media resource.
 * PC-56 TENANT-7b (migration 0171): the lesson's own `status` (draft | ready), its audio-only twin, its thumbnail as a
 * second into its own video, its chapter marks and — for a quiz — the certificate threshold. */
export interface CourseLesson {
  id: string; courseId: string; moduleNo: number; lessonNo: number; defaultTitle: string; contentKind: string;
  mediaId: string | null; body: string | null; durationSecs: number | null; quiz: unknown | null; createdAt?: string;
  status?: LessonStatus; readyAt?: string | null; readyBy?: string | null;
  siblingLessonId?: string | null; thumbnailFrameSecs?: number | null; chapters?: LessonChapter[]; quizPassingPct?: number | null;
}
export type LessonStatus = 'draft' | 'ready';
export interface LessonChapter { at: number; title: string }

/* ================================================================================================================= */
/* PC-56 TENANT-7b · W411 / W412 / W413 + the lesson-form, lesson-mutate and quiz-form chains                        */
/* ================================================================================================================= */

/** The lesson form as a person fills it: clocks as `mm:ss`, chapters as lines, ids as typed. */
export const LESSON_FORM_FIELDS = ['moduleNo', 'defaultTitle', 'contentKind', 'mediaId', 'body', 'duration', 'siblingLessonId', 'thumbnailAt', 'chapters'] as const;
export type LessonFormInput = Partial<Record<(typeof LESSON_FORM_FIELDS)[number], string>>;
export const SUBTITLE_FORM_FIELDS = ['languageCode', 'body', 'reviewed'] as const;
export type SubtitleFormInput = Partial<Record<(typeof SUBTITLE_FORM_FIELDS)[number], string>>;
/** W413's form: the question, up to six options with an explanation each, the answer as an option NUMBER, the threshold. */
export const QUIZ_MAX_OPTIONS = 6;
export const QUESTION_FORM_FIELDS = ['q', 'opt1', 'opt2', 'opt3', 'opt4', 'opt5', 'opt6', 'expl1', 'expl2', 'expl3', 'expl4', 'expl5', 'expl6', 'answer', 'passingPct'] as const;
export type QuestionFormInput = Partial<Record<(typeof QUESTION_FORM_FIELDS)[number], string>>;
export const LESSON_ACTS = ['ready', 'reopen', 'move_up', 'move_down'] as const;
export type LessonAct = (typeof LESSON_ACTS)[number];
export type LessonActRefusal = 'NO_PERMISSION' | 'NOT_OWNER' | 'COURSE_ARCHIVED' | 'ILLEGAL_FROM_STATUS' | 'HOLLOW' | 'MEDIA_NOT_CLEAN' | 'QUIZ_EXPLANATIONS_MISSING' | 'QUIZ_THRESHOLD_MISSING' | 'AT_TOP' | 'AT_BOTTOM' | 'REASON_REQUIRED';
export interface LessonActVerdict { act: LessonAct; allowed: boolean; refusals: LessonActRefusal[]; to: LessonStatus | null }
/** What the media boundary knows about a lesson's file: kind, MIME, bytes, and the SCAN state — the only pipeline this platform runs on it. */
export interface LessonMediaFacts { id: string; kind: string; scanStatus: string; mimeType: string; bytes: string; durationSecs: number | null }
export interface LessonStats { lessonId: string; started: number; completed: number }
export interface LessonView { lesson: CourseLesson; position: number; subtitles: Record<string, 'draft' | 'reviewed'>; stats: LessonStats | null }
export interface CourseOutline { course: Course; lessons: LessonView[]; languages: string[]; canEdit: boolean; gate: CourseGate }
export interface SubtitleTrack { id: string; lessonId: string; languageCode: string; status: 'draft' | 'reviewed'; bodyLength: number; reviewedAt: string | null; reviewedBy: string | null; updatedAt: string | null }
export interface LessonRecord extends LessonView {
  course: Course; moduleSize: number; media: LessonMediaFacts | null;
  sibling: { id: string; defaultTitle: string } | null; pairedWith: { id: string; defaultTitle: string } | null;
  tracks: SubtitleTrack[]; languages: string[]; acts: LessonActVerdict[]; canEdit: boolean;
  quiz: { questions: number; missingExplanations: Array<{ question: number; option: number }> } | null;
  audioLessons: Array<{ id: string; defaultTitle: string; position: string; pairedWith: string | null }>;
  form: Record<string, string>;
}
/* ================================================================================================================= */
/* PC-56 TENANT-7c · W414 / W415 + the live-form and live-mutate chains — THE LIVE CLASS                                */
/* ================================================================================================================= */

export type LiveStatus = 'scheduled' | 'live' | 'ended' | 'cancelled';
export const LIVE_BOXES = ['upcoming', 'past', 'mine', 'all'] as const;
export type LiveBox = (typeof LIVE_BOXES)[number];
/** The live form as a person fills it: a date `YYYY-MM-DD` and a wall-clock `HH:MM` IN THE COOPERATIVE'S ZONE (the
 *  database resolves the instant), minutes, a capacity, the join link, two checkboxes (`1`). */
export const LIVE_FORM_FIELDS = ['courseId', 'title', 'date', 'time', 'durationMins', 'capacity', 'joinUrl', 'remind', 'clashAccepted'] as const;
export type LiveFormInput = Partial<Record<(typeof LIVE_FORM_FIELDS)[number], string>>;
export const LIVE_ACTS = ['start', 'end', 'cancel', 'attendance', 'recording', 'to_lesson'] as const;
export type LiveAct = (typeof LIVE_ACTS)[number];
export type LiveActRefusal = 'NO_PERMISSION' | 'NOT_HOST' | 'COURSE_ARCHIVED' | 'ILLEGAL_FROM_STATUS' | 'PROVIDER_NOT_CONFIGURED' | 'TOO_EARLY' | 'BEFORE_START'
  | 'ATTENDANCE_REQUIRED' | 'ATTENDANCE_INVALID' | 'MEDIA_REQUIRED' | 'MEDIA_UNKNOWN' | 'MEDIA_KIND_MISMATCH' | 'MEDIA_NOT_CLEAN' | 'RECORDING_REQUIRED' | 'LESSON_EXISTS' | 'REASON_REQUIRED';
export interface LiveActVerdict { act: LiveAct; allowed: boolean; refusals: LiveActRefusal[]; to: LiveStatus | null }
/** The class row. `scheduledAt` is the START instant (UTC ISO); the wall-clock in the cooperative's zone rides beside it on every read. */
export interface LiveClass {
  id: string; hostUserId: string; channelId: string | null; courseId: string | null; title: string; topicId: string | null;
  scheduledAt: string; durationMins: number; capacity: number | null; joinUrl: string | null; clashAccepted: boolean; remind: boolean;
  status: LiveStatus; playbackUrl: string | null; recordingMediaId: string | null; recordingAttachedAt: string | null; recordingLessonId: string | null;
  startedAt: string | null; endedAt: string | null; cancelledAt: string | null;
  attendanceCount: number | null; attendanceRecordedAt: string | null; attendanceRecordedBy: string | null; createdAt?: string;
}
export interface LiveClassListItem {
  session: LiveClass; localDate: string; localTime: string; timezone: string; registered: number;
  course: { id: string; defaultTitle: string } | null;
}
export type ReminderKind = 'day' | 'hour' | 'soon';
export interface LiveClassView extends LiveClassListItem {
  course: { id: string; defaultTitle: string; status: string } | null;
  window: { opensAt: string; closesAt: string };
  joinVisible: boolean; isHost: boolean; privileged: boolean; canEdit: boolean; registeredSelf: boolean; providerConfigured: boolean;
  acts: LiveActVerdict[];
  recording: LessonMediaFacts | null;
  recordingLesson: { id: string; defaultTitle: string; position: string } | null;
  reminders: Array<{ kind: ReminderKind; sentAt: string; recipients: number }>;
  form: Record<string, string>;
}

/* ================================================================================================================= */
/** PC-56 TENANT-7d · THE INSTRUCTOR (W410 · W419 + the instructor-form, instructor-mutate and studio-form chains).
 *  `isVerified` is a TRUST fact: written only by the desk's `verify`/`unverify` acts (maker ≠ checker), on at least one
 *  ACCEPTED credential. `rating` is typed `null` — nothing on this platform records one. */
export type InstructorVisibility = 'public' | 'private';
export interface Instructor {
  id: string; userId: string; bio: string | null; royaltyBps: number; isVerified: boolean; createdAt?: string;
  displayName: string | null; languages: string[]; visibility: InstructorVisibility;
  verifiedAt: string | null; verifiedBy: string | null; verificationNote: string | null;
}
export type CredentialStatus = 'submitted' | 'accepted' | 'rejected' | 'withdrawn';
export interface InstructorCredential {
  id: string; instructorId: string; title: string; issuer: string | null; yearAwarded: number | null; documentMediaId: string;
  status: CredentialStatus; submittedAt: string; reviewedAt: string | null; reviewedBy: string | null; reviewNote: string | null;
}
export const PROFILE_FORM_FIELDS = ['displayName', 'bio', 'languages', 'visibility'] as const;
export type ProfileFormInput = Partial<Record<(typeof PROFILE_FORM_FIELDS)[number], string>>;
export const CREDENTIAL_FORM_FIELDS = ['title', 'issuer', 'yearAwarded', 'documentMediaId'] as const;
export type CredentialFormInput = Partial<Record<(typeof CREDENTIAL_FORM_FIELDS)[number], string>>;
export const INSTRUCTOR_ACTS = ['verify', 'unverify', 'accept', 'reject', 'withdraw'] as const;
export type InstructorAct = (typeof INSTRUCTOR_ACTS)[number];
export type InstructorActRefusal = 'NO_PERMISSION' | 'NOT_DESK' | 'NOT_OWNER' | 'MAKER_IS_CHECKER' | 'PLATFORM_INSTRUCTOR' | 'ALREADY_VERIFIED' | 'NOT_VERIFIED' | 'NO_ACCEPTED_CREDENTIAL'
  | 'CREDENTIAL_REQUIRED' | 'CREDENTIAL_UNKNOWN' | 'ILLEGAL_FROM_STATUS' | 'DOCUMENT_NOT_CLEAN' | 'LAST_ACCEPTED_CREDENTIAL' | 'REASON_REQUIRED';
export interface InstructorActVerdict { act: InstructorAct; allowed: boolean; refusals: InstructorActRefusal[]; to: CredentialStatus | 'verified' | 'unverified' | null; credentialId: string | null }
export type CompletenessCheck = 'bio' | 'languages' | 'credentialFiled' | 'credentialAccepted' | 'verified';
export interface CredentialView { credential: InstructorCredential; document: { kind: string; scanStatus: string; mimeType: string } | null }
export interface InstructorView {
  instructor: Instructor; name: string | null; isSelf: boolean; privileged: boolean;
  credentials: CredentialView[];
  completeness: Array<{ check: CompletenessCheck; done: boolean }>;
  acts: InstructorActVerdict[];
  languages: Array<{ code: string; nameEnglish: string; nameNative: string }>;
  form: Record<string, string>;
  rating: null;
}
export interface InstructorListItem { instructor: Instructor; fullName: string | null; pendingCredentials: number; acceptedCredentials: number; courses: number }
/** W410's facts. `watchSecondsLifetime` is a bigint as text; there is no "this month" for watch time (lesson_progress has no timestamp). */
export interface StudioFacts { learnersWindow: number; learnersLifetime: number; watchSecondsLifetime: string; certificatesLifetime: number; upcomingClasses: number; nextClass: { id: string; title: string; scheduledAt: string; localDate: string; localTime: string } | null }
export interface CourseTemplateSummary { code: string; title: string; topicCode: string; level: string }
export interface StudioView {
  instructor: InstructorView | null; windowDays: number; facts: StudioFacts | null;
  courses: Array<Course & { stats: CourseStats | null }>; byStatus: Record<string, number>; templates: CourseTemplateSummary[];
}
export interface CourseTemplate extends CourseTemplateSummary { id: string; outline: unknown; platform: boolean }

// --- PC-56 TENANT-7d-money · THE EARNINGS (W418). Every money figure is a bigint-as-text of MINOR units at `minorUnits`;
// the console formats, never computes. One tile per currency — never a mixed total (6e-1). ---
export type RoyaltyLineState = 'paid_to_wallet' | 'held_pending_agreement' | 'released';
export interface EarningsFigure { currencyCode: string; minorUnits: number; gross: string; instructor: string; tenant: string; platform: string; held: string; heldLines: number; released: string; purchases: number }
export interface EarningsTile { currencyCode: string; minorUnits: number; lifetime: EarningsFigure; mtd: EarningsFigure | null; paidOut: string; pending: string; available: string }
export type AgreementStatus = 'offered' | 'accepted' | 'declined' | 'superseded';
export type AgreementAct = 'accept' | 'decline' | 'supersede';
export interface InstructorAgreement { id: string; version: number; status: AgreementStatus; instructorShareBps: number; tenantShareBps: number; platformShareBps: number; offeredAt: string; acceptedAt: string | null; termsNote: string | null; offeredBy: string; acceptedBy: string | null }
export type RoyaltyRuleStatus = 'proposed' | 'active' | 'rejected' | 'superseded';
export interface RoyaltyRule { id: string; source: 'tenant' | 'platform'; instructorShareBps: number; tenantShareBps: number; platformShareBps: number; status: RoyaltyRuleStatus; proposedBy: string | null; proposedAt: string; decidedBy: string | null; decidedAt: string | null; decisionNote: string | null; effectiveFrom: string | null }
export interface CourseEarningsRow { courseId: string; title: string; status: string; priceMinor: string; currencyCode: string; minorUnits: number | null; enrollments: number; paid: number; gross: string; instructor: string; tenantPlatform: string }
export interface RoyaltyPayoutRow { id: string; status: string; amountMinor: string; currencyCode: string; batchId: string | null; batchStatus: string | null; createdAt: string; failureCode: string | null }
export type RoyaltyPayoutRefusal = 'AGREEMENT_NOT_ACCEPTED' | 'AMOUNT_INVALID' | 'CURRENCY_UNKNOWN' | 'ROYALTY_INSUFFICIENT' | 'NOT_INSTRUCTOR';
export type EarningsRefusedByName = 'monthlyLaneClock' | 'refunds' | 'cachedFigures' | 'retry';
export interface EarningsView {
  instructor: { id: string; userId: string; name: string | null; royaltyBps: number; isSelf: boolean };
  privileged: boolean;
  timezone: string; today: string; monthStart: string;
  splitFlagOn: boolean;
  agreement: { current: InstructorAgreement | null; offered: InstructorAgreement | null; history: InstructorAgreement[] };
  rule: RoyaltyRule | null;
  tiles: EarningsTile[];
  courses: CourseEarningsRow[];
  payouts: RoyaltyPayoutRow[];
  bankAccounts: Array<{ id: string; label: string; verified: boolean }>;
  payoutRefusals: Array<{ currencyCode: string; refusals: RoyaltyPayoutRefusal[] }>;
  refusedByName: readonly EarningsRefusedByName[];
}
export interface EarningsStatementLine { id: string; occurredAt: string; courseId: string; courseTitle: string | null; enrollmentId: string; currencyCode: string; minorUnits: number; gross: string; instructor: string; tenant: string; platform: string; instructorShareBps: number; state: RoyaltyLineState; ledgerTxnId: string; releasedAt: string | null }
export interface RoyaltyPayoutInput { amountMinor: string; currencyCode: string; bankAccountId: string }
export interface RoyaltyPayoutReview { ready: boolean; refusals: RoyaltyPayoutRefusal[]; available: string | null; held: string | null; currencyCode: string; amountMinor: string; purpose: 'course_royalty'; ridesBatch: true; agreementVersion: number | null }
export interface RoyaltyRuleView { inForce: RoyaltyRule | null; platformDefault: RoyaltyRule | null; history: RoyaltyRule[]; canPropose: boolean; splitFlagOn: boolean }
export const TEMPLATE_FORM_FIELDS = ['templateCode', 'title'] as const;
export type TemplateFormInput = Partial<Record<(typeof TEMPLATE_FORM_FIELDS)[number], string>>;

/** The caller's own enrollment in a course (progress + completion + certificate). */
export interface Enrollment {
  id: string; courseId: string; learnerUserId: string; paymentId: string | null; progressPct: number;
  completedAt: string | null; certificateMediaId: string | null; createdAt?: string;
}
/** Per-lesson progress within an enrollment. */
export interface LessonProgress { lessonId: string; completedAt: string | null; secondsWatched: number; quizScore: number | null; }

// --- learning resources / tips (creator-content; P-20 tips + crop hub) ---
/** A curated learning resource (tip / article / video / blog / post / audio). `box=browse` returns only
 * APPROVED resources (server-enforced). `body` is inline text; `externalUrl`/`mediaId` is the asset. `topicId`
 * is a catalogue topic id; `topicName` is the server-resolved label for it (null when it doesn't resolve —
 * never fabricated). Read-only for the app. */
export type ResourceKind = 'video' | 'blog' | 'post' | 'audio' | 'article';
export interface LearningResource {
  id: string; channelId: string | null; ownerUserId: string; kind: ResourceKind; title: string;
  externalUrl: string | null; mediaId: string | null; topicId: string | null; topicName?: string | null; languageCode: string | null;
  body: string | null; status: string; reviewedBy?: string | null; reviewedAt?: string | null; createdAt?: string;
}

/** Editorial crop-agronomy calendar (P1-5). A reference growth-stage timeline for a crop/season, optionally
 * region-scoped. `stages` are stored editorial content (name + day window + optional advisory); the app renders
 * only what the server returns. NOT personalised to a farm (variety/price/soil-moisture stay omitted, §13). */
export interface CropCalendarStage { name: string; dayFrom: number; dayTo: number; advisory: string | null; }
export interface CropCalendar {
  id: string; cropName: string; season: string; regionId: string | null; regionName: string | null;
  durationDaysMin: number; durationDaysMax: number; stages: CropCalendarStage[]; source: string | null;
}

// --- AI assistant (P-20 AI-chat) — ASSUMED contract; no farmer-facing endpoint is live yet (flagged) ---
/** One turn of the assistant's reply. `sessionId` threads a conversation; `citations` are optional source links
 * the server attaches (the app renders only what the server returns — never fabricates an answer). */
export type AssistantStatus = 'answered' | 'needs_review' | 'blocked';
export interface AssistantReply { reply: string; sessionId: string; status?: AssistantStatus; citations?: Array<{ title: string; url?: string }>;
  /** PC-56 TENANT-12 (F-7, additive): the registered model + version that produced `reply` — print the AI disclosure with them; NULL when no model answered. */
  modelCode?: string | null; modelVersion?: string | null; }

// --- govt schemes (module — global scheme catalogue + the caller's applications + DBT) — money bigint STRINGS (Law 2) ---
/** A government scheme (GLOBAL catalogue). `benefitSummary`/`eligibilityRules` are opaque JSON the app renders/
 * evaluates server-side; `requiredDocTypeIds` lists doc types to attach; `processingFeeMinor` is bigint minor. */
export interface Scheme {
  id: string; code: string; name: string; authorityId: string; categoryId: string;
  benefitSummary: Record<string, unknown>; eligibilityRules: Record<string, unknown>; requiredDocTypeIds: string[];
  applicationWindow: Record<string, unknown> | null; applicableRegionIds: string[]; processingFeeMinor: string;
  version: number; isActive: boolean; createdAt?: string;
}
export interface SchemeAuthority { id: string; name: string; level: string; regionId: string | null; }
/** The deterministic, explainable eligibility result (PRD right-to-explanation): server-evaluated. */
export interface EligibilityResult { eligible: boolean; reasons: string[]; }
export type ApplicationStatus = 'draft' | 'submitted' | 'under_verification' | 'clarification_needed' | 'approved' | 'rejected' | 'disbursed' | 'closed' | 'appealed';
/** The caller's OWN scheme application (server resolves the applicant — no IDOR). `formData` is the submitted
 * answers (incl. attached document refs); `eligibilityCheck` is the stored result at apply time. */
export interface SchemeApplication {
  id: string; schemeId: string; schemeVersion: number; applicantUserId: string; assistedBy: string | null;
  status: ApplicationStatus; formData: Record<string, unknown>; govtAppRef: string | null;
  eligibilityCheck: Record<string, unknown> | null; submittedAt: string | null; decidedAt: string | null;
  rejectionReason: string | null; createdAt?: string;
}
/** A supporting document attached to a scheme application (P1-16). `mediaId` is a clean media-pipeline asset;
 *  `docTypeId` is one of the scheme's required doc types (null = supplementary). No raw file here, only the ref. */
export interface SchemeApplicationDocument {
  id: string; applicationId: string; mediaId: string; docTypeId: string | null; note: string | null;
  uploadedBy: string; createdAt: string;
}
/** An observed PFMS/DBT credit against an application. `amountMinor` is bigint minor (Law 2). Read-only for the app. */
export interface DbtTransfer {
  id: string; applicationId: string | null; userId: string; schemeId: string; amountMinor: string;
  instalmentNo: number | null; creditedOn: string; pfmsRef: string | null; createdAt?: string;
}

// --- support tickets (P-22 help/complaint) ---
export type TicketSeverity = 'P0' | 'P1' | 'P2' | 'P3';
export type TicketStatus = 'open' | 'pending_customer' | 'pending_internal' | 'escalated' | 'resolved' | 'closed' | 'reopened';
/** The caller's OWN support ticket. SLA due-times are server-set from severity; the app shows them read-only.
 * `csatScore` is the caller's satisfaction rating once resolved. No money here. */
export interface SupportTicket {
  id: string; ticketNo: string; requesterUserId: string | null; channel: string; categoryId: string | null;
  severity: TicketSeverity; subject: string | null; status: TicketStatus; assigneeUserId: string | null;
  conversationId: string | null; slaFirstResponseDue: string | null; slaResolutionDue: string | null;
  firstRespondedAt: string | null; resolvedAt: string | null; csatScore: number | null; createdAt?: string;
}
/** GET /v1/support/tickets/:id/thread (screen 520) — lazily creates (server-side, first call) or returns the
 * existing `conversations` row linked to this ticket. The caller then drives the actual two-way chat via the
 * EXISTING communication conversations/:id/messages GET/POST (this is glue only, never a second chat system). */
export interface SupportThread { conversationId: string; }

// --- self-serve onboarding (KV-BL-066, screens 04/433 role picker) ---
/** POST /v1/onboarding/roles result. `alreadyGranted` is true on a repeat/idempotent call (the role was already
 * held) — same 200, no duplicate grant. `roles` is the caller's full active-role list in this tenant, post-grant,
 * so the app can refresh its local role state without a second round-trip. */
export interface OnboardRoleResult { roleCode: string; alreadyGranted: boolean; roles: string[]; }

// --- DPDP privacy (P-23 data-download / account-delete / change-phone) — ASSUMED contracts (endpoints not live) ---
/** A data-subject request (export or erasure). `status` is server-driven (pending→processing→ready/done). The app
 * only submits + reflects status — it never produces the export itself (the server compiles it; Law 11). */
/** A data-subject request as its person reads it. PC-56 STORE-4a (founder D2): an EXPORT request carries `export` — the export plane's live job
 *  (dataset `identity.dpdp_person`, readable by its requester only): `queued` with `standing` (position + an honest ETA), `ready` with the
 *  `receipt` (file, rows, sha256, generated-at, requester) and `download.kind = 'available'` (mint a 15-minute link with `exportsPlane.mintLink`,
 *  fetch through `exportsPlane.openDownload` — every fetch logged), `expired` after the retention, `failed` with its code. A DELETION request
 *  carries `coolingEndsAt` (90 days, founder D3). `readyAt` / `downloadUrl` were never served (survey C-9) and are kept optional only for old
 *  callers. */
export interface PrivacyRequest {
  id: string; kind: 'export' | 'deletion'; status: string; coolingEndsAt?: string | null; requestedAt?: string | null;
  export?: PrivacyExportState | null;
  /** @deprecated never served (survey C-9) — read `export`. */ readyAt?: string; /** @deprecated never served — read `export`. */ downloadUrl?: string | null;
}
export interface PrivacyExportState {
  jobId: string; status: ExportJobStatus; standing: ExportStanding | null; receipt: ExportReceipt | null; download: ExportDownloadState;
  failure: { code: ExportFailureCode | string; detail: string | null } | null; expiresAt: string | null; generatedAt: string | null;
}
/** PC-56 STORE-4a · B1 (founder D1) — `GET /v1/privacy/commitments`: what stands between the caller and a deletion request, across every
 *  organisation (money as bigint minor-unit STRINGS in `currencyCode` — null when nothing is held anywhere; `multiCurrency` when more than one
 *  currency holds money — the figures then describe the largest). `retentionYears` is the platform setting (null → print no number). */
export interface PrivacyCommitments {
  openOrders: number; escrowMinor: string; walletMinor: string; currencyCode: string | null; multiCurrency: boolean;
  invoiceCount: number; blocked: boolean; retentionYears: number | null; coolingDays: number;
}
/** PC-56 STORE-4a · B6 — the privacy acts' named refusals (`DSR_BLOCKED` 409 carries the same figures in `details`). */
export const PRIVACY_REFUSAL_CODES = Object.freeze(['DSR_BLOCKED'] as const);
export type PrivacyRefusalCode = (typeof PRIVACY_REFUSAL_CODES)[number];
/** A DPDP consent record: whether the caller has granted a given processing purpose (append-only server-side). */
export interface ConsentRecord { purposeCode: string; granted: boolean; updatedAt?: string; version?: string | null; channel?: string | null; }
/** PC-56 HOTFIX-6 · B5 — `POST /v1/consents` answers the notice version the decision was stamped with. */
export interface ConsentGrantResult { ok: boolean; version: string }

// --- land parcels (P-22 farm details) ---
/** A land parcel the farmer owns/farms. `area` is a decimal STRING in `areaUnit` (e.g. acre) — not money. */
export interface LandParcel {
  id: string; ownerUserId: string; regionId: string | null; surveyNo: string | null; bhulekhRef: string | null;
  area: string; areaUnit: string; irrigationTypeId: string | null; boundaryGeojson: Record<string, unknown> | null;
  verificationStatus: string; isTenantFarmed: boolean; createdAt?: string;
}

// --- tenancy + tenant-admin-lite (P-17) — money is bigint minor STRINGS (Law 2) ---
/** A subscription plan (read-only catalogue). All *Minor are bigint minor strings. */
export interface Plan {
  id: string; code: string; version: number; defaultName: string; countryCode: string; currencyCode: string;
  monthlyPriceMinor: string; annualPriceMinor: string; setupFeeMinor: string; isPublic: boolean; isActive: boolean;
  limits: Record<string, string>; createdAt?: string;
}
/** The tenant's subscription (status drives apply/pending UX). */
export interface Subscription {
  id: string; tenantId: string; planId: string; status: string; billingCycle: string; priceMinor: string;
  currencyCode: string; currentPeriodStart: string | null; currentPeriodEnd: string | null; cancelAtPeriodEnd: boolean; createdAt?: string;
}
/** A role assignment (the tenant's roster + approval queue). Pending = not yet approved (approvedAt null). */
export interface RoleAssignment { id: string; userId: string; roleId?: string; roleCode: string; kycStatus: string; isActive: boolean; approvedAt: string | null; }
/** A role in the tenant's catalogue. `scope:'platform'` roles are NOT assignable via the tenant API (Law 11). */
export interface RoleDef { id: string; code: string; defaultName: string; scope: 'tenant' | 'platform'; requiresKyc: boolean; requiresApproval: boolean; moduleCode: string | null; isActive: boolean; }
/** A permission in the catalogue (for the role→permission matrix). */
export interface PermissionDef { code: string; defaultName: string; moduleCode: string | null; }
/** Assign a role to a member. `roleData` carries role-specific config (e.g. region scoping). */
export interface AssignRoleInput { userId: string; roleCode: string; roleData?: Record<string, unknown>; }
/** A per-assignment permission override (grant or deny one permission). */
/** PC-56 TENANT-SW-c (F-15): `reason` (10–500) is REQUIRED; `expiresAt` optional. A money / PII GRANT answers `status: 'proposed'`. */
export interface StaffOverrideInput { userTenantRoleId: string; permissionCode: string; isGranted: boolean; reason: string; expiresAt?: string }
export interface StaffOverrideResult { ok: boolean; status: 'applied' | 'proposed'; proposalId: string | null }
/** The tenant's own analytics dashboard over a window. All money is bigint minor STRINGS (Law 2). */
export interface TenantAnalytics {
  windowFrom: string; windowTo: string; currencyCode: string;
  gmvMinor: string; orders: number; commissionMinor: string; platformFeeMinor: string;
  refundedOrders: number; activeListings: number; disputesOpen: number; payoutsPaidMinor: string;
  /** Tenant-wide per-impression listing views (P1-15), real and fed by the event pipeline; 0 until views land. */
  listingViews: number;
  topProducts: { productId: string; quantity: string; salesMinor: string }[];
  topSellers: { sellerUserId: string; orders: number; salesMinor: string }[];
}
/** A tenant→audience broadcast (status queued→sending→sent; counts reflect enqueued recipients). */
// [PC-56 TENANT-8e] `TenantBroadcast` moved below (the broadcast plane): `recipientCount` / `sentCount` were copies the handler
// wrote (`markSent(total, total)`) and are gone — the counts are the delivery log's (`BroadcastCounts`).

// --- tenant self-config (P1-10): commission-rules / delivery-zones / settings (branding+languages) ---
// Money rules stay SERVER-authoritative: the app never computes a fee — it only reads/edits the rule rows.
// All *Minor are bigint minor STRINGS (Law 2). `scope:'platform'` rows are read-only inherited defaults (Law 11).
/** A commission rule. Platform rows (scope 'platform') are the admin realm's defaults — read-only here. PC-56 TENANT-SW-a: a tenant row's
 *  `platformShareBps` is the tenant's PLAN floor (never set by the tenant); `status` says whether it is in force today. */
export interface CommissionRule {
  id: string; scope: 'platform' | 'tenant'; categoryId: string | null; source: string | null; sellerRoleId: string | null;
  rateBps: number; fixedMinor: string; capMinor: string | null; platformShareBps: number; chargedTo: 'seller' | 'buyer';
  priority: number; effectiveFrom: string | null; effectiveTo: string | null; isActive: boolean;
  proposalId?: string | null; deactivationProposalId?: string | null; createdAt?: string; status?: 'in_force' | 'scheduled' | 'ended' | 'inactive';
}
/** PC-56 TENANT-SW-a · a PROPOSED tenant commission rule (owner + checker). There is NO platformShareBps: the platform's share is the
 *  plan's (the API refuses the field by name). `effectiveFrom` must be ≥ the next IST midnight + 7 days (`commissionPolicy().earliestEffectiveFrom`). */
export interface CreateCommissionRuleInput {
  categoryId?: string | null; source?: 'direct' | 'auction' | 'requirement' | 'subscription' | null; sellerRoleId?: string | null;
  rateBps: number; fixedMinor?: string; capMinor?: string | null;
  chargedTo?: 'seller' | 'buyer'; priority?: number; effectiveFrom: string; effectiveTo?: string | null; reason: string;
}
export type CommissionProposalStatus = 'proposed' | 'confirmed' | 'refused' | 'expired' | 'applied';
export interface CommissionRuleProposal {
  id: string; kind: 'create' | 'deactivate'; status: CommissionProposalStatus; targetRuleId: string | null; ruleId: string | null;
  rule: { categoryId: string | null; source: string | null; sellerRoleId: string | null; rateBps: number | null; fixedMinor: string | null; capMinor: string | null;
    chargedTo: 'seller' | 'buyer' | null; priority: number | null; effectiveTo: string | null; platformShareBps?: number } | null;
  effectiveFrom: string; reason: string; proposedBy: string; proposedAt: string; expiresAt: string;
  confirmedBy: string | null; confirmedAt: string | null; refusedBy: string | null; refusedAt: string | null; refuseReason: string | null;
  expiredAt: string | null; appliedAt: string | null; createdAt: string; canConfirm: boolean; canRefuse: boolean; isMine: boolean;
}
export interface CommissionPolicy { platformShareBps: number; platformShareSource: 'plan_floor'; earliestEffectiveFrom: string; noticeDays: number; proposalTtlDays: number; today: string }
export interface CommissionResolution {
  facts: { categoryId: string | null; sellerRoleId: string | null; source: string | null }; onDate: string; winner: CommissionRule | null;
  after: { onDate: string; proposed: boolean; winner: CommissionRule | null } | null;
}
/** A delivery zone. PC-56 TENANT-SW-a: `orders30d` is a real count of orders placed in it (orders.delivery_zone_id). */
export interface DeliveryZone {
  id: string; defaultName: string; pincodes: string[]; regionIds: string[]; chargeDefinitionId: string | null; isActive: boolean; createdAt?: string | null; orders30d?: number;
}
/** PC-56 TENANT-SW-a · zone changes are PROPOSED (lead) and CONFIRMED by a different tenant_admin. */
export type ProposeZoneInput =
  | { kind: 'create'; defaultName: string; pincodes?: string[]; regionIds?: string[]; chargeDefinitionId?: string | null; reason: string }
  | { kind: 'repoint_fee'; zoneId: string; chargeDefinitionId: string | null; reason: string }
  | { kind: 'deactivate' | 'activate'; zoneId: string; reason: string };
export interface DeliveryZoneProposal {
  id: string; kind: 'create' | 'repoint_fee' | 'deactivate' | 'activate'; zoneId: string; status: 'proposed' | 'confirmed' | 'refused' | 'expired';
  defaultName: string | null; pincodes: string[] | null; regionIds: string[] | null; chargeDefinitionId: string | null; reason: string;
  proposedBy: string; proposedAt: string; expiresAt: string; confirmedBy: string | null; confirmedAt: string | null; refusedBy: string | null;
  refusedAt: string | null; refuseReason: string | null; expiredAt: string | null; createdAt: string; canConfirm: boolean; canRefuse: boolean; isMine: boolean;
}
/** Input to create a delivery zone — now a proposal of kind 'create'. */
export interface CreateDeliveryZoneInput { defaultName: string; pincodes?: string[]; regionIds?: string[]; chargeDefinitionId?: string | null; reason: string; }
/** The direct coverage edit: name / pincodes / regions with a reason. The fee and the active state move only by proposal. */
export interface UpdateDeliveryZoneInput { defaultName?: string; pincodes?: string[]; regionIds?: string[]; reason: string; }
export interface ZoneServiceability { pincode: string; serviceable: boolean; zones: Array<{ id: string; defaultName: string; chargeDefinitionId: string | null }> }
export interface ZoneFeeDefinition { id: string; chargeCode: string; label: string | null; calcMethod: string; effectiveFrom: string; effectiveTo: string | null }
/** PC-56 TENANT-SW-a · W243 — COD as a ledger fact. Tiles are computed from the ledger. */
export interface CodBoard {
  enabled: boolean; today: string;
  tiles: { collectedTodayMinor: string; depositedTodayMinor: string; inRiderHandsMinor: string; unreconciledOver24hMinor: string; shortfallOpenMinor: string };
  riderCapMinor: string; riders: Array<{ riderUserId: string; holdingMinor: string; overCap: boolean }>;
  days: Array<{ id: string; businessDate: string; status: 'open' | 'closed'; openedBy: string; openedAt: string; closedBy: string | null; closedAt: string | null; closeNote: string | null }>;
}
export interface CodShortfall { id: string; orderId: string; shipmentId: string; buyerUserId: string; amountMinor: string; reason: string; status: 'open' | 'collected'; recordedBy: string; collectedBy: string | null; collectedAt: string | null; createdAt: string }
/** PC-56 TENANT-SW-a · W237 / W238 — a POD review. `can*` are display hints; the API's walls decide. */
export interface PodReview {
  id: string; shipmentId: string; orderId: string; driverUserId: string | null; dispatcherUserId: string | null; podMediaId: string | null; otpVerified: boolean;
  deliveredAt: string; timerDueAt: string; status: 'awaiting' | 'auto_cleared' | 'flagged' | 'approved' | 'rejected';
  flagReason: 'mismatch' | 'no_photo' | 'wrong_recipient' | 'weight_variance' | 'other' | null; flagNote: string | null; varianceMinor: string | null;
  flaggedBy: string | null; flaggedAt: string | null; reviewerUserId: string | null; claimedAt: string | null; decidedBy: string | null; decidedAt: string | null;
  decisionNote: string | null; rejectProposedBy: string | null; rejectProposedAt: string | null; checkerUserId: string | null; disputeId: string | null;
  autoClearedAt: string | null; createdAt: string; timerOpen: boolean; youDroveOrDispatched: boolean; canFlag: boolean; canApprove: boolean;
  canProposeReject: boolean; canConfirmReject: boolean; dispatcherRecorded: boolean; weighbridge?: { recorded: false; why: string };
}
export interface PodBoard {
  enabled: boolean; tiles: { awaiting: number; autoClearedToday: number; flagged: number; escrowReleasedTodayMinor: string };
  items: PodReview[]; weighbridge: { recorded: false; why: string };
}
/** A tenant setting row (typed value validated server-side against its definition). Used for branding + languages. */
export interface TenantSetting { key: string; value: unknown; }
/** A read-only feature override the tenant inherits from its plan (cannot self-grant — Law 11). */
export interface TenantFeature { key: string; isEnabled: boolean; }

// --- tenant integrations (P1-11) — credentials are vaulted server-side; the SDK never sees a secret ---
/** A connectable third-party provider (global catalogue). */
// PC-56 TENANT-13c: the integration types live with their resource (resources/integrations.ts) — the old shapes claimed `connected`.
/** A tenant webhook endpoint (masked — the signing secret is returned ONLY on register/rotate, never on reads). */
export interface WebhookEndpoint { id: string; url: string; eventTypes: string[]; isActive: boolean; createdAt?: string | null; }
// --- dairy (MCC operator console, P1-12) — money is bigint minor STRINGS; weight/fat/snf are decimal STRINGS (Law 2) ---
export type DairyAnimalType = 'cow' | 'buffalo' | 'mixed';
export type DairyPaymentCycle = 'daily' | 'weekly' | 'fortnightly' | 'monthly';
export type DairyPricingModel = 'two_axis' | 'fat_pooled' | 'snf_pooled';
export type DairyShift = 'morning' | 'evening';
export type MilkBillStatus = 'draft' | 'previewed' | 'disputed' | 'approved' | 'paid';
/** A Milk Collection Centre (cooperative branch). lat/lng are decimal strings; no PII. */
export interface DairyMcc {
  id: string; code: string; defaultName: string; regionId: string | null; lat: string | null; lng: string | null;
  operatorUserId: string | null; capacityLitresShift: string | null; isActive: boolean; createdAt?: string | null;
  /** [TENANT-6d-2] The hours, per shift (0163). Absent on responses from a deployment behind that migration. */
  shiftWindows?: { morning: DairyShiftWindow | null; evening: DairyShiftWindow | null };
}
/** A farmer's membership at an MCC. */
export interface DairyMembership {
  id: string; farmerUserId: string; mccId: string; memberCode: string;
  paymentCycle: DairyPaymentCycle; defaultAnimalType: DairyAnimalType | null; isActive: boolean; createdAt?: string | null;
}
/** A milk rate card. Rates are bigint minor-unit strings (Law 2). */
export interface DairyRateCard {
  id: string; defaultName: string; animalType: DairyAnimalType; pricingModel: DairyPricingModel;
  ratePerKgFatMinor: string | null; ratePerKgSnfMinor: string | null;
  /**
   * [PC-56 OPS-3c · founder Q8-A, 2026-11-08] NAMED per litre, APPLIED PER KILOGRAM OF MILK: the engine multiplies it by the weighed
   * kilograms (`milk-rate-card.entity.ts` priceMinor, weightMilliKg / 1000). The field name is the API's and is not changed; every label
   * calls it "per kg of milk". Whether a cooperative means kg or litre, and any density factor, is the money wave's (Q8-A).
   */
  baseRatePerLitreMinor: string | null;
  effectiveFrom: string; effectiveTo: string | null; isActive: boolean;
  /**
   * [PC-56 HOTFIX-12] The premium slabs the card promises (paid only behind `dairy_bonus_slabs`).
   * [PC-56 OPS-3c · OPS3-B17 / E13] REQUIRED: `toJSON` always sends the array (empty when the card promises none).
   */
  bonusSlabs: DairyBonusSlab[];
  /**
   * [PC-56 HOTFIX-12 · founder Q1-A] Only an approved card prices a pour. `approved_before_rule` = the card existed when the
   * second-person rule shipped and keeps pricing (Q1-sub). `approvedAt` is null while awaiting a second person.
   */
  approvalState: DairyRateCardApprovalState;
  approvedAt: string | null;
  /** Whether the SIGNED-IN viewer created / approved this card. The API never sends a person's id on this public read. */
  createdByYou: boolean;
  approvedByYou: boolean;
}
export type DairyRateCardApprovalState = 'awaiting_second_person' | 'approved' | 'approved_before_rule';
/** A counter milk-collection row. amountMinor is server-priced from the rate card (float-free). */
export interface DairyCollection {
  id: string; membershipId: string; mccId: string; shift: DairyShift; collectedOn: string;
  /** PC-56 OPS-3a (E13): the three readings as the server's decimal strings — typed by a person at the counter (no device writes them). */
  weightKg?: string; fatPct?: string; snfPct?: string;
  amountMinor: string; rateCardId: string; waterFlag: boolean; milkBillId: string | null; createdAt?: string | null;
  /* --- PC-56 TENANT-6b-1 · W168's quality desk ------------------------------------------------------------- */
  /** The analyzer's density reading — W168's own evidence for a water flag ("density 1.024 (low)"). The column
   *  existed from 0009 and was DEAD: nothing wrote it and the record DTO would not accept it. */
  density?: string | null;
  adulterationFlags?: string[];
  /** Whether this pour's payment is held. W168: *"Rate card holds this pour's payment only; the member's other pours
   *  pay normally."* Before TENANT-6b-1 a flagged pour was billed and PAID at full price. Only `none` and `released`
   *  are billable. */
  holdState?: DairyHoldState;
  /** The part of `amountMinor` that came from the rate card's premium slabs, and whether the slabs were APPLIED at all
   *  — two different facts (a pour priced under the bonus regime that cleared no slab is `applied` with zero). */
  bonusMinor?: string;
  bonusApplied?: boolean;
  /** Present on the response that RECORDED the pour, when the pour was flagged: the review opened in the same
   *  transaction as the hold. */
  review?: DairyQualityReview | null;
}

/** PC-56 TENANT-6b-1. See `domain/milk-quality.state.ts`. `none` means never flagged — including pours recorded before
 *  that wave, which 0156 deliberately did NOT back-fill: they were already paid. */
export type DairyHoldState = 'none' | 'held' | 'released' | 'rejected';

/** PC-56 TENANT-6b-1. W168's three-step protocol: `open` → `retested` → `cleared` | `rejected`. A decision may skip the
 *  re-test (an operator who flagged the wrong pour must be able to say so), and the skipped step stays VISIBLE:
 *  `retestAt` is null and the desk shows the decision as taken without re-testing the sealed sample. */
export type DairyReviewStatus = 'open' | 'retested' | 'cleared' | 'rejected';

/**
 * The record of what happened after an adulteration flag — which did not exist before PC-56 TENANT-6b-1. W168 promised
 * *"Flag decisions are recorded · pour-level hold, never wallet freeze · member notified in Gujarati"* while the flag
 * was two columns on a pour and the pour was paid in the next bill regardless.
 */
export interface DairyQualityReview {
  id: string;
  collectionId: string;
  collectedOn: string;
  membershipId: string;
  mccId: string;
  shift: DairyShift;
  status: DairyReviewStatus;
  /** What the review's status means for the pour's money — one function decides both, so they cannot drift. */
  holdState: DairyHoldState;
  waterFlag: boolean;
  reasons: string[];
  /** The pour's own readings at the moment it was flagged, copied rather than joined: what the operator saw is what a
   *  committee reviews, and the pour's arrays can be corrected later. */
  densityAtFlag: string | null;
  fatPctAtFlag: string | null;
  snfPctAtFlag: string | null;
  amountWithheldMinor: string;
  currencyCode: string;
  /** *"Sample retained & sealed"* is a claim about a PHYSICAL act this platform cannot witness — somebody's assertion,
   *  with their name on it, never a fact the system established. */
  sampleSealed: boolean;
  openedAt: string | null;
  openedBy: string | null;
  retestAt: string | null;
  retestBy: string | null;
  /** W168: *"re-tests sealed sample WITH MEMBER PRESENT"*. Never defaulted — a platform that assumes the member was
   *  there turns a safeguard into a formality. */
  memberPresent: boolean | null;
  outcomeNote: string | null;
  decidedAt: string | null;
  decidedBy: string | null;
  /** W168: *"Repeat pattern (3+ in 90d) → dairy committee review"*. The count is real; the COMMITTEE is a governance
   *  body this platform does not model, so this says a review is OWED, never that one happened. */
  priorReviews90d: number;
  committeeReviewRequired: boolean;
}

/* ---- PC-56 TENANT-6b-2 · W168's quality desk (a pure read over 6b-1's writes) ------------------------------- */

/** W168's *"stable ±0.1 across 13 days"* — a claim the canon states as fact, so it is measured and reported with the
 *  number of days it saw. Under two days there is no spread to report and the desk refuses rather than printing a
 *  reassuring 0.0. */
export type DairyStabilityVerdict =
  | { kind: 'measured'; days: number; fatSpreadCentiPct: string; snfSpreadCentiPct: string; withinTolerance: boolean; toleranceCentiPct: number }
  | { kind: 'insufficient_days'; days: number; needed: number };

/**
 * W168's *"Premium band pourers 184 / 312 · fat ≥ 6.5 earns the bonus slab"*.
 *
 * `basis` is the whole point. `earned` means these members were actually PAID a premium (counted from money that
 * moved). `would_qualify` means `dairy_bonus_slabs` is OFF, nobody was paid anything, and these are the members whose
 * best pour would have cleared the card's lowest fat slab — a forecast, and the desk says "would" out loud.
 */
export type DairyPremiumBand =
  | { kind: 'measured'; basis: 'earned' | 'would_qualify'; qualifying: number; pourers: number; shareBps: number; slabs: DairyBonusSlab[] }
  | { kind: 'no_slabs' }
  | { kind: 'no_pours'; slabs: DairyBonusSlab[] };

export interface DairyRateCardSummary {
  id: string; defaultName: string; animalType: DairyAnimalType; pricingModel: DairyPricingModel;
  ratePerKgFatMinor: string | null; ratePerKgSnfMinor: string | null; baseRatePerLitreMinor: string | null;
  slabs: DairyBonusSlab[]; effectiveFrom: string; effectiveTo: string | null;
}

/**
 * Every rate card IN FORCE, and the two claims W168 makes that the software does not support.
 *
 * `ambiguous` — nothing on this platform closes a superseded card's `effective_to` (the rate-card service is
 * CREATE-ONLY: no deactivate, no supersede), so two cards for one animal type can be in force at once and the pricing
 * path silently takes whichever starts later. `effectiveId` is the one it would take.
 * `supersedeRecorded: false` — history is kept (the old row persists; every pour records the card that priced it) but
 * nothing ARCHIVES anything: no act, no column, nobody's name against it.
 * `checkerRequired: false` — one `dairy.manage` holder can change what every member is paid, alone, in one call, while
 * W168 promises "owner + checker". The platform has the pattern (payout approval); the rate card does not use it.
 */
export interface DairyRateCardsInForce {
  byAnimal: Array<{ animalType: DairyAnimalType; cards: DairyRateCardSummary[]; effectiveId: string | null; ambiguous: boolean }>;
  ambiguousAnimalTypes: DairyAnimalType[];
  /** [PC-56 HOTFIX-12] true since 0234: an approval closes the replaced card the day before its successor starts, recorded. */
  supersedeRecorded: boolean;
  /** [PC-56 HOTFIX-12] true since 0234: a new card prices nothing until a second person (never its creator) approves it. */
  checkerRequired: boolean;
}

/** The line-by-line arithmetic W168 promises the farmer, computed from the tenant's OWN card and (where one exists) a
 *  real pour from the cycle. `bonusApplied` travels with it so an example cannot imply a premium nobody is paying. */
export interface DairyWorkedExample {
  cardId: string; litres: string; fatPct: string; snfPct: string;
  fatKg: string; snfKg: string;
  fatMinor: string; snfMinor: string; baseMinor: string;
  bonusMinor: string; bonusApplied: boolean; slabsEarned: DairyBonusSlab[];
  totalMinor: string;
  /** False when the cycle held no pour on this card and the example is illustrative — said out loud, not passed off. */
  fromRealPour: boolean;
}

/** Which of W168's three protocol steps this platform can actually witness. `not_modelled` is not a failure state — a
 *  dairy committee is a governance body with no representation here, and the platform risk desk is admin-api (Law 11). */
export interface DairyFlagProtocol {
  retest: 'recorded' | 'not_modelled';
  decision: 'recorded' | 'not_modelled';
  committee: 'recorded' | 'not_modelled';
  pourLevelHold: true;
  walletUntouched: true;
}

/** A flagged pour on the desk. The member code is MASKED here and never sent whole — W168 masks it, on a screen about
 *  somebody's honesty, and the API is the right place to enforce that. */
export interface DairyQualityFlagRow {
  reviewId: string; collectionId: string; collectedOn: string; shift: DairyShift;
  mccCode: string | null; memberCodeMasked: string | null;
  /**
   * [PC-56 TENANT-6d-3] True when the masked code is the membership's CURRENT card rather than the one carried on the
   * day of the pour. The centre was always right (a review carries its own `mcc_id`); the CARD used to be read as of
   * today, so a flag from June would print the card handed over in August — and the point of a masked identifier on
   * this panel is matching it to the slip in an operator's hand.
   */
  memberCodeIsCurrent: boolean;
  status: DairyReviewStatus; holdState: DairyHoldState;
  waterFlag: boolean; reasons: string[];
  densityAtFlag: string | null; fatPctAtFlag: string | null; snfPctAtFlag: string | null;
  litres: string | null; amountWithheldMinor: string;
  sampleSealed: boolean; memberPresent: boolean | null;
  retestAt: string | null; decidedAt: string | null;
  priorReviews90d: number; committeeReviewRequired: boolean;
}

export interface DairyQualityDesk {
  window: DairyCycleWindow;
  currencyCode: string;
  cycle: { fatPct: string | null; snfPct: string | null; litres: string; days: number; stability: DairyStabilityVerdict };
  animalMix: Array<{ animalType: string; pours: number }>;
  flags: {
    total: number; byStatus: Record<string, number>; byReason: Record<string, number>;
    withheldMinor: string;
    /** W168 claims "all resolved or in review" — checked, not printed. False while any review is still untouched. */
    allResolvedOrInReview: boolean;
    openCount: number;
  };
  premiumBand: DairyPremiumBand;
  slabsApplied: boolean;
  rateCards: DairyRateCardsInForce;
  example: DairyWorkedExample | null;
  openFlags: DairyQualityFlagRow[];
  protocol: DairyFlagProtocol;
  /** W168's subtitle: *"quarantine the pour, never the person"*. True as of TENANT-6b-1, and true by construction —
   *  the hold lives on the pour, so the member's other pours bill and pay normally and no wallet is touched. */
  quarantineScope: 'pour';
}

/** A premium slab on a rate card — W168's *"fat ≥ 6.5 → +₹0.50/L"*. Integers only: `minCentiPct` is the threshold ×100
 *  (6.5% → 650) and `bonusMinorPerLitre` is minor units per litre (₹0.50 → 50), because a decimal here would put a
 *  float on the pricing path. `milk_rate_cards.bonus_rules` held tenant data from 0007 and was read by NOTHING until
 *  PC-56 TENANT-6b-1, so the premium band W168 advertises to 184 of 312 pourers had never been paid. */
/*  [PC-56 OPS-3c · founder Q8-A] `bonusMinorPerLitre` is NAMED per litre and APPLIED PER KILOGRAM OF MILK (`bonusMinor` multiplies by
 *  weightMilliKg / 1000); the name is the API's and is kept, every label says "per kg of milk". */
export interface DairyBonusSlab { metric: 'fat' | 'snf'; minCentiPct: number; bonusMinorPerLitre: number }
/** A per-cycle milk settlement bill. All money bigint minor strings; totalLitres is a 3-dp string — [PC-56 OPS-3c · Q8-A] the SUM OF WEIGHED KILOGRAMS (`milk-bill.entity.ts`), named litres by the API; labelled kg on every console. */
export interface MilkBill {
  id: string; membershipId: string; periodStart: string; periodEnd: string; totalLitres: string;
  grossMinor: string;
  /**
   * [PC-56 TENANT-6c-4] The deduction LINES — present only when the server loaded them (a single bill), ABSENT on a
   * list. `[]` and "not loaded" are different facts and the difference is a member's money, so the field is optional
   * rather than defaulting to empty: `deductionsMinor` is always there and is the total.
   *
   * Each line now names the row it PAYS. Until 6c-4 a deduction was `{type, amountMinor}` where `type` was any
   * 40-character string referencing nothing, so a `loan_emi` line reduced no loan and "which loan did this pay?" had
   * no answer. `type` is a `milk_deduction` vocabulary code; `sourceType`/`sourceId` are the receivable it settles.
   */
  deductions?: Array<{ id: string; type: string; amountMinor: string; sourceType: string; sourceId: string; status: 'pending' | 'applied' }>;
  deductionsMinor: string;
  netMinor: string; status: MilkBillStatus; disputeWindowEnds: string | null; payoutId: string | null; createdAt?: string | null;
}
/** [PC-56 TENANT-6c-4] Feed / mineral mix / medicine sold to a dairy member on credit, recovered from a milk bill. */
export interface DairyMemberCredit {
  id: string; membershipId: string; mccId: string | null; description: string;
  valueMinor: string; recoveredMinor: string; outstandingMinor: string;
  issuedOn: string; issuedBy: string; status: 'outstanding' | 'recovered'; createdAt?: string | null;
}
export interface IssueMemberCreditInput { membershipId: string; mccId?: string; description: string; valueMinor: string; issuedOn?: string; }
/** [PC-56 TENANT-6c-4] W169: "Deductions above 25% of gross need the member's fresh consent, not just standing instructions." */
export interface RecordDeductionConsentInput { granted: boolean; channel: 'app' | 'web' | 'ambassador_assisted' | 'ivr'; assistedBy?: string; note?: string; }
/**
 * [TENANT-6d-2] `operatorUserId` IS OPTIONAL AND NO LONGER DEFAULTS TO THE CALLER.
 *
 * It used to, which recorded custody of member milk against whoever created the row — a dairy lead who added three
 * centres became the recorded custodian of all three. Omitting it now means nobody holds the centre yet, which the
 * board shows as exactly that. A `operatorReason` without an operator is refused.
 */
export interface CreateMccInput { code: string; defaultName: string; regionId?: string; lat?: string; lng?: string; operatorUserId?: string; operatorReason?: string; capacityLitresShift?: string; analyzerModel?: string; analyzerSerial?: string; morningOpensAt?: string; morningClosesAt?: string; eveningOpensAt?: string; eveningClosesAt?: string; }
export interface EnrolMemberInput { farmerUserId: string; mccId: string; memberCode: string; paymentCycle?: DairyPaymentCycle; defaultAnimalType?: DairyAnimalType; }
export interface CreateRateCardInput { defaultName: string; animalType: DairyAnimalType; pricingModel: DairyPricingModel; ratePerKgFatMinor?: string; ratePerKgSnfMinor?: string; baseRatePerLitreMinor?: string; bonusSlabs?: DairyBonusSlab[]; effectiveFrom: string; effectiveTo?: string; }
/** `mccId` (TENANT-6d-6): where the milk was taken — PC-56 OPS-3a sends the counter's own centre (custody). */
export interface RecordCollectionInput { membershipId: string; shift: DairyShift; collectedOn: string; weightKg: string; fatPct: string; snfPct: string; density?: string; mccId?: string; waterFlag?: boolean; adulterationFlags?: string[]; }
/** A deduction line must name the row it pays (`sourceId`) — see `MilkBill.deductions`. */
export interface GenerateBillInput { membershipId: string; periodStart: string; periodEnd: string; deductions?: Array<{ type: string; amountMinor: string; sourceId: string }>; }
// --- market-intel (mandi prices) + weather (P-19) — money is bigint minor STRINGS (Law 2) ---
/** A mandi (market yard). lat/lng for map/nearest; no PII. */
export interface Mandi { id: string; defaultName: string; regionId: string | null; mandiCode: string | null; lat: number | null; lng: number | null; isActive: boolean; }
/** A daily mandi price row. min/max/modal are bigint minor STRINGS per `unitCode` (e.g. per quintal). */
export interface MandiPrice {
  id: string; mandiId: string | null; regionId: string | null; productId: string; gradeOptionId: string | null; priceDate: string;
  minMinor: string | null; maxMinor: string | null; modalMinor: string; unitCode: string; arrivalsQty: number | null; source: string | null;
  /** PC-56 TENANT-12 (F-4): true = this cooperative's own typed entry (source tenant_manual) — label it so; never a platform feed. */
  tenantObservation?: boolean;
  // API-W11 catalogue name-join + P1-3 commodity category (null if the id no longer resolves — degrade, never blank the row).
  productName?: string | null; gradeName?: string | null; regionName?: string | null; categoryId?: string | null; categoryName?: string | null;
}
/** A price prediction band (p10/p50/p90 bigint minor). */
export interface PricePrediction {
  productId: string; regionId: string | null; gradeOptionId: string | null; targetDate: string; p10Minor: string; p50Minor: string; p90Minor: string; confidence: number | null; modelVersion: string | null; createdAt?: string;
  productName?: string | null; gradeName?: string | null; regionName?: string | null; categoryId?: string | null; categoryName?: string | null;
}
/** Day-over-day change on the pulse latest (P1-3). All money bigint minor strings; changeBps in basis points
 *  (signed). Null when there is no earlier observed day (rendered honestly, never fabricated). */
export interface MandiPulseChange { previousModalMinor: string; previousDate: string; changeMinor: string; changeBps: number; }
/** The live pulse for a (product, region): the latest price, the prediction band, recent history + day-over-day Δ. */
export interface MandiPulse { latest: MandiPrice | null; band: PricePrediction | null; history: MandiPrice[]; change?: MandiPulseChange | null; }
/** The caller's price alert (threshold subscription). thresholdMinor is bigint minor. */
export interface PriceAlert { id: string; productId: string; regionId: string | null; direction: 'above' | 'below'; thresholdMinor: string; isActive: boolean; createdAt?: string; }
/** The caller's own alert-trigger activity counts (P1-3). Backed by the on-ingest trigger log; 0 when none fired. */
export interface AlertActivity { triggeredToday: number; triggeredThisWeek: number; }
/** A regional weather advisory (read-only ingested reference data). `advisoryTextKey` is an i18n key. */
export interface WeatherAlert { id: string; regionId: string; alertTypeId: string | null; severity: string; validFrom: string | null; validTo: string | null; advisoryTextKey: string; payload?: Record<string, unknown> | null; source: string | null; createdAt?: string; }

// --- geocoded forecast (P0-12). Temps °C, precip mm, prob 0-100, wind km/h — provider units normalised server-side.
// P1-4 extended daily metrics + hourly strip are OPTIONAL (present only when the provider returned them; never faked).
export interface ForecastDay {
  date: string; tempMinC: number; tempMaxC: number; precipMm: number; precipProbPct: number; windKph: number; code: string;
  feelsLikeMinC?: number | null; feelsLikeMaxC?: number | null; uvIndexMax?: number | null; windDirDeg?: number | null;
  sunrise?: string | null; sunset?: string | null;
}
export interface ForecastHour {
  time: string; tempC: number; feelsLikeC?: number | null; humidityPct?: number | null; precipProbPct: number;
  windKph: number; pressureHpa?: number | null; uvIndex?: number | null; code: string;
}
export interface NormalisedForecast {
  lat: number; lng: number; providerCode: string; fetchedAt: string; days: ForecastDay[];
  hours?: ForecastHour[]; placeName?: string | null;   // P1-4 hourly strip + reverse-geocoded header label
}
/** Either a real forecast (degraded:false) or — provider down + regionId given — degraded:true with advisories. */
export interface ForecastResult { degraded: boolean; source: 'forecast' | 'advisory'; providerCode: string | null; forecast: NormalisedForecast | null; advisories: WeatherAlert[]; }
/** The caller's own weather advisory content prefs (P1-4). Channel delivery lives in notification settings. */
export interface WeatherPrefs { morningAdvisory: boolean; weeklyOutlook: boolean; severeOnly: boolean; }

/** A dispute (moderation view for a tenant with dispute.resolve). resolutionAmountMinor is bigint minor. */
export interface Dispute {
  id: string; orderId: string; raisedBy: string; againstUser: string | null; reasonId: string | null; description: string | null;
  status: string; sellerRespondBy: string | null; resolutionType: string | null; resolutionAmountMinor: string | null;
  resolvedBy: string | null; resolvedAt: string | null; slaDueAt: string | null; createdAt?: string;
  /** PC-56 TENANT-3b (0139): W141's disputed SCOPE, recorded at raise. **null MEANS NOT RECORDED**, never "the whole
   *  order" — the console says so, and the refund path refuses to bound itself by a number nobody wrote. */
  disputedAmountMinor?: string | null; disputedQuantity?: string | null;
}
/** One append-only message in a dispute's evidence thread. `authorUserId` is an id (no display name on this
 * contract) — the UI derives a role (complainant/respondent/moderator) by matching it against the dispute. */
export interface DisputeMessage { id: string; disputeId: string; authorUserId: string; body: string; createdAt: string; }

// --- media (core/media) ---
export type MediaKind = 'image' | 'video' | 'audio' | 'document';
/** Presigned PUT ticket: upload the raw bytes to `uploadUrl` (S3, NOT the API host), then confirm. */
export interface MediaUploadTicket { mediaId: string; s3Key: string; uploadUrl: string; expiresInSec: number; }
/** After the PUT, confirm records the real size + sha256 (+dims for images). Scan runs async server-side. */
export interface MediaConfirmResult { mediaId: string; status: string; }
/** Time-bounded presigned GET — only returned for a clean, visible asset. */
export interface MediaDownloadLink { mediaId: string; url: string; expiresInSec: number; }

/** The machine-countable scheme rejection reasons (migration 0106). Mirrors the CHECK constraint; the platform's
 *  performance screen counts these and reports anything uncoded as uncoded rather than as 'other'. */
export type SchemeRejectionCode =
  | 'aadhaar_seeding_mismatch' | 'land_record_name_variance' | 'duplicate_application' | 'window_missed'
  | 'documents_missing' | 'ineligible_landholding' | 'ineligible_category' | 'ineligible_region'
  | 'portal_rejected' | 'withdrawn_by_applicant' | 'other';

// ---- PC-56 TENANT-2a · staff console + listing QC (W123/W126/W127) ----
export interface ConsoleListingRow {
  id: string; title: string; status: string; sellerUserId: string; sellerName: string | null;
  productName: string | null; priceMinor: string; currencyCode: string; unitCode: string;
  quantityAvailable: string; quantityTotal: string; saleType: string;
  publishedAt: string | null; createdAt: string; qcSubmittedAt: string | null;
}
export type ConsoleCounts = Record<string, number> & { all: number };
export interface QcQueueItem {
  id: string; title: string; sellerUserId: string; sellerName: string | null;
  priceMinor: string; currencyCode: string; unitCode: string; quantityTotal: string;
  productId: string; regionId: string | null; qcSubmittedAt: string | null; createdBy: string | null;
}
export interface QcKpis {
  waiting: number; oldestSubmittedAt: string | null; unclockedWaiting: number;
  approvedToday: number; rejectedToday: number;
  medianDecisionMinutes7d: number | null; decided7d: number; todayBasis: string;
}
export interface QcRejectReason { code: string; name: string }
export interface PriceHistoryEntry { oldPriceMinor: string | null; newPriceMinor: string; changedBy: string; changedByName: string | null; at: string }
export interface FairPriceGuide { band: { productId: string; regionId: string; lowMinor: string; modalMinor: string; highMinor: string; sampleSize: number } | null; regionId: string | null }
export interface QcQueuePayload { queue: QcQueueItem[]; kpis: QcKpis; reasons: QcRejectReason[] }
export interface QcReviewPayload {
  detail: QcQueueItem & {
    status: string; productName: string | null; organicClaim: string; saleType: string;
    quantityAvailable: string; minOrderQty: string; harvestDate: string | null;
  };
  sellerHistory: { previousListings: number; rejections: number };
  reasons: QcRejectReason[];
  band: { productId: string; regionId: string; lowMinor: string; modalMinor: string; highMinor: string; sampleSize: number } | null;
  selfReview: boolean;
}

// ---- PC-56 TENANT-3a · order console + record (W133/W134) ----
export type OrderWorkingView = 'needs_action' | 'in_progress' | 'completed' | 'disputed' | 'cancelled_refunded';
export type OrderViewCounts = Record<OrderWorkingView, number> & { all: number; unmapped: number };
export interface ConsoleOrderRow {
  id: string; orderNo: string; status: string; totalMinor: string; currencyCode: string;
  buyerUserId: string; buyerName: string | null; sellerUserId: string; sellerName: string | null;
  itemSummary: string | null; createdAt: string; updatedAt: string;
  acceptanceDeadline: string | null; disputeId: string | null;
}
/** PC-56 HOTFIX-5 · B3: who acted on a hop, as a ROLE. */
export type OrderActorRole = 'buyer' | 'seller' | 'system' | 'moderator';
/** One hop of `GET orders/:id/events`. PC-56 HOTFIX-5 · B3 (survey F-7): a BUYER caller receives `{ fromStatus, toStatus, actorRole, at }` only —
 *  `actorUserId`, `actorName` and `note` are the seller's / staff's (the console, W134) and absent from a buyer's read. */
export interface OrderTimelineEvent { fromStatus: string | null; toStatus: string; actorRole: OrderActorRole; at: string; note?: string | null; actorUserId?: string | null; actorName?: string | null }
export type OrderMoneyBasis = 'charged_at_order' | 'settlement_time' | 'not_applicable_at_order';
export interface OrderMoneyBox {
  lines: Array<{ key: string; minor: string; basis: OrderMoneyBasis }>;
  snapshot: { present: boolean; reason: 'recorded' | 'placed_before_snapshot' | 'no_charges_applied' };
  buyerPaidMinor: string; sellerGrossMinor: string; currencyCode: string;
}

// --- the shipment trail (PC-56 TENANT-5a) — the first tenant-side read of `shipment_events` ---
/** One point on a shipment's journey. `gapBefore` marks a segment the map must draw DOTTED: breadcrumbs
 *  arrive every 90s, so a longer silence is a signal gap and never a teleport (W235). */
export interface ShipmentTrailPoint { at: string; status: string; lat: number | null; lng: number | null; note: string | null; gapBefore: boolean }
/** Progress along the MILESTONES, not along a distance: the platform stores hops and breadcrumbs, never a
 *  planned route, so "72% of route · 38 km remaining" is not derivable and is not claimed. */
export interface ShipmentProgress { step: number; of: number }
export interface ShipmentTrail {
  shipment: Shipment;
  points: ShipmentTrailPoint[];
  lastKnown: { at: string; lat: number | null; lng: number | null; status: string; note: string | null } | null;
  progress: ShipmentProgress | null;
  /** Always `no_eta_source`. Nothing on this platform computes an ETA and the view shows last-seen instead. */
  eta: { kind: 'no_eta_source' };
}
export type ShipmentEventFilter = 'all' | 'failed' | 'at_hub' | 'door_open' | 'gps_gap';
export interface ShipmentEventRow { id: string; at: string; shipmentId: string; status: string; lat: number | null; lng: number | null; note: string | null }
export interface ShipmentEventPage {
  items: ShipmentEventRow[];
  /** The window the query actually ran over. `clamped` says the request reached past the 90-day hot horizon
   *  and was trimmed — reported rather than applied silently, or an empty stretch reads as "nothing happened". */
  window: { from: string; to: string; clamped: boolean };
  precisionDp: number;
  nextCursor: string | null;
}

// --- the fleet register and the route board (PC-56 TENANT-5b) ---
// W229 and W231 had no client at all: `/v1/logistics/vehicles` and `/v1/logistics/routes` have existed since the
// logistics module was built and this SDK carried no method for either.

/** What a vehicle's registration certificate says. `3pl_held` is W229's own word for a partner's document, which
 *  a tenant cannot see and must not be shown as "missing". `absent` is a vehicle with no RC on file — every
 *  vehicle registered before TENANT-5b, because no form ever asked for one. */
export type RcCell =
  | { kind: 'valid'; validUntil: string | null }
  | { kind: 'expiring'; validUntil: string; daysLeft: number }
  | { kind: 'expired'; validUntil: string; daysOver: number }
  | { kind: 'unverified' }
  | { kind: 'rejected' }
  | { kind: 'absent' }
  | { kind: '3pl_held' };

/** What the vehicle is doing today. There is no "free 15:30": no shift model, no drop-duration estimate and no
 *  working-hours record exist, so the time a vehicle becomes free is not derivable and is not returned. */
export type VehicleToday =
  | { kind: 'carrying'; onRoad: number; reefer: { tempC: number; isBreach: boolean } | null }
  | { kind: 'done_today'; deliveredToday: number }
  | { kind: 'loads_next'; routeName: string; weekday: number }
  | { kind: 'idle' };

export interface FleetVehicleRow {
  id: string;
  scope: 'tenant' | 'platform';
  /** Part-masked (`GJ-03-TR-88••`). The full plate is never serialised by this read. */
  regNoMasked: string;
  partnerName: string | null;
  /** Lookup CODE (`tempo`, `reefer_7mt`) for the console to translate — never a seeded English label. */
  typeCode: string | null;
  capacityKg: number | null;
  isRefrigerated: boolean;
  isActive: boolean;
  rc: RcCell;
  /** Why the assignment gate would refuse this vehicle right now, from the same function `assign` calls. */
  unfit: 'vehicle_unknown' | 'vehicle_parked' | 'rc_invalid' | 'rc_absent' | 'not_refrigerated' | null;
  parkedByRc: boolean;
  today: VehicleToday;
}
export interface FleetSplit { own: number; partnered: number; total: number }
/** Which of W229's mechanisms are actually switched on, so a screen can say "this RC is expired and nothing is
 *  parking it" instead of implying the automatic parking is running. */
export interface FleetMechanisms { fitnessGate: boolean; rcParking: boolean; requireRc: boolean }
export interface FleetRegisterPage { items: FleetVehicleRow[]; nextCursor: string | null; split: FleetSplit; mechanisms: FleetMechanisms }
export interface FleetVehicle {
  id: string; scope: string; partnerId: string; regNo: string; vehicleTypeId: string | null;
  capacityKg: number | null; isRefrigerated: boolean; rcDocId: string | null; isActive: boolean; createdAt: string | null;
}
export interface LogisticsPartnerRow {
  id: string; scope?: string; partnerKind: string; defaultName: string; supportsColdChain: boolean; isActive: boolean;
}

export type RouteStatusDto = 'proposed' | 'active' | 'inactive';
/** Parcels per run: MEASURED for an approved route (its own history) or ESTIMATED for a proposal (ad-hoc traffic
 *  through its villages). W231 prints "est." on exactly that row and the word carries the difference. */
export type RouteParcels =
  | { kind: 'measured'; perRun: number; runs: number }
  | { kind: 'estimated'; perRun: number; runs: number }
  | { kind: 'no_history' };
/** One side is real. `routeCost: 'not_recorded'` is not a placeholder — a planned run's cost is a quote for a
 *  truck for a morning and this platform records no such thing, so W231's "₹28/parcel" is not computed. */
export type RouteEconomics =
  | { kind: 'ad_hoc_only'; adHocPerParcelMinor: string; parcels: number; currencyCode: string; routeCost: 'not_recorded' }
  | { kind: 'no_baseline'; routeCost: 'not_recorded' };
export type RouteApproval =
  | { kind: 'ready' } | { kind: 'needs_vehicle' } | { kind: 'needs_consolidation' }
  | { kind: 'needs_villages' } | { kind: 'already_active' } | { kind: 'not_proposed'; status: RouteStatusDto };
export interface RouteBoardRow {
  id: string; name: string; status: RouteStatusDto;
  /** i18n key ('route.day.sat') — a weekday is a word in three launch languages. */
  dayKey: string | null;
  onDemand: boolean;
  villages: { names: string[]; total: number; more: number };
  consolidation: { userId: string; name: string | null; tierCode: string | null } | null;
  vehicle: { id: string; regNoMasked: string } | null;
  parcels: RouteParcels;
  economics: RouteEconomics;
  approval: RouteApproval;
  approvedAt: string | null;
}
export interface RouteCounts { active: number; proposed: number; inactive: number; total: number }
export interface RouteBoardPage { items: RouteBoardRow[]; nextCursor: string | null; counts: RouteCounts; windowDays: number }
export interface RouteCorridor { regionId: string; villageName: string | null; dayKey: string | null; parcels: number; spentMinor: string }
export interface DeliveryRouteDto {
  id: string; defaultName: string; runWeekday: number | null; villageRegionIds: string[];
  vehicleId: string | null; consolidationUserId: string | null;
  status: RouteStatusDto; isActive: boolean; approvedBy: string | null; approvedAt: string | null; createdAt: string | null;
}

// --- the freight desk (PC-56 TENANT-5c) ---
// `freight_invoices` + `freight_invoice_lines` were created by 0070 and no application code ever touched them:
// no entity, no repository, no service, no controller, no client. These are the plane's first types.

export type FreightSourceKind = 'carrier_invoice' | 'own_fleet_cost_note';
export type FreightReconStatus = 'pending' | 'exact_match' | 'variance_open' | 'disputed_lines' | 'reconciled' | 'booked_ops';

/** What one billed line turned out to be. `unmatched` is the row the canon does not draw: **we were billed for a
 *  consignment we have no record of shipping.** `unpriced` is the normal case today, because nothing on the platform
 *  writes `shipments.charge_minor`. */
export type FreightLineVerdict =
  | { kind: 'match'; expectedMinor: string }
  | { kind: 'over'; expectedMinor: string; varianceMinor: string }
  | { kind: 'under'; expectedMinor: string; varianceMinor: string }
  | { kind: 'unmatched' }
  | { kind: 'unpriced' };

/** The coded dispute classes. `not_evidenced` is where W242's distance-slab and weight-surcharge reasons land:
 *  there is no carrier rate card on this platform and `shipments` has no weight column, so those two cannot be
 *  evidenced and the operator writes the reason. */
export type FreightDisputeReason = 'extra_attempt_billed' | 'cancelled_in_transit' | 'not_shipped' | 'unpriced_line' | 'not_evidenced';

/** The expected side of W241's comparison, and how much of the invoice it actually covers. */
export type FreightExpected =
  | { kind: 'priced'; totalMinor: string; lines: number }
  | { kind: 'partly_priced'; totalMinor: string; pricedLines: number; unpricedLines: number }
  | { kind: 'unpriced'; unpricedLines: number };

/**
 * Whether anything can be paid.
 *
 * `ready_no_rail` is the honest end state today: W241 says carrier invoices "pay from the tenant wallet through the
 * normal rails", and those rails cannot carry a carrier — `payouts.bank_account_id` is NOT NULL and a
 * `logistics_partners` row can own no bank account, `payout_purpose` has no freight value, and
 * `PayoutService.requestPayout` is a member-withdrawal path gated on the calling user's own KYC. `needsChecker` is
 * `null` when the maker-checker threshold was not read (it belongs to the payments plane) — which is different from
 * "no checker needed".
 */
export type FreightPayment =
  | { kind: 'cost_note_booked' }
  | { kind: 'held_recon_open'; cleanMinor: string; disputedMinor: string }
  | { kind: 'ready_no_rail'; cleanMinor: string; needsChecker: boolean | null; missing: string[] }
  | { kind: 'nothing_clean'; disputedMinor: string };

export interface FreightInvoiceRow {
  id: string; invoiceNo: string; carrierId: string; carrierName: string | null; carrierKind: string | null;
  sourceKind: FreightSourceKind; periodStart: string; periodEnd: string; shipmentCount: number;
  billedMinor: string; expectedMinor: string; varianceMinor: string;
  varianceDirection: 'over' | 'under' | 'level';
  /** Basis points, computed from the rows. The canon's own prose and table disagree about this number ("+₹2,320" vs
   *  "+₹2,360 … 2.5%"), which is what a hand-typed percentage does. */
  varianceBps: number | null;
  currencyCode: string; reconStatus: FreightReconStatus; disputedLines: number;
  paymentHold: boolean; receivedAt: string; reconciledAt: string | null;
  /** False for an own-fleet cost note: W241 prints "Expected —" there, because a diesel receipt has no expected side. */
  expectedApplies: boolean;
}
export interface FreightCycleCount { from: string; to: string; total: number; byStatus: Record<string, number> }
export interface FreightDeskPage {
  items: FreightInvoiceRow[]; nextCursor: string | null; cycle: FreightCycleCount | null;
  /** W241's "last quarter recon recovered ₹11,840", summed from resolved lines' own evidence — one figure per
   *  currency, because a carrier can bill a tenant in something other than rupees and one total for many currencies
   *  is a lie no format function can fix. */
  recovered: Array<{ currencyCode: string; recoveredMinor: string }>;
}
export interface FreightLine {
  id: string; lineNo: number; awbNo: string | null; shipmentId: string | null;
  billedMinor: string; expectedMinor: string | null; billedAttempts: number | null;
  disputeStatus: 'none' | 'disputed' | 'resolved';
  disputeReasonCode: FreightDisputeReason | null; disputeReason: string | null;
  evidence: Record<string, unknown> | null; resolvedAt: string | null;
}
export interface FreightInvoiceDetail {
  id: string; carrierId: string; invoiceNo: string; sourceKind: FreightSourceKind;
  periodStart: string; periodEnd: string; shipmentCount: number;
  billedMinor: string; expectedMinor: string; varianceMinor: string; currencyCode: string;
  reconStatus: FreightReconStatus; invoiceMediaId: string | null;
  receivedAt: string; reconciledAt: string | null; paymentHold: boolean;
  /** Always null: 0070 created the column for a payout that cannot exist for a carrier. */
  payoutId: string | null;
  lines: FreightLine[];
}
export interface FreightReconDetail {
  invoice: FreightInvoiceRow;
  expected: FreightExpected;
  payment: FreightPayment;
  /** W242's dispute pack. `clockKept: false` — the canon promises a 7-day response window and this platform keeps no
   *  such clock: no deadline column, no carrier SLA, no chaser job. */
  pack: { kind: 'pack_ready'; lines: number; claimedMinor: string; windowDays: number; clockKept: false } | null;
  cleanMinor: string; disputedMinor: string;
  /** The same AWB on another of this tenant's invoices: a real shipment, billed correctly, billed twice. Neither
   *  W241 nor W242 draws this, and no per-invoice check can see it. */
  duplicates: Array<{ awbNo: string; otherInvoiceId: string; otherInvoiceNo: string; billedMinor: string; periodStart: string }>;
  lines: Array<FreightLine & { verdict: FreightLineVerdict }>;
}

/* ---- PC-56 TENANT-5d · the logistics desk (W225 overview, W244 insights) ---------------------------------- */

/** W225's "On-time delivery (30d)". Refused: nothing on this platform promises a delivery time, so the ratio has no
 *  denominator. The missing inputs travel with the refusal. */
export type LogisticsOnTime = { kind: 'not_promised'; missing: string[] };

/** A rate the platform CAN measure, in integer basis points — or the honest "nothing was delivered in this window",
 *  which is not the same as 0%. */
export type LogisticsRate = { kind: 'measured'; bps: number; of: number } | { kind: 'no_deliveries' };

export type LogisticsTransit =
  | { kind: 'measured'; medianHours: number; of: number; missingPickupStamp: number }
  | { kind: 'not_measurable'; missingPickupStamp: number };

/** W225's "Transit loss (90d) ₹84,200" and "Transit is 45% of our wastage". Nothing measures loss or wastage on this
 *  platform; the nearest signal is a buyer dispute reasoned "damaged in transit", which is a claims figure in another
 *  module's plane. */
export type LogisticsTransitLoss = { kind: 'not_recorded'; missing: string[]; nearest: 'buyer_disputes_damaged' };

/** W244's "Cost per qtl-km ₹2.14". Three missing inputs: no distance (dead column since 0007), no consignment
 *  weight, and nothing writes the shipment charge. */
export type LogisticsCostPerUnit = { kind: 'not_computable'; missing: string[] };

/** W225's philosophy ticks, resolved against what is actually switched on for this tenant. */
export type LogisticsMechanism = {
  key: 'otp_both_ends' | 'weighbridge' | 'village_run';
  state: 'on' | 'off' | 'partial' | 'absent';
  detail?: string;
};

/** W225's "Needs you today". A cold-chain row with a breach outranks every clock. */
export type LogisticsAttention =
  | { kind: 'pickup_no_driver'; shipmentId: string; orderId: string; at: string; hasVehicle: boolean }
  | { kind: 'pickup_due'; shipmentId: string; orderId: string; at: string }
  | { kind: 'cold_chain_live'; shipmentId: string; orderId: string; lastTempC: string | null; lastAt: string | null; breaches: number }
  | { kind: 'village_run'; routeId: string; routeName: string; dayKey: string | null; daysAway: number | null; consolidation: 'not_tracked' };

export interface LogisticsOverview {
  activeShipments: number;
  pickupsToday: number;
  byStatus: Record<string, number>;
  attention: LogisticsAttention[];
  onTime: LogisticsOnTime;
  firstAttempt: LogisticsRate;
  transit: LogisticsTransit;
  transitLoss: LogisticsTransitLoss;
  coldChain: { breaches7d: number; liveReeferShipments: number };
  mechanisms: LogisticsMechanism[];
  nextRun: { routeId: string; routeName: string; runWeekday: number | null; daysAway: number | null; villages: number } | null;
  windowDays: number;
}

/** W244's chart. `unclassified` is every attempt recorded before the reason had a column at all (0154) — reported
 *  beside the slices and never folded into them. */
export interface LogisticsFailureBreakdown {
  total: number;
  slices: Array<{ code: string; events: number; shareBps: number }>;
  unclassified: number;
  mostlyUnclassified: boolean;
}

export type LogisticsHistory =
  | { kind: 'no_data' }
  | { kind: 'not_enough_history'; days: number; needDays: number }
  | { kind: 'ready'; days: number };

export interface LogisticsLane {
  fromRegionId: string; toRegionId: string; fromName: string | null; toName: string | null;
  shipments: number; shareBps: number; candidate: boolean;
}

export interface LogisticsInsights {
  window: number;
  windowFrom: string;
  windowTo: string;
  history: LogisticsHistory;
  firstAttempt: LogisticsRate;
  transit: LogisticsTransit;
  failures: LogisticsFailureBreakdown;
  reasonNames: Array<{ code: string; name: string }>;
  callAhead: boolean;
  /** Share is of SHIPMENTS, not of qtl-km: there is no distance and no weight on this platform, and a share of the
   *  wrong denominator printed with the right unit is how a truck gets committed to a daily run. */
  lanes: { lanes: LogisticsLane[]; totalShipments: number; basis: 'shipments' };
  costPerQtlKm: LogisticsCostPerUnit;
  transitLoss: LogisticsTransitLoss;
  freightRecovered: Array<{ currencyCode: string; recoveredMinor: string }>;
}

/* ---- PC-56 TENANT-6a · W167's counter board ---------------------------------------------------------------- */

/** W167 says "evening starts 17:00". No shift clock exists on this platform — no column, no setting, no per-centre
 *  schedule — and those are the hours a farmer walks to the centre for. */
/**
 * W167's *"evening starts 17:00"*.
 *
 * [PC-56 TENANT-6d-2] It used to be a single unconditional refusal, because no shift clock existed anywhere on this
 * platform. Migration 0163 put one on the CENTRE, per shift — so the tenant-level answer is only `recorded` when every
 * centre on the board keeps the same hours, `mixed` when they differ (the hours are then on the rows), and
 * `not_recorded` for a cooperative that has still recorded none. That last case now names columns that EXIST, which is
 * the difference between a refusal a secretary can act on and a gap in the schema.
 */
export type DairyShiftClock =
  | { kind: 'not_recorded'; missing: string[] }
  | { kind: 'recorded'; opens: string; closes: string; centres: number }
  | { kind: 'mixed'; centres: number; recorded: number };

/** A centre's local wall-clock window, `HH:MM`, whole minutes (0163 refuses seconds a screen could not print). */
export interface DairyShiftWindow { opens: string; closes: string }

/** PC-56 OPS-3a · `GET /v1/dairy/d2c/mccs/:mccId/day-summary` — one shift's day sheet at one centre. Money as minor strings. */
export interface DairyDaySummaryRow {
  shift: string; slips: number; weightKg: string; waterFlags: number;
  /** Every pour's priced amount — HELD AND REJECTED POURS INCLUDED. */
  amountMinor: string;
  /** OPS3-B15: the same sum split by hold state, server-side — payable (`none`/`released`, billable), held, rejected. */
  payableMinor?: string; heldMinor?: string; rejectedMinor?: string;
  heldPours?: number; rejectedPours?: number; flaggedPours?: number;
}
/** PC-56 OPS-3a · `GET /v1/dairy/mccs/mine` — the organisation's today, and the centres in the caller's open custody. */
export interface DairyCounterCentres { today: string; centres: DairyMcc[] }

/** The accrual window, DERIVED from the members' own `payment_cycle` preference (which nothing read before
 *  TENANT-6a), not a cycle the platform has committed to. */
export interface DairyCycleWindow {
  from: string; to: string;
  cycle: 'daily' | 'weekly' | 'fortnightly' | 'monthly';
  basis: 'derived_from_membership_preference';
}

/** The close is derivable; the payday is not — nothing records when a dairy cycle pays, and 312 families plan a week
 *  around that date. */
/**
 * W167's payday tile.
 *
 * [PC-56 TENANT-6c-6] This used to be a single `not_recorded` shape, and it was WRONG for five waves: TENANT-6c-1 gave
 * the cycle a `payday` (0157, from the cooperative's own setting) while the counter board went on saying the platform
 * could not tell an operator when they would be paid. `not_recorded` now means only what it says — there is no cycle
 * ROW for this window, so the cadence has not run. `batchBuilt: false` is the part that is still refused everywhere:
 * a payday is a DATE the cooperative set, not the canon's *"one bank trip"*, because no payout batch over a cycle
 * exists on this platform.
 */
export type DairyPayday =
  | { kind: 'not_recorded'; closesOn: string; missing: string[] }
  | { kind: 'recorded'; closesOn: string; payday: string; cycleId: string; cycleStatus: string; batchBuilt: false };

/** A tick on W167's Analyzer column means "this centre has an analyzer on file" — never "this reading came out of
 *  it": `milk_collections.device_payload`, the column built for that evidence, is dead. */
export type DairyAnalyzer =
  | { kind: 'on_file'; model: string; serial: string | null; perPourEvidence: false }
  | { kind: 'none_on_file' };

/** W167's BMC-temp column. `bmc_units` has had no application code since 0007 and no reading has ever been written
 *  for one, so `no_unit`/`no_readings` is the honest answer today. */
export type DairyBmcTemp =
  | { kind: 'reading'; tempC: string; recordedAt: string; targetC: string | null; overTarget: boolean }
  | { kind: 'no_unit' }
  | { kind: 'no_readings'; unitId: string; targetC: string | null };

export type DairyCoverage =
  | { kind: 'measured'; poured: number; enrolled: number; shareBps: number }
  | { kind: 'no_memberships' };

/** The flag COUNT is real per pour; the retained sample, the re-test, the decision and the member's notification are
 *  recorded nowhere — hence `workflow: 'not_built'`. */
export interface DairyFlagSummary { total: number; water: number; other: number; kinds: string[]; workflow: 'not_built' }

/** What the window's pours are worth before deductions — and whether a rate card that priced them carries bonus
 *  slabs the pricing engine ignores (it always does: `bonus_rules` is read by nothing). */
export interface DairyAccrual {
  kind: 'accrued';
  amountMinor: string;
  currencyCode: string;
  window: DairyCycleWindow;
  bonusRulesIgnored: boolean;
  membersWithPours: number;
  /** How many bills EXIST for the window. Usually zero: the cycle-close job is instantiated nowhere. */
  billsExisting: number;
}

export interface DairyCounterCentre {
  mccId: string; code: string; name: string;
  litres: string; pours: number; pourers: number; membershipsEnrolled: number;
  fatPct: string | null; snfPct: string | null;
  amountMinor: string; flags: number;
  /** [TENANT-6d-2] This centre's own hours for the shift shown, or null when it has recorded none. */
  shiftWindow: DairyShiftWindow | null;
  analyzer: DairyAnalyzer;
  bmc: DairyBmcTemp;
  /**
   * [TENANT-6d-6] The two figures a live diversion makes disagree ON PURPOSE.
   *
   * `divertedIn` — pours this centre RECEIVED from another centre's roll. `divertedOut` — members routed here whose
   * milk was taken elsewhere. Before W170's playbook step 2 was buildable, a roll with no pours (or pours from nobody's
   * roll) could only mean something was wrong, so the board must now name which it is.
   */
  divertedIn: number;
  divertedOut: number;
}

export interface DairyCounterBoard {
  day: string;
  shift: DairyShift;
  shiftClock: DairyShiftClock;
  centres: DairyCounterCentre[];
  totals: { litres: string; pours: number; pourers: number; amountMinor: string; flags: number; fatPct: string | null; snfPct: string | null };
  coverage: DairyCoverage;
  flagSummary: DairyFlagSummary;
  accrual: DairyAccrual;
  window: DairyCycleWindow;
  payday: DairyPayday;
  cycleMix: Array<{ paymentCycle: string; members: number }>;
  /** The one promise on W167 that IS enforced end to end: UNIQUE(membership_id, collected_on, shift). */
  pourUniqueness: 'unique_membership_day_shift';
}


/* ------------------------------------------------------------------------------------------------------------ */
/* PC-56 TENANT-6c-6 · W169 — dairy payout cycles                                                               */
/* ------------------------------------------------------------------------------------------------------------ */

/** One cycle as the list route projects it: the row plus counts MEASURED from its bills and lines. */
export interface DairyBillCycle {
  id: string;
  paymentCycle: DairyPaymentCycle;
  periodStart: string;
  periodEnd: string;
  closesAt: string;
  /** RECORDED since 0157 — the cooperative's own setting, not a guess and not the canon's Friday. */
  payday: string;
  status: 'open' | 'closed' | 'previewed' | 'approved';
  closedAt: string | null;
  billsGeneratedAt: string | null;
  billsGenerated: number | null;
  billsSkipped: number | null;
  billsFailed: number | null;
  previewedAt: string | null;
  previewedBy: string | null;
  billsPreviewed: number | null;
  approvedAt: string | null;
  approvedBy: string | null;
  billsApproved: number | null;
  createdAt: string;
  /** Bills by status, counted — never stored beside the cycle where the two could drift. */
  bills: Record<string, number>;
  /** TENANT-6c-5's tile: the fortnight's withholdings, by type. */
  deductions: { totalMinor: string; byType: Record<string, string> };
}

/** Why an act cannot be pressed. Resolved on the server so no button on W169 is answered with a 403. */
export type DairyCycleActRefusal =
  | 'FLAG_OFF'              // the feature switch is down for this tenant — nobody can
  | 'NO_MANAGE'             // this operator lacks `dairy.manage`
  | 'NO_SETTLEMENT_CLOSE'   // ...or the second key, `settlement.close`
  | 'WRONG_STAGE'           // not yet: the cycle is still accruing, or already past this act
  | 'NOTHING_LEFT'          // no bill is waiting for this act
  | 'MAKER_IS_CHECKER';     // not you: you previewed this cycle, so somebody else signs it

/** Allowed, but say this first. */
export type DairyCycleActCaution =
  | 'BILLS_NOT_BUILT'   // the cadence has not billed this cycle — previewing records a preview nobody received
  | 'DISPUTES_OPEN';    // members are objecting; those bills are skipped, not blocked

export interface DairyCycleAct { can: boolean; refusal: DairyCycleActRefusal | null; caution: DairyCycleActCaution | null }

export interface DairyCycleBillRow {
  billId: string;
  membershipId: string;
  /** As RECORDED. Abbreviating a surname is a Latin-script rule that mangles Gujarati and Hindi names. */
  memberName: string | null;
  /** `AND2-••02` — the counter identifier, masked the way W168 masks it. */
  memberCodeMasked: string;
  /** [PC-56 TENANT-6d-3] True when the code above is today's card, not the one carried when this fortnight closed. */
  memberCodeIsCurrent: boolean;
  /**
   * [PC-56 TENANT-6d-3] Where this bill's milk was poured, biggest first.
   *
   * Replaces a single `mccCode` read from the membership's CURRENT route: the day a membership could move, every
   * closed fortnight would have re-attributed itself, and a fortnight in which the member DID move was poured at two
   * centres, so no single value would have been right. Empty for a bill with no collections behind it.
   */
  pouredCentres: Array<{ mccId: string; code: string; pours: number }>;
  /** Did this fortnight's milk come from more than one centre? W171's move, seen from the register. */
  spansCentres: boolean;
  litres: string;
  litresPerDay: string | null;
  avg30d: string | null;
  /** The days that average is OVER. A family that poured on four days has a four-day average, not a 30th of a month. */
  avg30dDays: number;
  grossMinor: string;
  deductionsMinor: string;
  netMinor: string;
  deductions: Array<{ typeCode: string | null; typeName: string | null; amountMinor: string; lines: number; applied: number; unsupportedReason: string | null }>;
  status: MilkBillStatus;
  disputeWindowEnds: string | null;
  openDisputes: number;
  /** Above this tenant's consent line with no fresh consent on file — this bill will REFUSE to pay until asked. */
  needsFreshConsent: boolean;
  /** BELOW the line, and the member objected anyway: the payment proceeds (6c-4's ruling) and the objection is shown
   *  rather than buried. The member's remedy here is the dispute route, and the desk can see there is one to answer. */
  memberRefusedBelowLine: boolean;
}

/** W169 composed: the register, its four tiles, and the acts. */
export interface DairyCycleConsole {
  currencyCode: string;
  /** The DATABASE's today, so *"accrued to 13 Jul"* is not a browser clock. */
  today: string;
  cycle: {
    id: string; paymentCycle: string; periodStart: string; periodEnd: string; closesAt: string; payday: string;
    status: string;
    /** `closed_unbilled` is the distinction the status column cannot make: shut, but not billed YET. */
    stage: 'accruing' | 'closed_unbilled' | 'billed' | 'previewed' | 'approved';
    previewedAt: string | null; previewedBy: string | null;
    approvedAt: string | null; approvedBy: string | null;
    billsGeneratedAt: string | null;
    billCounts: Record<string, number>; billsTotal: number;
  };
  cycles: Array<{ id: string; paymentCycle: string; periodStart: string; periodEnd: string; status: string; payday: string; billsTotal: number }>;
  /** W169's first tile. Measured from PRICED POURS — the only figure an open cycle has, because a bill is built when
   *  the window shuts and the canon's 312 mid-cycle drafts do not exist here. */
  accrual: { amountMinor: string; membersWithPours: number; days: number; billsExisting: number; bonusRulesIgnored: boolean };
  deductions: { totalMinor: string; byTypeCode: Record<string, string>; needingConsent: number; assemblyOn: boolean };
  payday: { payday: string; batchBuilt: false; paid: number; awaitingPayment: number };
  lastCycle: { id: string; periodStart: string; periodEnd: string; disputes: { total: number; open: number; resolvedBeforePayday: number; bills: number; allResolvedBeforePayday: boolean } } | null;
  totals: { bills: number; grossMinor: string; deductionsMinor: string; netMinor: string; litres: string };
  page: { rows: DairyCycleBillRow[]; nextCursor: string | null; totals: { grossMinor: string; deductionsMinor: string; netMinor: string; litres: string; rows: number } };
  /** The tenant's own two numbers — never the canon's 25%. `automaticPct` is the lower, and is what software may take. */
  consent: { consentPct: number; assemblyPct: number; automaticPct: number };
  acts: { preview: DairyCycleAct; approve: DairyCycleAct };
  /** Whether the cadence that closes cycles and builds bills is on for this tenant at all. */
  cadenceOn: boolean;
  openDisputes: number;
}


/* ------------------------------------------------------------------------------------------------------------ */
/* PC-56 TENANT-6d-1 · W170 — the BMC monitor                                                                   */
/* ------------------------------------------------------------------------------------------------------------ */

/** A bulk milk cooler. Temperatures are one-decimal strings, volumes two-decimal strings — never doubles. */
export interface DairyBmcUnit {
  id: string;
  mccId: string;
  /** Deci-degrees on the wire only where the API already speaks them; the monitor sends formatted strings. */
  minDeci: number;
  targetDeci: number;
  toleranceDeci: number;
  capacityCenti: string;
  volumeCenti: string | null;
  volumeAt: string | null;
  volumeBy: string | null;
  iotDeviceRef: string | null;
  model: string | null;
  serialNo: string | null;
  /** An OPERATOR's statement, never inferred from the milk being cold. */
  compressorState: 'healthy' | 'attention' | 'unknown';
  compressorStateAt: string | null;
  compressorStateBy: string | null;
  isActive: boolean;
  retiredAt: string | null;
  createdAt?: string;
}

/**
 * [PC-56 OPS-3b · OPS3-B17] What `POST /v1/dairy/bmc/readings` accepts (`RecordBmcReadingSchema`, strict): exactly one of `unitId` / `deviceRef`,
 * the temperature as a one-decimal string, an optional humidity. No `recordedAt` — the server records the time of a manual reading.
 */
export interface DairyBmcReadingInput {
  deviceRef?: string;
  unitId?: string;
  tempC: string;
  humidityPct?: string;
}

/** The answer to a reading — `BmcReadingService.record`'s return, field for field. `recordedAt` is the SERVER's time. */
export interface DairyBmcReading {
  id: string;
  unitId: string;
  tempC: string;
  isBreach: boolean;
  /** `in_range` | `above_band` | `below_min` — freezing is a fault too, not a cooler doing well. */
  verdict: 'in_range' | 'above_band' | 'below_min';
  recordedAt: string;
  band: { minC: string; maxC: string };
}

export interface DairyBmcTile {
  unitId: string;
  mccId: string;
  mccCode: string;
  mccName: string;
  operatorUserId: string | null;
  tempC: string | null;
  verdict: 'in_range' | 'above_band' | 'below_min' | null;
  /** A sensor that stopped reporting is NOT a cold tank: `stale` carries the age that makes it a gap. */
  telemetry: { state: 'live' | 'stale' | 'never'; ageMinutes: number | null; silenceMinutes: number };
  band: { minC: string; targetC: string; maxC: string };
  capacityLitres: string;
  volumeLitres: string | null;
  fillPct: number | null;
  volumeAt: string | null;
  compressor: { state: 'healthy' | 'attention' | 'unknown'; at: string | null };
  deviceRef: string | null;
  model: string | null;
  serialNo: string | null;
  readings24h: number;
  breaches24h: number;
}

export type DairyBmcPlaybookStep = 'operator_confirm' | 'divert_next_shift' | 'test_before_pooling';

export interface DairyBmcMonitor {
  now: string;
  units: DairyBmcTile[];
  aboveBand: number;
  focus: {
    unitId: string;
    hours: number;
    points: Array<{ atMinutesAgo: number; at: string; tempC: string; isBreach: boolean }>;
    /**
     * TENANT-6d-1 shipped every step as `built: false` — a diversion was an act on memberships with no record and a
     * union pickup is a phone call to an entity this platform does not model. **TENANT-6d-6 built step 2**, so `built`
     * is a boolean and answers PER COOPERATIVE (the act is behind `dairy_shift_diversion`). Step 3 is still false.
     */
    playbook: Array<{ step: DairyBmcPlaybookStep; due: boolean; atDeci: number | null; built: boolean }>;
  } | null;
  /** The TENANT's thresholds (0162 settings), not the canon's 7.5 and 8.0. */
  thresholds: { divertC: string; condemnC: string; silenceMinutes: number };
  quarter: {
    days: number; readings: number; breaches: number; units: number;
    /** Basis points, or null when there are no readings — never a 100% claimed from nothing. */
    timeInRangeBp: number | null;
    /** W170's *"0 L milk lost"* is not measurable on this platform, and this says so with what it would need. */
    litresLost: { kind: 'not_measurable'; needs: string[] };
  };
  alerting: {
    breachRules: number;
    silentRules: number;
    recipients: number;
    /**
     * The tightest active `device_silent` threshold IN MINUTES, or null when no rule watches silence.
     *
     * TENANT-6d-1 reported `silenceExpressible: false` here, because the threshold could only be whole hours and
     * W170's fifteen minutes was unreachable by any rule. TENANT-6d-5 made it minutes, so the question changed from
     * *"can this be said"* to *"what does this cooperative actually watch for"*.
     */
    silenceRuleMinutes: number | null;
    /** Whether that threshold is the same number the screen uses for a gap. Null when no rule exists. Not forced
     *  equal — but two numbers for one promise is worth saying out loud. */
    silenceMatchesGap: boolean | null;
    /** How often the evaluator runs, so a two-minute threshold is not printed as a two-minute guarantee. */
    evaluationMinutes: number;
    /** Is the ops alert catalogued at all (migration 0086)? */
    eventCatalogued: boolean;
    /** Can its SMS leg render? No SMS template existed from PC-55 until TENANT-6d-1 seeded three — and SMS is the
     *  channel a village operator actually has, so every alert produced a push and a failed text. */
    smsDeliverable: boolean;
    /** Is `ops.alert_critical` catalogued (0165)? Until it was, every CRITICAL ops alert was suppressed on push, SMS
     *  and voice inside a recipient's quiet hours, because quiet-hours bypass is decided by the catalogue event's
     *  priority and `ops.alert_fired` is catalogued `important`. */
    criticalCatalogued: boolean;
    /** Can the critical alert's VOICE leg render — an active `ivr` template with a serving version? W170's *"operator
     *  alerted (SMS + call)"* is about this leg. */
    criticalVoiceDeliverable: boolean;
  };
  /** Is *"Call MCC-AND-03 operator"* switched on for this cooperative (`dairy_bmc_call`, default OFF)? */
  callEnabled: boolean;
  /** Is the playbook's *"divert evening shift"* switched on (`dairy_shift_diversion`, default OFF)? The playbook's own
   *  `built` flag carries it per step; this is the screen's shorthand for saying why the step is not offered. */
  diversionEnabled: boolean;
}

/* ------------------------------------------------------------------------------------------------------------ */
/* PC-56 TENANT-6d-5 · W170's call, W2521–W2523's shared MUTATE chain                                            */
/* ------------------------------------------------------------------------------------------------------------ */

export const DAIRY_BMC_CALL_REFUSALS = [
  'NO_MANAGE', 'UNIT_NOT_FOUND', 'UNIT_RETIRED', 'NOBODY_HOLDS_CENTRE', 'CALLING_YOURSELF',
  'REASON_REQUIRED', 'REASON_TOO_LONG',
] as const;
export type DairyBmcCallRefusal = (typeof DAIRY_BMC_CALL_REFUSALS)[number];

/** W2521's *"the object"* — what the confirm step reviews. A PERSON and a tank; never a phone number. */
export interface DairyBmcCallObject {
  unitId: string;
  mccCode: string;
  mccName: string;
  tempC: string | null;
  /** False when the reading is older than the tenant's silence threshold — often the very reason for the call. */
  tempIsCurrent: boolean;
  gapMinutes: number | null;
  operatorName: string | null;
  /** Custody is recorded but the holder's name cannot be verified against this cooperative's roles. The call can still
   *  be placed (the provider bridges by id); a name nothing stands behind is not printed. */
  operatorUnnamed: boolean;
  heldSince: string | null;
}

export interface DairyBmcCallPreview {
  object: DairyBmcCallObject;
  allowed: boolean;
  refusals: DairyBmcCallRefusal[];
  /** The reason as it will be recorded — trimmed, so the screen shows what the audit row will hold. */
  reason: string | null;
}

/* ------------------------------------------------------------------------------------------------------------ */
/* PC-56 TENANT-6d-6 · W170's playbook step 2 — the diversion                                                    */
/* ------------------------------------------------------------------------------------------------------------ */

export const DAIRY_DIVERSION_REFUSALS = [
  'NO_MANAGE', 'NO_OVERRIDE', 'SAME_CENTRE', 'FROM_NOT_FOUND', 'TO_NOT_FOUND', 'TO_INACTIVE',
  'IN_THE_PAST', 'TOO_FAR_AHEAD', 'ALREADY_DIVERTED', 'REASON_REQUIRED', 'REASON_TOO_LONG',
  'MAKER_IS_CHECKER', 'NOT_FOUND', 'ALREADY_APPROVED', 'ALREADY_CANCELLED', 'POURS_ALREADY_IN',
] as const;
export type DairyDiversionRefusal = (typeof DAIRY_DIVERSION_REFUSALS)[number];

export type DairyDiversionState = 'requested' | 'live' | 'cancelled';

export interface DairyDiversion {
  id: string;
  fromMccId: string;
  toMccId: string;
  /** `YYYY-MM-DD` — the day whose shift is diverted, in the cooperative's own calendar. */
  divertedOn: string;
  shift: DairyShift;
  reason: string;
  requestedBy: string;
  requestedAt: string;
  /** Null until a dairy lead signs it. An unsigned diversion is a request, and a request moves no milk. */
  approvedBy: string | null;
  approvedAt: string | null;
  cancelledBy: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  state: DairyDiversionState;
  /** Members routed to the SENDING centre on that day — W170's *"87 pourers"*, counted from the route history as of
   *  the diverted day rather than from today's routing. */
  affectedMembers?: number;
  /**
   * [PC-56 TENANT-6d-8] WHAT THIS PLATFORM MAY HONESTLY SAY ABOUT TELLING THEM. 6d-6 had `membersNotified: false` here
   * and every screen printed *"not told"*; the notice exists now, so this says which of five things happened —
   * `queued` being the strongest, because delivery is per person per channel and lives in the delivery report.
   */
  notice: DairyNoticeState;
  /** When the notice was handed to the outbox, and for how many members. Null until a dairy lead signs it. */
  noticeQueuedAt?: string | null;
  noticeRecipients?: number | null;
  /** The retraction, if the diversion was called off after its notice went out. */
  retractionQueuedAt?: string | null;
  retractionRecipients?: number | null;
}

/**
 * [PC-56 TENANT-6d-8] `not_enabled` · `not_signed` · `nobody_to_tell` · `queued` · `retracted`.
 *
 * There is no `sent`, deliberately: the platform hands the notice to the outbox inside the signing transaction and
 * everything after that — a phone that is off, a voice leg the provider refused — is delivery, which the notice report
 * answers from the delivery log.
 */
export type DairyNoticeState = 'not_enabled' | 'not_signed' | 'nobody_to_tell' | 'queued' | 'retracted';

/** The delivery log's account of one diversion's notice. `delivery` is null when nothing was announced. */
export interface DairyDiversionNotice {
  diversionId: string;
  state: DairyNoticeState;
  /** How many members the notice was queued FOR — the receipt, not a delivery claim. */
  queuedFor: number | null;
  queuedAt: string | null;
  retractionQueuedFor?: number | null;
  retractionQueuedAt?: string | null;
  delivery: {
    /** Delivery attempts (one per person per channel). */
    rows: number;
    /** PEOPLE at least one channel reached — what a cooperative means by *"how many were told"*. */
    people: number;
    byStatus: Record<string, number>;
    byChannel: Record<string, number>;
    byLanguage: Record<string, number>;
    byEvent: Record<string, number>;
  } | null;
}

/** The confirm step's answer: the object, the size of the decision, and every reason it would be refused. */
export interface DairyDiversionPreview {
  allowed: boolean;
  refusals: DairyDiversionRefusal[];
  divertedOn: string;
  affectedMembers: number;
  fromCode: string | null;
  fromName: string | null;
  toCode: string | null;
  toName: string | null;
  /**
   * [PC-56 TENANT-6d-8] WILL THESE MEMBERS BE TOLD, IF THIS IS SIGNED? A boolean and not a state, because a preview
   * asks what WILL happen while every `DairyNoticeState` records what DID — and squeezing one into the other is how a
   * screen ends up printing *"nobody to tell"* about eighty-seven families.
   */
  noticeEnabled: boolean;
}

export interface DairyDiversionRow extends DairyDiversion {
  fromCode: string; fromName: string; toCode: string; toName: string;
}

export interface DairyBmcCallResult {
  maskedCallId: string;
  unitId: string;
  calleeUserId: string;
  reason: string;
  placedAt: string;
}


/* ------------------------------------------------------------------------------------------------------------ */
/* PC-56 TENANT-6d-2 · W171 — MCC centres, custody and the preference mix                                       */
/* ------------------------------------------------------------------------------------------------------------ */

export type DairyCustodyState = 'held' | 'nobody' | 'unrecorded' | 'disagrees';

/**
 * Who is holding a centre's milk.
 *
 * `unrecorded` means the centre names an operator the platform will not stand behind — including one who holds no
 * active role in this cooperative, which `mcc_centres.operator_user_id` allowed until 0163 because it references the
 * PLATFORM-WIDE `users` table. `disagrees` means the column and the open custody row name different people and the
 * board refuses to choose between them.
 */
export interface DairyCentreCustody {
  state: DairyCustodyState;
  operatorUserId: string | null;
  operatorName: string | null;
  /** `+9198****4321` — the platform's one masking rule, never the raw number. */
  operatorPhoneMasked: string | null;
  since: string | null;
  days: number | null;
  columnUserId: string | null;
}

export type DairyTankCondition = 'no_unit' | 'never' | 'stale' | 'in_range' | 'above_band' | 'below_min';

/** One centre as W171's table row shows it. */
export interface DairyCentreRow {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  capacityLitresShift: string | null;
  /** The serial is MASKED (`…S412`): a device serial is not a figure a browse screen should export. */
  analyzer: { model: string | null; serialMasked: string | null };
  members: number;
  custody: DairyCentreCustody;
  hours: { morning: DairyShiftWindow | null; evening: DairyShiftWindow | null };
  /** *"active · BMC warm"* — judged by TENANT-6d-1's own band arithmetic, not a second rule written in SQL. */
  tank: { condition: DairyTankCondition; unitId: string | null; tempC: string | null; bandMaxC: string | null; ageMinutes: number | null };
}

/** W171's footer, *"3 centres · 312 memberships total ✓"* — where the tick is a check that the counts add up. */
export interface DairyCentreReconciliation {
  centres: number; shown: number; total: number; reconciles: boolean; unaccounted: number;
}

/**
 * One membership preference, with the cycle that actually exists for it.
 *
 * `pending` is the honest state for a preference no cycle has opened for yet: TENANT-6c-1 ensures one cycle per
 * DISTINCT preference and bills filter on it, so the choice IS honoured — once the cadence has run.
 */
export interface DairyPreferenceRow {
  paymentCycle: string;
  members: number;
  shareBp: number | null;
  state: 'honoured' | 'pending';
  window: { from: string; to: string; payday: string; status: string } | null;
}

export interface DairyCentresConsole {
  now: string;
  centres: DairyCentreRow[];
  reconciliation: DairyCentreReconciliation;
  preferences: DairyPreferenceRow[];
  honoured: { all: boolean; pending: string[] };
  tanksNeedingAttention: number;
  hoursUnrecorded: number;
  custodyGaps: { unrecorded: number; nobody: number; disagrees: number };
  /**
   * [PC-56 TENANT-6d-3] `transferBuilt` is TRUE now: W171's move shipped together with the three reads that would
   * otherwise have started lying (the register's centre, the quality desk's card, the counter's roll).
   */
  gaps: { transferBuilt: true; shiftWindowHistory: false; reliefOperator: false };
  /** Is the move switched on for THIS cooperative? `transferBuilt` says the platform can; this says the tenant may. */
  transferEnabled: boolean;
  /** How many memberships have ever moved. */
  moved: number;
}

/** One row of a centre's custody register. */
export interface DairyCentreCustodyRow {
  id: string;
  mccId: string;
  operatorUserId: string;
  assignedAt: string;
  assignedBy: string | null;
  endedAt: string | null;
  endedBy: string | null;
  reason: string | null;
}

export interface AssignMccOperatorInput { operatorUserId: string; reason?: string }
export interface SetMccShiftWindowInput { shift: 'morning' | 'evening'; opens?: string; closes?: string }


/* ------------------------------------------------------------------------------------------------------------ */
/* PC-56 TENANT-6d-3 · W171 — the move, and the route history that keeps it honest                              */
/* ------------------------------------------------------------------------------------------------------------ */

/**
 * One period a membership spent at one centre under one card.
 *
 * Inclusive whole days in the cooperative's own calendar (0164), because a pour is dated and a card is handed over at a
 * counter in the morning. `validTo: null` is the current route.
 */
export interface DairyMembershipRoute {
  id: string;
  membershipId: string;
  mccId: string;
  memberCode: string;
  validFrom: string;
  validTo: string | null;
  movedBy: string | null;
  reason: string | null;
}

export type DairyMoveRefusal =
  | 'FLAG_OFF' | 'NO_MANAGE' | 'MEMBERSHIP_INACTIVE' | 'SAME_CENTRE' | 'CENTRE_INACTIVE'
  | 'CODE_TAKEN' | 'CODE_HELD_AT_DESTINATION' | 'BEFORE_LAST_POUR' | 'BEFORE_ROUTE_START' | 'NO_CURRENT_ROUTE';

export type DairyMoveCaution = 'SPLITS_OPEN_CYCLE' | 'UNBILLED_POURS_AT_OLD_CENTRE' | 'DEBT_FOLLOWS_MEMBER';

/**
 * Can this membership move, and from when.
 *
 * `earliestFrom` is populated on every verdict, including an allowed one: *"not today, she poured here this morning —
 * from tomorrow"* is the only useful form of this answer at a counter.
 */
export interface DairyMoveVerdict {
  can: boolean;
  refusal: DairyMoveRefusal | null;
  caution: DairyMoveCaution | null;
  earliestFrom: string | null;
  current: { mccId: string; memberCode: string; validFrom: string; validTo: string | null } | null;
}

export interface MoveMembershipInput {
  toMccId: string;
  /** REQUIRED. This platform does not number a cooperative's cards (Law 6). */
  newMemberCode: string;
  effectiveFrom?: string;
  reason?: string;
}


/* ------------------------------------------------------------------------------------------------------------ */
/* PC-56 TENANT-6d-4 · W2517–W2520 + W2555–W2558 — the shared form chain's review step                          */
/* ------------------------------------------------------------------------------------------------------------ */

/**
 * One line of the read-only review: what was typed, and what will actually be STORED.
 *
 * `stored` is the value normalised by the same functions the writer uses — `"4"` becomes `"4.0"`, `"2000"` becomes
 * `"2000.00"`. That column is the difference between a review step and an echo of a form.
 */
export interface DairyReviewField {
  name: string;
  entered: string | null;
  stored: string | null;
  /** True when the platform will store something other than what was typed. */
  normalised: boolean;
}

/** A reason the write would be refused, against the field to blame — or `null` for a permission or a flag. */
export interface DairyReviewRefusal { field: string | null; code: string }

/**
 * What the act WILL write, and every reason it would be refused.
 *
 * The refusals are the act's own, computed from the same facts by the same function, so a review that reports `ready`
 * cannot be followed by a failure screen. `diff` is null for a create — W2518 says *"the diff against current values
 * **where applicable**"*, and an empty before/after table implies a comparison nobody made.
 */
/**
 * What a review is ASKED — the form's raw entries, every one an optional string.
 *
 * Not `CreateMccInput`. A review whose input schema were the create's would answer a mistyped id with a validator's
 * 400 instead of a reason written to be read, and several of its refusals could never be reached at all. The review
 * takes what the operator typed, however wrong, and answers with what would be stored and why not.
 */
export interface DairyMccReviewInput {
  code?: string; defaultName?: string; regionId?: string; lat?: string; lng?: string;
  operatorUserId?: string; operatorReason?: string; capacityLitresShift?: string;
  analyzerModel?: string; analyzerSerial?: string;
  morningOpensAt?: string; morningClosesAt?: string; eveningOpensAt?: string; eveningClosesAt?: string;
}

export interface DairyBmcReviewInput {
  mccId?: string; capacityLitres?: string; minTempC?: string; targetTempC?: string; toleranceC?: string;
  iotDeviceRef?: string; model?: string; serialNo?: string;
}

export interface DairyReview {
  ready: boolean;
  fields: DairyReviewField[];
  refusals: DairyReviewRefusal[];
  diff: Array<{ field: string; before: string | null; after: string | null }> | null;
  /** What the act is audited as, so the success screen can link to that entity's own trail. */
  entityType: string;
}

/* ================================================================================================================= */
/* PC-56 TENANT-6e-1 · W172 · DAIRY INSIGHTS                                                                          */
/* ================================================================================================================= */

/** The windows the API accepts. A closed set: every query behind the page prunes `milk_collections` partitions with it,
 *  and an arbitrary day count is a request able to read a cooperative's whole history in one page load. */
export type DairyInsightWindow = 30 | 90 | 180;

export interface DairyDayRange { from: string; to: string; days: number }

export interface DairyInsightRanges {
  current: DairyDayRange;
  /** The same number of days immediately before `current` — what *"vs previous 90d"* compares against. */
  previous: DairyDayRange;
  /** The floor the pourer cohorts were judged against (one year). */
  lookbackFrom: string;
  window: DairyInsightWindow;
}

/**
 * *"▲9% vs previous 90d"*, and the four ways that sentence can be unavailable.
 *
 * `deltaBps` is BASIS POINTS as a signed integer (9% is 900), so the page divides once rather than two screens
 * disagreeing by a tenth over the same two numbers. `from_zero` exists because a cooperative that collected nothing
 * last quarter has not improved by any percentage — every implementation that prints "+100%" there has chosen a number
 * to avoid saying so.
 */
export type DairyChange =
  | { kind: 'changed'; deltaBps: number; delta: string; from: string; to: string }
  | { kind: 'from_zero'; to: string }
  | { kind: 'to_zero'; from: string }
  | { kind: 'both_zero' }
  | { kind: 'no_previous' };

/**
 * *"not enough history — needs ≥ 2 full cycles"*, measured in CYCLES because that is the unit a secretary acts on:
 * 30 days is two cycles for one cooperative and one for another. `atLeast` marks a bounded answer — the earliest pour
 * is searched for only inside the one-year lookback, so a cooperative in its ninth season is told "over a year" rather
 * than being quoted 365 days as if it were a measurement.
 */
export type DairyHistoryVerdict =
  | { kind: 'no_data' }
  | { kind: 'not_enough_history'; days: number; needDays: number; cycle: string; cycleDays: number; haveCycles: number; atLeast: boolean }
  | { kind: 'ready'; days: number; cycle: string; cycleDays: number; haveCycles: number; atLeast: boolean };

/** *"Daily volume avg 4,180 L"*. Milli-litres, averaged over every CALENDAR day in the window — not over the days that
 *  had pours, which would flatter the cooperative whose centres were shut. `daysWithPours` is returned so the page can
 *  say "collected on 62 of 90 days", the sentence that explains a low average without excusing it. */
export interface DairyVolumeInsight {
  perDayMilli: string;
  totalMilli: string;
  days: number;
  basis: 'per_calendar_day';
  daysWithPours: number;
  change: DairyChange;
}

/**
 * *"Member ₹/L ₹51.60"* — **the counter rate, BEFORE deductions**, which is what `basis` says out loud.
 * `milk_collections.amount_minor` is what a pour earned when it was weighed; what a member receives is the bill's
 * `net_minor`, after feed credit, loan EMI, insurance and share. Those are different numbers and the second is always
 * smaller.
 *
 * `centiMinorPerLitre` is minor units per litre × 100: ₹51.60/L is 516000. The two extra places are kept because the
 * figure is a ratio of two large sums, and rounding to whole paise before comparing two windows makes a real ₹0.004
 * movement appear as ₹0.00 or ₹0.01 depending on nothing.
 */
export type DairyRatePerLitre =
  | { kind: 'no_pours' }
  | { kind: 'measured'; basis: 'gross_at_counter'; centiMinorPerLitre: string; amountMinor: string; milli: string; change: DairyChange };

/** *"pourers active 312, +18 this quarter · 4 win-backs"*. The three cohorts PARTITION the active set; `inconsistent`
 *  is returned instead of drawing a negative "continuing" count when they do not. */
export type DairyPourerCohorts =
  | { kind: 'no_pourers'; lookbackDays: number }
  | { kind: 'inconsistent'; active: number; newcomers: number; winBacks: number; lookbackDays: number }
  | {
      kind: 'measured'; active: number; newcomers: number; winBacks: number; continuing: number;
      lookbackDays: number; basis: 'first_pour_within_lookback'; change: DairyChange;
    };

/**
 * *"On-time payout streak · 24 cycles"* — **REFUSED, and it is the most quotable number on the screen.**
 *
 * A streak is `consecutive cycles where the money arrived on or before the promised day`. This platform has the promise
 * (`dairy_bill_cycles.payday`) and not the arrival: a cycle's status is `open|closed` only, `milk_bills.status` admits
 * `paid` with no instant beside it, and `payouts` has no `settled_at` at all. `cyclesClosed` and
 * `cyclesAllBillsApproved` are what stands in its place — weaker sentences, supportable ones.
 */
export interface DairyPayoutStreak {
  kind: 'not_recorded';
  missing: string[];
  cyclesClosed: number;
  cyclesAllBillsApproved: number;
}

/** *"Volume by shift (90d, weekly buckets)"*. Buckets are counted BACK from today, so the partial bucket lands at the
 *  left edge rather than showing a collapse in collection at the right edge, where the eye reads "now". Every bucket is
 *  present including the empty ones — a gap in the array becomes a compressed axis, and a compressed axis turns a
 *  shutdown into a smooth line. */
export interface DairyShiftBucket {
  from: string; to: string; days: number;
  byShift: Record<string, string>;
  totalMilli: string;
}

export interface DairyShiftSeries {
  buckets: DairyShiftBucket[];
  shifts: string[];
  bucketDays: number;
  firstBucketDays: number;
}

/* `DairyBonusSlab` and `DairyPremiumBand` are TENANT-6b-2's, reused unchanged. The insights panel and the quality desk
   count the same members against the same slab, and two declarations of that shape is how "184 pourers" comes to mean
   two different things in one client. */

/**
 * *"184 pourers in the fat ≥ 6.5 slab, was 141"*.
 *
 * `comparable` is false when the two windows measured different things — a "141 would-qualify" against a "184 earned"
 * is not a trend, it is a flag being switched on, and an arrow over it would credit the cooperative's milk for an act
 * of configuration.
 *
 * **The previous window is NOT labelled with today's flag.** This platform holds no feature-flag history, so what the
 * slabs were doing ninety days ago can only be inferred from money: a window where members were actually paid a premium
 * had the slabs applied. When nothing was paid then and premiums ARE being paid now, `previous.kind` is
 * `basis_unknown` — the slabs were either off back then or on with nobody clearing the band, and nothing records
 * which. Render that as "not known", never as a zero and never as a comparison.
 */
export type DairyPremiumPrevious = DairyPremiumBand | { kind: 'basis_unknown'; slabs: DairyBonusSlab[] };

export interface DairyPremiumTrend {
  current: DairyPremiumBand;
  previous: DairyPremiumPrevious;
  change: DairyChange | null;
  comparable: boolean;
}

/** *"zero spoilage"* — refused, reusing TENANT-6d-2's verdict rather than deciding it a second time: no relation on
 *  this platform reduces anybody's litres anywhere in the schema. */
export interface DairyLitresLost { kind: 'not_measurable'; needs: string[] }

export interface DairyInsightsReady {
  kind: 'ready';
  ranges: DairyInsightRanges;
  /** The window ends TODAY, which is a partial day until midnight — so the newest figures include a day still in
   *  progress, and the page says so rather than the reader assuming otherwise. */
  endsOnPartialDay: true;
  currencyCode: string;
  minorUnits: number;
  history: DairyHistoryVerdict;
  volume: DairyVolumeInsight;
  ratePerLitre: DairyRatePerLitre;
  pourers: DairyPourerCohorts;
  payoutStreak: DairyPayoutStreak;
  byShift: DairyShiftSeries;
  premium: DairyPremiumTrend;
  rateCards: DairyRateCardsInForce;
  spoilage: DairyLitresLost;
  /** The bonus actually PAID in the window — zero whenever `slabsApplied` is false, and then `premium.current.basis`
   *  is `would_qualify` and says so. */
  bonusMinor: string;
  slabsApplied: boolean;
  /** W172's restricted state: false means the aggregate is readable and one member's record is not. */
  memberDrillDown: boolean;
}

/** W172's six states, as a union rather than an object with nullable fields — five of them are not "the ready page with
 *  some values empty", and a flat shape is how a page ends up drawing a 90-day chart over four days of pours. */
export type DairyInsights =
  | { kind: 'not_enabled'; flag: string }
  | { kind: 'unavailable'; missing: string[] }
  | { kind: 'no_data'; ranges: DairyInsightRanges; history: DairyHistoryVerdict; memberDrillDown: boolean }
  | { kind: 'not_enough_history'; ranges: DairyInsightRanges; history: DairyHistoryVerdict; memberDrillDown: boolean; pourersSoFar: number }
  | DairyInsightsReady;

/* ---- PC-56 TENANT-6e-2 · the tenant EXPORT PLANE (W2553 queued, W2554 ready) ---------------------------------- */

export type ExportJobStatus = 'queued' | 'running' | 'ready' | 'failed' | 'expired';

/** W2553's ETA. `no_history` is *"no estimate yet"* — the platform has never finished an export, so it does not know how
 *  long one takes, and it says so rather than printing zero. */
export type ExportEta =
  | { kind: 'no_history' }
  | { kind: 'estimate'; seconds: number; basis: 'median_of_recent_runs'; sample: number; runsIncluded: number };

/** W2553's position: 1-based (`1` = next to be made) across the ONE worker queue every tenant shares. */
export interface ExportStanding { position: number; ahead: number; eta: ExportEta }

/** W2554's receipt. `rowCount` is DATA rows — the header line is not a row. `notes` is what the file admits (refused
 *  figures, bounds); a refused figure is never a row in the file. */
export interface ExportReceipt {
  fileName: string; rowCount: number; sha256: string; byteSize: number; contentType: string; generatedAt: string; requestedBy: string; notes: string[];
}

/** *"every fetch logged"* — served AND refused attempts, and any digest mismatch between stored and served bytes. */
export interface ExportFetchCounts { attempts: number; served: number; refused: number; mismatched: number; lastServedAt: string | null }

export type ExportDownloadState =
  | { kind: 'available'; linkTtlSec: number }
  | { kind: 'not_ready' }
  | { kind: 'file_expired'; expiredAt: string | null }
  | { kind: 'failed' };

export type ExportFailureCode = 'unknown_dataset' | 'dataset_disabled' | 'money_shape_missing' | 'producer_failed' | 'storage_failed' | 'too_many_attempts';

export interface ExportJob {
  id: string; datasetCode: string; params: Record<string, unknown>; status: ExportJobStatus; attempts: number; requestedBy: string;
  queuedAt: string; startedAt: string | null; generatedAt: string | null; failedAt: string | null; expiredAt: string | null; expiresAt: string | null;
  receipt: ExportReceipt | null;
  failure: { code: ExportFailureCode | string; detail: string | null } | null;
  /** Present ONLY while `queued`. */
  standing: ExportStanding | null;
  /** Present from `ready` on. */
  fetches: ExportFetchCounts | null;
  download: ExportDownloadState;
}

/** The 15-minute signed link. Present it as `?token=` on `downloadPath` BESIDE the session — the link authorises the
 *  file, the session says who fetched it. */
export interface ExportMintedLink { token: string; jti: string; expiresAt: string; ttlSec: number; downloadPath: string }

/* ================================================================================================================= */
/* PC-56 TENANT-8a · THE OVERRIDE — W180 / W181 + the template-form, template-mutate and templates-form chains         */
/* ================================================================================================================= */

/** The override form as a person fills it (strings; the chain carries them in the URL). */
export const TEMPLATE_OVERRIDE_FORM_FIELDS = ['eventCode', 'channel', 'languageCode', 'subject', 'body', 'reason'] as const;
export type TemplateOverrideFormInput = Partial<Record<(typeof TEMPLATE_OVERRIDE_FORM_FIELDS)[number], string>>;
export const TEMPLATE_OVERRIDE_ACTS = ['submit', 'approve', 'reject', 'withdraw', 'retire'] as const;
export type TemplateOverrideAct = (typeof TEMPLATE_OVERRIDE_ACTS)[number];
export type TemplateOverrideLifecycle = 'draft' | 'submitted' | 'approved' | 'submitted_to_provider' | 'rejected' | 'superseded';
/** Who answers this event × channel × language at send time: this tenant's approved override, the platform default, or nobody. */
export type TemplateServingSource = 'override' | 'platform' | 'none';
export type TemplateActRefusal =
  | 'NO_PERMISSION' | 'SECURITY_COPY_PLATFORM_ONLY' | 'CHANNEL_NOT_DEFAULT' | 'NO_OPEN_VERSION' | 'VERSION_CHANGED' | 'ILLEGAL_FROM_STATUS'
  | 'MAKER_IS_CHECKER' | 'NOT_AUTHOR' | 'NOTHING_SERVING' | 'REASON_REQUIRED' | 'REASON_TOO_LONG';
export interface TemplateActVerdict { act: TemplateOverrideAct; allowed: boolean; refusals: TemplateActRefusal[]; to: TemplateOverrideLifecycle | 'retired' | null }

export interface TemplateSlot {
  eventCode: string; channel: string; languageCode: string;
  priority: string; userCanOptOut: boolean; channelIsDefault: boolean; defaultChannels: string[];
  platform: { templateId: string | null; servingVersionNo: number | null; serves: boolean };
  override: { templateId: string | null; servingVersionNo: number | null; serves: boolean; servingSince: string | null; latestVersionNo: number | null; latestLifecycle: TemplateOverrideLifecycle | null; latestAt: string | null };
  source: TemplateServingSource;
  /** Security copy (opt-out-locked or critical): platform-controlled, no tenant override. */
  locked: boolean;
}
/** W180's header — every figure a live count. */
export interface TemplateSummary {
  eventsTotal: number; lockedEvents: number; eventsWithoutTemplate: string[]; whatsappServing: number; whatsappEvents: number;
  platformRows: number; platformServing: number; overrideRows: number; overridesServing: number; versionsOpen: number; versionsAtProvider: number;
}
export interface TemplateIndex { items: TemplateSlot[]; nextCursor: string | null; summary: TemplateSummary; canAuthor: boolean; canApprove: boolean }
export interface TemplateSegments { encoding: 'gsm7' | 'ucs2'; units: number; segments: number; perSegment: number; characters: number }
export interface TemplateVariable { name: string; sourceRef: string; sampleValue: string; isRequired: boolean }
export interface TemplateVersionRow {
  id: string; versionNo: number; lifecycle: TemplateOverrideLifecycle; subject: string | null; body: string; reason: string; rejectionReason: string | null; createdAt: string;
  authoredByUserId: string | null; authorName: string | null; authoredByYou: boolean; submittedAt: string | null;
  approvedByUserId: string | null; approverName: string | null; approvedByAdmin: boolean; approvedAt: string | null;
  rejectedByUserId: string | null; rejecterName: string | null; rejectedAt: string | null;
}
/** W181. */
export interface TemplateView {
  slot: TemplateSlot;
  event: { code: string; defaultName: string; priority: string; userCanOptOut: boolean; defaultChannels: string[] };
  variables: TemplateVariable[];
  platform: { templateId: string | null; words: { versionNo: number; subject: string | null; body: string } | null; rendered: string | null };
  override: { templateId: string; words: { versionNo: number; subject: string | null; body: string; approvedAt: string | null } | null; rendered: string | null; segments: TemplateSegments | null } | null;
  open: { id: string; versionNo: number; lifecycle: TemplateOverrideLifecycle; authoredByUserId: string | null; authoredByYou: boolean; rendered: string; segments: TemplateSegments | null } | null;
  versions: TemplateVersionRow[];
  acts: TemplateActVerdict[];
  provider: 'none' | 'dlt' | 'whatsapp';
  canAuthor: boolean; canApprove: boolean;
}
/** The form's review — `FormReview` plus what a member WILL receive. */
export interface TemplateOverrideReview extends FormReview {
  preview: {
    rendered: { subject: string | null; body: string } | null;
    segments: TemplateSegments | null; segmentBudget: number | null;
    variables: Array<{ name: string; sampleValue: string; isRequired: boolean; used: boolean }>;
    variablesDeclared: boolean; unknownTokens: string[]; missingRequired: string[];
    servesAfterApproval: boolean; provider: 'none' | 'dlt' | 'whatsapp'; nextVersionNo: number;
    servingToday: { source: TemplateServingSource; versionNo: number | null; subject: string | null; body: string | null };
  };
}
export interface TemplateCatalogueEvent { code: string; defaultName: string; priority: string; defaultChannels: string[]; userCanOptOut: boolean; batchable: boolean; locked: boolean }
export interface TemplateLanguage { code: string; nameEnglish: string; nameNative: string; tenantDeclared: boolean }
export interface TemplateActs { view: TemplateView; verdicts: TemplateActVerdict[] }

/* ------------------------------------------------------------------------------------------------------------------ */
/* PC-56 TENANT-8c · THE PAGES — W175 / W176 / W177 + the page-form, page-mutate, pages-form, faq-form, faq-mutate      */
/* chains. Every route of `cms/pages` and `cms/faq` has its method (F-14: before this wave none did).                  */
/* ------------------------------------------------------------------------------------------------------------------ */
export const CMS_PAGE_KINDS = ['static', 'policy', 'faq', 'help_article'] as const;
export type CmsPageKind = (typeof CMS_PAGE_KINDS)[number];
export type CmsPageStatus = 'draft' | 'published' | 'archived';
export const CMS_PAGE_ACTS = ['publish', 'archive', 'restore'] as const;
export type CmsPageAct = (typeof CMS_PAGE_ACTS)[number];
/** The form's fields, in the order the review prints them. */
export const CMS_PAGE_FORM_FIELDS = ['slug', 'pageKind', 'defaultTitle', 'body', 'languageCode', 'topic', 'reason'] as const;
/** `new` — New page / New FAQ entry; `version` — the editor's chain on a slug the cooperative may hold. */
export type CmsPageIntent = 'new' | 'version';
export type CmsPageWriteMode = 'new_page' | 'new_version' | 'edit_draft';
/** Who answers `by-slug` for this tenant: its own live version (whatever its number — F-14), the platform's, or nobody. */
export type CmsServingSource = 'own' | 'platform' | 'none';
export interface CmsServing { source: CmsServingSource; version: number | null }
export type CmsSlugState = 'published' | 'draft' | 'archived' | 'platform';
/** THERE IS NO READER: the surfaces that fetch `cms/*` (none) — printed by name, never previewed. */
export interface CmsReaderFact { surfaces: string[]; route: string; gap: string[] }

/** One published (or any) version as the API serves it. */
export interface CmsPage {
  id: string; slug: string; pageKind: CmsPageKind; defaultTitle: string; body: string; version: number; status: CmsPageStatus;
  publishedAt: string | null; createdAt?: string; updatedAt?: string; platform: boolean; languageCode: string | null; topic: string | null; sortOrder: number;
  publishedBy: string | null; archivedAt: string | null; archivedBy: string | null; archivedReason: string | null; createdBy: string | null; lastEditedBy: string | null;
}
export interface CmsPageQuery { pageKind?: string; state?: string; languageCode?: string; cursor?: string; limit?: number }
export interface CmsPageIndexItem {
  slug: string; pageKind: CmsPageKind; title: string; languageCode: string | null; topic: string | null; state: CmsSlugState; serving: CmsServing;
  own: { rows: number; latestVersion: number | null; latestStatus: CmsPageStatus | null; latestId: string | null; publishedVersion: number | null; publishedId: string | null; draftVersion: number | null; draftId: string | null; updatedAt: string | null };
  platform: { version: number | null; id: string | null; title: string | null; languageCode: string | null };
}
export interface CmsPageCounts { byKind: Record<string, number>; byState: Record<string, number>; slugs: number; platformOnly: number }
export interface CmsPageIndex { items: CmsPageIndexItem[]; nextCursor: string | null; counts: CmsPageCounts; canAuthor: boolean; canPublish: boolean; reader: CmsReaderFact }

export type CmsPageActRefusal =
  | 'NO_PERMISSION' | 'PLATFORM_PAGE' | 'ILLEGAL_FROM_STATUS' | 'MAKER_IS_CHECKER' | 'BODY_NOT_MARKDOWN' | 'DRAFT_OPEN'
  | 'ARCHIVE_REASON_REQUIRED' | 'ARCHIVE_REASON_UNKNOWN' | 'REASON_REQUIRED' | 'REASON_TOO_LONG' | 'REFUSED_BY_DATABASE';
export interface CmsPageActVerdict { act: CmsPageAct; allowed: boolean; refusals: CmsPageActRefusal[]; to: CmsPageStatus | null }
export interface CmsVersionView {
  id: string; version: number; status: CmsPageStatus; pageKind: CmsPageKind; defaultTitle: string; body: string; languageCode: string | null; topic: string | null; sortOrder: number;
  createdAt: string | null; publishedAt: string | null; archivedAt: string | null; archivedReason: string | null;
  authorName: string | null; publisherName: string | null; archiverName: string | null; editorName: string | null;
  authoredByYou: boolean; lastEditedByYou: boolean; acts: CmsPageActVerdict[];
}
export interface CmsSlugView {
  slug: string; pageKind: CmsPageKind | null; needsChecker: boolean;
  versions: CmsVersionView[]; draft: CmsVersionView | null; live: CmsVersionView | null; latest: CmsVersionView | null;
  platform: { id: string; version: number; pageKind: CmsPageKind; defaultTitle: string; body: string; languageCode: string | null } | null;
  serving: CmsServing; contiguous: boolean; languages: string[];
  canAuthor: boolean; canPublish: boolean; reader: CmsReaderFact;
}
export interface CmsVocabEntry { code: string; name: string; chosen: boolean; sortOrder: number }
export interface CmsVocabulary { kinds: CmsPageKind[]; topics: CmsVocabEntry[]; archiveReasons: CmsVocabEntry[]; languages: TemplateLanguage[] }
/** The form body: strings, as typed (values travel in the URL); `expect` is the review's own `mode:version` token. */
export interface CmsPageFormInput {
  slug?: string; pageKind?: string; defaultTitle?: string; body?: string; languageCode?: string; topic?: string; reason?: string;
  intent?: CmsPageIntent; expect?: string;
}
export interface CmsPageReview extends FormReview {
  preview: {
    mode: CmsPageWriteMode | null; version: number | null; draftId: string | null; expect: string | null; kind: string | null; needsChecker: boolean;
    servingToday: CmsServing; replacesPlatformVersion: number | null; historyVersions: number[]; faqPlace: number | null;
    rawHtmlTags: string[]; unsafeLinkSchemes: string[];
  };
}
export interface CmsPageWriteResult { id: string; slug: string; version: number; mode: CmsPageWriteMode; status: 'draft'; needsChecker: boolean }
export interface CmsPageActs {
  view: CmsSlugView; version: CmsVersionView | null; platformPage: boolean; verdicts: CmsPageActVerdict[]; archiveReasons: CmsVocabEntry[];
  servingAfter: { publish: CmsServing; archive: CmsServing }; restoreAs: number; supersedes: number | null;
}
export interface CmsPageActResult { id: string; slug: string; act: CmsPageAct; version: number; status: CmsPageStatus; before: Record<string, unknown>; after: Record<string, unknown> }

export type CmsFaqDirection = 'up' | 'down';
export type CmsFaqActRefusal = 'NO_PERMISSION' | 'NOT_FAQ' | 'ENTRY_NOT_IN_TOPIC' | 'AT_TOP' | 'AT_BOTTOM' | 'REASON_REQUIRED' | 'REASON_TOO_LONG';
export interface CmsFaqItem extends Omit<CmsPageIndexItem, 'serving'> { sortOrder: number; position: number | null; ofTopic: number; canMoveUp: boolean; canMoveDown: boolean }
export interface CmsFaqIndex {
  items: CmsFaqItem[]; topics: CmsVocabEntry[];
  tiles: { entries: number; published: number; drafts: number; bySourceLanguage: Array<{ code: string; n: number }>; byTopic: Array<{ topic: string; n: number }> };
  truncated: boolean; canAuthor: boolean; canPublish: boolean; reader: CmsReaderFact;
}
export interface CmsFaqMovePreview {
  allowed: boolean; refusals: CmsFaqActRefusal[]; topic: string | null; slug: string; title: string | null; position: number | null;
  order: Array<{ slug: string; sortOrder: number }>;
  plan: { ok: true; steps: Array<{ slug: string; from: number; to: number }>; order: string[] } | { ok: false; refusal: string } | null;
}
export interface CmsFaqMoveResult { id: string | null; slug: string; topic: string | null; order: string[]; position: number }

/* ------------------------------------------------------------------------------------------------------------------ */
/* PC-56 TENANT-8d · THE BANNERS — W173 / W174 + the banner-form, banner-mutate, banners-form, banners-mutate chains.   */
/* Every route of `cms/banners` has its method (F-14: before this wave none did).                                     */
/* ------------------------------------------------------------------------------------------------------------------ */
export const CMS_BANNER_STATES = ['draft', 'active', 'paused', 'archived'] as const;
export type CmsBannerState = (typeof CMS_BANNER_STATES)[number];
export const CMS_BANNER_PHASES = ['live', 'scheduled', 'ended', 'draft', 'paused', 'archived'] as const;
export type CmsBannerPhase = (typeof CMS_BANNER_PHASES)[number];
export const CMS_BANNER_ACTS = ['activate', 'pause', 'resume', 'archive'] as const;
export type CmsBannerAct = (typeof CMS_BANNER_ACTS)[number];
/** The banner form's own fields (the words are per language: `headline_<l>` · `body_<l>` · `cta_<l>`). */
export const CMS_BANNER_FORM_FIELDS = ['placement', 'mediaId', 'groupKey', 'targetUrl', 'roles', 'regions', 'startsDate', 'startsTime', 'endsDate', 'endsTime', 'reason'] as const;
export interface CmsBannerText { languageCode: string; headline: string; body: string | null; ctaLabel: string | null }
export interface CmsBannerAudience { roles: string[]; regions: string[] }
export interface CmsBannerImage { id: string; fileName: string; mimeType: string; scanStatus: string; clean: boolean }
export interface CmsBannerWall { date: string; time: string }
export interface CmsBanner {
  id: string; placement: string; mediaId: string; targetUrl: string | null; audience: CmsBannerAudience; startsAt: string; endsAt: string;
  groupKey: string | null; slotOrder: number; state: CmsBannerState; phase: CmsBannerPhase; clickCount: number;
  activatedAt: string | null; pausedAt: string | null; pausedReason: string | null; archivedAt: string | null; archivedReason: string | null;
  createdAt?: string; updatedAt?: string; version: string; legacyLanguageCode: string | null; texts: CmsBannerText[];
}
export interface CmsBannerIndexItem extends CmsBanner {
  timezone: string; startsLocal: CmsBannerWall; endsLocal: CmsBannerWall; languages: string[]; missingLanguages: string[]; everyone: boolean; image: CmsBannerImage | null;
}
export interface CmsBannerPlacement { code: string; name: string; chosen: boolean; legacy: boolean; sortOrder: number }
export interface CmsBannerCounts { byPhase: Record<string, number>; byPlacement: Record<string, number>; total: number }
export interface CmsBannerQuery { phase?: string; placement?: string; languageCode?: string; cursor?: string; limit?: number }
export interface CmsBannerIndex {
  items: CmsBannerIndexItem[]; nextCursor: string | null; counts: CmsBannerCounts; placements: CmsBannerPlacement[]; canManage: boolean; reader: CmsReaderFact; requiredLanguages: string[];
}
export type CmsBannerActRefusal = 'NO_PERMISSION' | 'ILLEGAL_FROM_STATE' | 'TEXT_MISSING' | 'MEDIA_NOT_YOURS' | 'MEDIA_NOT_IMAGE' | 'MEDIA_NOT_CLEAN' | 'WINDOW_ENDED' | 'AUDIENCE_INVALID'
  | 'BANNER_NOT_FOUND' | 'REASON_REQUIRED' | 'REASON_TOO_LONG' | 'REFUSED_BY_DATABASE';
export interface CmsBannerActVerdict { act: CmsBannerAct; allowed: boolean; refusals: CmsBannerActRefusal[]; to: CmsBannerState | null; missingLanguages: string[] }
export interface CmsBannerActivation { codes: string[]; missingLanguages: string[]; unknown: string[] }
export interface CmsBannerRegion { id: string; path: string; name: string; level: number }
export interface CmsBannerReach { matched: number; byLanguage: Array<{ code: string; members: number; hasText: boolean }>; hiddenNoText: number; considered: number; truncated: boolean }
export interface CmsBannerView extends CmsBannerIndexItem {
  offeredLanguages: string[]; hiddenLanguages: string[]; activation: CmsBannerActivation; acts: CmsBannerActVerdict[];
  audienceRegions: CmsBannerRegion[]; reach: CmsBannerReach;
  slot: { position: number | null; of: number; order: string[] };
  siblings: Array<{ id: string; placement: string; state: CmsBannerState; mediaId: string; languages: string[] }>;
  who: { author: string | null; lastEditor: string | null; activatedBy: string | null; pausedBy: string | null; archivedBy: string | null };
  expect: string; canManage: boolean; reader: CmsReaderFact; requiredLanguages: string[];
}
export interface CmsBannerVocabulary {
  placements: CmsBannerPlacement[]; roles: Array<{ code: string; name: string }>; regions: CmsBannerRegion[]; images: Array<{ id: string; s3Key: string; mimeType: string; kind: string; scanStatus: string }>;
  timezone: string | null; requiredLanguages: string[]; languages: Array<{ code: string; nameEnglish: string; nameNative: string; required: boolean }>; notDeclarable: string[];
}
/** The form as strings (values travel in the URL): the fields above + `headline_<l>` · `body_<l>` · `cta_<l>`. */
export type CmsBannerFormInput = Partial<Record<(typeof CMS_BANNER_FORM_FIELDS)[number], string>> & { intent?: 'new' | 'edit'; expect?: string } & Record<string, string | undefined>;
export interface CmsBannerReview extends FormReview {
  preview: {
    mode: 'create' | 'update' | null; bannerId: string | null; state: CmsBannerState; phaseAfter: CmsBannerPhase | null; placement: string | null; slotPlace: number | null; placementChanged: boolean;
    timezone: string | null; startsAt: string | null; endsAt: string | null; texts: CmsBannerText[]; missingLanguages: string[]; activatable: boolean; liveNow: boolean;
    audience: CmsBannerAudience; everyone: boolean; groupKey: string | null; targetUrl: string | null; expect: string | null;
  };
  reach: CmsBannerReach | null;
}
export interface CmsBannerWriteResult { id: string; mode: 'create' | 'update'; state: CmsBannerState; missingLanguages: string[]; activatable: boolean }
export interface CmsBannerActs { banner: CmsBanner & { timezone: string; startsLocal: CmsBannerWall; endsLocal: CmsBannerWall }; verdicts: CmsBannerActVerdict[]; activation: CmsBannerActivation; reader: CmsReaderFact }
export interface CmsBannerActResult { id: string; act: CmsBannerAct; state: CmsBannerState; phase: CmsBannerPhase; before: { state: CmsBannerState; phase: CmsBannerPhase } }
export type CmsBannerSlotRefusal = 'NO_PERMISSION' | 'BANNER_ARCHIVED' | 'NOT_IN_SLOT' | 'AT_TOP' | 'AT_BOTTOM' | 'REASON_REQUIRED' | 'REASON_TOO_LONG';
export interface CmsBannerSlotPreview {
  allowed: boolean; refusals: CmsBannerSlotRefusal[]; placement: string; id: string; direction: CmsFaqDirection;
  before: Array<{ id: string; headline: string | null }>; after: Array<{ id: string; headline: string | null }> | null; position: number | null; reader: CmsReaderFact;
}
export interface CmsBannerSlotResult { id: string; placement: string; order: string[]; position: number }
export interface CmsLiveBanner { id: string; placement: string; slotOrder: number; mediaId: string; targetUrl: string | null; endsAt: string; phase: CmsBannerPhase; text: CmsBannerText }
export interface CmsLiveBanners { items: CmsLiveBanner[]; languageCode: string | null; reader: CmsReaderFact }

// --- PC-56 TENANT-8e · THE BROADCAST PLANE (an in-app announcement — no WhatsApp provider exists) ---------------------
export const BROADCAST_STATUSES = ['draft', 'scheduled', 'queued', 'sending', 'sent', 'failed', 'cancelled'] as const;
export type BroadcastStatus = (typeof BROADCAST_STATUSES)[number];
export const BROADCAST_ACTS = ['send', 'cancel'] as const;
export type BroadcastAct = (typeof BROADCAST_ACTS)[number];
export const BROADCAST_FORM_FIELDS = ['title', 'body', 'audienceRoleCode', 'scheduledAt', 'channel'] as const;
export interface BroadcastFormInput { title?: string; body?: string; audienceRoleCode?: string; scheduledAt?: string; channel?: string }
export interface BroadcastChannelCounts {
  channel: string; total: number; sent: number; delivered: number; read: number; failed: number; held: number; suppressed: number;
  queued: number; released: number; other: number; failedBy: Record<string, number>; suppressedBy: Record<string, number>;
}
/** Counted from the DELIVERY LOG (never a copy): `sent` = rows sent/delivered/read on every channel; `inapp` = members holding the item. */
export interface BroadcastCounts {
  recipients: number; sent: number; delivered: number; read: number; failed: number; held: number; suppressed: number; queued: number; other: number;
  inapp: number; channels: BroadcastChannelCounts[];
}
export interface TenantBroadcast {
  id: string; audienceRoleCode: string | null; title: string; body: string; status: BroadcastStatus | string; channel: 'inapp' | 'whatsapp' | string;
  scheduledAt: string | null; scheduledLocal?: string | null; eligibleCount: number; createdByUserId?: string;
  sendRequestedBy: string | null; sendRequestedAt: string | null; queuedAt: string | null; fannedOutAt: string | null;
  failedAt: string | null; failureReason: string | null; cancelledBy: string | null; cancelledAt: string | null; cancelReason: string | null;
  createdAt?: string; updatedAt?: string; counts?: BroadcastCounts | null;
}
export interface BroadcastPage { items: TenantBroadcast[]; nextCursor: string | null; byStatus: Record<string, number>; zone: string | null; canSend: boolean }
export interface BroadcastView { broadcast: TenantBroadcast; counts: BroadcastCounts | null; zone: string | null; canSend?: boolean }
export interface BroadcastRole { code: string; name: string; members: number }
export interface BroadcastChannelImpact { channel: string; now: number; held: number; optedOut: number; noDevice: number }
export interface BroadcastImpact {
  at: string; examined: number; audience: number; cut: boolean; channels: BroadcastChannelImpact[]; heldUntil: string | null;
  windows: { own: number; tenantDefault: number; none: number };
}
export interface BroadcastFormReview extends FormReview {
  stored: { title: string | null; body: string | null; audienceRoleCode: string | null; scheduledAt: string | null; channel: string | null };
  mode: 'create' | 'update';
}
export interface BroadcastPreview {
  review: BroadcastFormReview;
  audience: { roleCode: string | null; size: number; everyone: number };
  templates: { required: string[]; gaps: string[]; sendable: boolean };
  channel: { value: 'inapp'; whatsappConnected: boolean };
  impact: BroadcastImpact | null; zone: string | null;
}
export interface BroadcastActVerdict { act: BroadcastAct; allowed: boolean; refusals: string[]; gaps: string[]; to: string | null }
export interface BroadcastActs { view: BroadcastView; verdicts: BroadcastActVerdict[]; preview: BroadcastPreview | null }

// --- PC-56 TENANT-8e · WHATSAPP, declared honestly (W425–W430) ------------------------------------------------------
export interface WhatsAppRefusal { code: string; owner: 'founder_provider_decision' | 'admin_11b_q1' | 'tenant_support_desk' | 'platform_whatsapp_bot' | string; instead: string | null }
export interface WhatsAppHub {
  provider: { connected: boolean; messageProviders: Array<{ code: string; category: string }> };
  templates: { byChannel: Array<{ channel: string; platform: number; own: number }>; whatsappServing: number; whatsappOverrides: number; eventsDeclaringWhatsApp: string[] };
  broadcasts: { windowDays: number; byStatus: Record<string, number>; fannedOut: number; cut: boolean; counts: Omit<BroadcastCounts, 'channels'> };
  optin: { recorded: boolean; collectionState: 'not_collected'; version: number | null };
  refused: WhatsAppRefusal[];
}
export interface WhatsAppOptinPolicy { sources: string[]; consentStatement: string; collectionState: 'not_collected'; version: number; updatedAt: string; updatedBy: string | null; createdAt: string }
export interface WhatsAppOptinView { policy: WhatsAppOptinPolicy | null; sources: Array<{ code: string; name: string }>; collectionState: 'not_collected'; canManage: boolean; providerConnected: boolean }
export interface WhatsAppOptinInput { sources?: string[]; consentStatement?: string; expectVersion?: number }
export interface WhatsAppOptinReview extends FormReview { stored: { sources: string[]; consentStatement: string | null }; mode: 'create' | 'update'; collectionState: 'not_collected' }

/* ================================================================================================================= */
/* PC-56 TENANT-SW-b · AMBASSADOR PAY RUNS (W160 / W161) · ATTENDANCE REVIEW (W165) · WAGE RUNS + ADVANCES (W166) ·     */
/* SCHEMES DESK (W202 / W203). Money is minor-unit strings (Law 2); phones are masked; every null carries its reason.    */
/* ================================================================================================================= */
export type AmbassadorRunKind = 'weekly' | 'exception';
export type AmbassadorRunStatus = 'prepared' | 'confirmed' | 'refused' | 'paid' | 'partially_paid' | 'unfunded';
export type AmbassadorRunLineStatus = 'pending' | 'paid' | 'unfunded' | 'failed';
/** The "Funding" line — a REAL read of the tenant Main balance against the run's total, with when it was read. */
export interface AmbassadorRunFunding { mainBalanceMinor: string; totalMinor: string; covers: boolean; shortfallMinor: string; readAt: string }
export interface AmbassadorRunPrepared { id: string; kind: AmbassadorRunKind; status: 'prepared'; periodEnd: string; payDate: string; lineCount: number; totalCommissionMinor: string; totalStipendMinor: string; fundingCheck: AmbassadorRunFunding }
export interface AmbassadorRunLine {
  id: string; ambassadorId: string; displayName: string | null; phoneMasked: string | null; commissionMinor: string; earningCount: number; stipendMinor: string;
  stipendMonth: string | null; totalMinor: string; status: AmbassadorRunLineStatus; shortfallMinor: string | null; failureCode: string | null; attempts: number;
  payoutId: string | null; txnId: string | null; paidAt: string | null;
}
export interface AmbassadorRun {
  id: string; tenantId: string; kind: AmbassadorRunKind; ambassadorId: string | null; periodStart: string | null; periodEnd: string; payDate: string; status: AmbassadorRunStatus;
  preparedBy: string | null; preparedAt: string; prepareReason: string; confirmedBy: string | null; confirmedAt: string | null; confirmReason: string | null;
  refusedBy: string | null; refusedAt: string | null; refuseReason: string | null; totalCommissionMinor: string; totalStipendMinor: string; totalMinor: string; lineCount: number;
  fundingCheck: AmbassadorRunFunding; lastPayCheck: AmbassadorRunFunding | null; paidMinor: string; lastPaidAt: string | null; createdAt: string;
  /** `job` = prepared by the Thursday 23:00 IST job (any tenant_admin may confirm); `person` = prepared by `preparedBy` (who may not confirm). */
  maker: 'job' | 'person';
}
export interface AmbassadorRunDetail extends AmbassadorRun { lines: AmbassadorRunLine[]; viewerIsMaker: boolean }
export interface AmbassadorRunCurrent { run: AmbassadorRunDetail | null; nextAutoPrepareAt: string; nextPayDate: string }
export interface AmbassadorRunPayOutcome { runId: string; confirmedBy?: string; paid: number; unfunded: number; failed: number; paidMinor: string; status: string }
/** W160 "Owed this week … pays Friday": the open run's line + ITS date, or `noRunReason: 'no_run_prepared'` (never a promise). */
export interface AmbassadorPay {
  run: { runId: string; status: AmbassadorRunStatus; kind: AmbassadorRunKind; payDate: string; periodEnd: string; line: AmbassadorRunLine } | null;
  noRunReason: 'no_run_prepared' | null;
  stipendsPaid: Array<{ month: string; amountMinor: string; runId: string }>;
}
export interface AmbassadorDetail extends AmbassadorRosterRow { pay?: AmbassadorPay }

export type AttendanceReviewFilter = 'all' | 'clean' | 'needs_review' | 'paper_backfill' | 'unconfirmed_24h' | 'confirmed' | 'refused';
export interface AttendanceReviewRow {
  id: string; assignmentId: string; bookingId: string; bookingNo: string | null; workDate: string; workerId: string; workerShortName: string | null; workerPhoneMasked: string;
  clockInAt: string | null; clockOutAt: string | null; fenceDistanceM: number | null; outOfFence: boolean; hoursRegular: string | null; hoursOvertime: string | null;
  method: 'self' | 'paper_backfill' | 'supervisor_vouch' | string; reviewStatus: 'none' | 'needs_review' | 'vouched' | 'refused'; status: string; confirmed: boolean;
  confirmedBy: string | null; confirmedAt: string | null; vouchedBy: string | null; vouchReason: string | null; recordedBy: string | null; backfillMediaId: string | null;
  backfillReason: string | null; paid: boolean; viewerIsWorker: boolean; viewerIsEmployer: boolean;
}
export interface AttendanceReviewSummary {
  clean: number; needsReview: number; paperBackfill: number; unconfirmed24h: number; workersToday: number; activeJobs: number; fenceM: number;
  offlineDeviceStore: { built: false; reason: string };
}
export interface AttendanceBackfillInput { assignmentId: string; workDate: string; hoursRegular: number; hoursOvertime?: number; mediaId: string; reason: string }

export type WageLineStatus = 'paid' | 'retrying' | 'failed' | 'skipped_unfunded';
export interface WageRun { id: string; runDate: string; status: string; preparedBy: string | null; bookingsConsidered: number; lineCount: number; grossMinor: string; advanceRecoveryMinor: string; netMinor: string; startedAt: string; finishedAt: string | null }
export interface WageRunLine {
  id: string; runId: string; bookingId: string; bookingNo: string | null; assignmentId: string; workerId: string; workerShortName: string | null; workerPhoneMasked: string | null;
  payoutId: string | null; grossMinor: string; advanceRecoveryMinor: string; netMinor: string; daysConfirmed: number; status: WageLineStatus; attempts: number;
  nextRetryAt: string | null; lastError: string | null; runDate?: string;
}
export interface WageManualPayout { id: string; bookingId: string; bookingNo: string | null; workerShortName: string | null; workerPhoneMasked: string; grossMinor: string; advanceRecoveryMinor: string; netMinor: string; status: string; paidBy: string | null; createdAt: string }
export interface AdvanceTotals { outstandingMinor: string; workers: number; advances: number }
export interface WageToday {
  runDate: string; runAt: string; run: WageRun | null; lines: WageRunLine[]; manual: WageManualPayout[]; retryLadder: WageRunLine[];
  paidLast7Days: { netMinor: string; workerDays: number }; advancesOutstanding: AdvanceTotals; lane: { built: false; reason: string };
}
export interface WageRunDetail { run: WageRun; lines: WageRunLine[]; manual: WageManualPayout[] }
export type AdvanceStatus = 'requested' | 'approved' | 'disbursed' | 'recovering' | 'recovered' | 'rejected' | 'written_off';
export interface WorkerAdvance {
  id: string; assignmentId: string | null; bookingId: string | null; bookingNo: string | null; workerId: string; workerShortName: string | null; workerPhoneMasked: string | null;
  amountMinor: string; recoveredMinor: string; outstandingMinor: string; expectedWageMinor: string | null; capMinor: string | null; status: AdvanceStatus | string;
  requestedBy: string | null; requestReason: string | null; approvedBy: string | null; approvedAt: string | null; approveReason: string | null; rejectReason: string | null;
  disbursalTxnId: string | null; createdAt: string; writeOff: { built: false; reason: string };
}
export interface AdvancePage extends Page<WorkerAdvance> { totals: AdvanceTotals | null }
export interface AdvanceCap { assignmentId: string; expectedWageMinor: string; capMinor: string; rule: string }

export type SchemePipelineGroup = 'under_verification' | 'clarification_needed' | 'submitted' | 'draft' | 'approved_disbursed_fy' | 'rejected_appealed';
export interface SchemeDeskSummary {
  fy: { start: string; end: string; label?: string };
  openApplications: number; openSchemes: number;
  rejectionRateFy: { rejected: number; decided: number; ratePct: number | null; reason?: string };
  benefitsLandedFy: { minor: string | null; transfers: number; members: number; method: string; reason?: string };
  eligibleNotApplied: { count: number | null; reason?: string; sweeps?: Array<{ schemeId: string; sweepId: string; runDate: string; eligibleNotApplied: number }> };
  statusCounts: Record<string, number>;
  campWorklist: { built: false; reason: string };
}
export interface SchemeDeskRow { schemeId: string; code: string; name: string; category: string | null; window: unknown; version: number; isActive: boolean; openApplications: number; allApplications: number; fyBenefitMinor: string | null; fyTransfers: number }
export interface SchemeSweep {
  id: string; schemeId: string; schemeVersion: number; runDate: string; status: 'queued' | 'running' | 'done' | 'failed' | string; requestedBy: string; reason: string;
  membersEvaluated: number; eligibleCount: number; eligibleNotApplied: number; startedAt: string | null; finishedAt: string | null; failure: string | null; createdAt: string;
}
export interface SchemeBlocker { code: string; note: string | null; reasonCode: string | null }
export interface SchemePipelineItem {
  id: string; status: string; waitingDays: number | null; applicantShortName: string | null; applicantPhoneMasked: string; blocker: SchemeBlocker | null;
  assistedBy: { userId: string; shortName: string | null } | null; selfFiled: boolean; govtAppRef: string | null;
  rejection: { code: string; label: Record<string, string>; fix: Record<string, string> } | null; submittedAt: string | null; decidedAt: string | null; formFields: string[];
}
export interface SchemePipeline {
  scheme: { id: string; code: string; name: string; benefitSummary: unknown; version: number; isActive: boolean };
  fy: { start: string; end: string }; group: SchemePipelineGroup; counts: Record<string, number>; items: SchemePipelineItem[]; nextCursor: string | null;
  sweeps: SchemeSweep[]; tabsAreFilters: { canonDefect: string; note: string }; campWorklist: { built: false; reason: string };
}
export interface SchemeSweepView {
  sweep: SchemeSweep; output: 'call_list_only'; autoApply: { built: false; reason: string };
  items: Array<{ id: string; userId: string; shortName: string | null; phoneMasked: string; eligible: boolean; reasons: string[]; inputs: Record<string, unknown>; alreadyApplied: boolean }>;
  nextCursor: string | null;
}

// --- PC-56 STORE-3c · B4 — one card of the PUBLIC auction list (`GET /v1/storefront/auctions?group=`) — no reserve amount, no winner, no order
// id, no bidder identity; every figure the server's ---
export type PublicAuctionGroup = 'live' | 'upcoming' | 'ended';
export interface PublicAuctionCard {
  auctionId: string; auctionNo: string | null; status: string; kind: string; isOpen: boolean;
  lot: { title: string; unitCode: string; quantity: string; organisation: { slug: string; name: string } | null };
  currencyCode: string | null; exponent: number | null;
  reserveMet: boolean; hasBids: boolean; bidderCount: number; sealedHidden: boolean;
  currentBidMinor: string | null; minNextBidMinor: string;
  startsAt: string; endsAt: string; decisionDueAt: string | null; antiSnipe: { triggerSec: number; extendSec: number };
  emd: { flatMinor: string | null; pctBps: number | null };
}

// --- PC-56 STORE-2c · B7 — the PUBLIC auction read (`GET /v1/storefront/auctions/:id`) — every figure the SERVER's; no bidder identity ---
export interface PublicAuction {
  auctionId: string; auctionNo: string | null; status: string; kind: string; isOpen: boolean;
  lot: { title: string; unitCode: string; quantity: string; organisation: { slug: string; name: string } | null; district: string | null };
  currencyCode: string; exponent: number | null;
  /** founder 2a D1: met / not met only — the reserve amount is never sent. */
  reserveMet: boolean; hasBids: boolean; bidCount: number; sealedHidden: boolean;
  currentBidMinor: string | null; lotTotalMinor: string | null; minNextBidMinor: string; minNextLotTotalMinor: string;
  startsAt: string; endsAt: string; antiSnipe: { triggerSec: number; extendSec: number };
  emd: { flatMinor: string | null; pctBps: number | null };
  balanceDueHours: number;
  /** newest first; NO identity — the time and (unless a sealed auction is still open) the amount */
  bids: Array<{ at: string; amountMinor: string | null }>;
  /** only with a session of THIS organisation */
  viewer: { bestBidMinor: string | null; leading: boolean; won: boolean; orderId: string | null } | null;
}
