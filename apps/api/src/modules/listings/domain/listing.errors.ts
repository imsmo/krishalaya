// modules/listings/domain/listing.errors.ts
// Typed domain errors — every failure has a stable code (mapped to HTTP +
// i18n key by core/http/exception.filter). Never throw bare Error in prod.
import { DomainError } from '../../../shared/errors/app-error';

export class ListingNotFoundError extends DomainError {
  constructor(id: string) { super('LISTING_NOT_FOUND', `Listing ${id} not found`, 404); }
}
export class SellerNotFoundError extends DomainError {
  constructor(id: string) { super('SELLER_NOT_FOUND', `Seller ${id} not found`, 404, { id }); }
}
export class IllegalListingTransitionError extends DomainError {
  constructor(from: string, to: string) {
    super('LISTING_ILLEGAL_TRANSITION', `Cannot move listing from ${from} to ${to}`, 409,
      { from, to });
  }
}
export class InsufficientStockError extends DomainError {
  constructor(requested: number, available: number) {
    super('LISTING_INSUFFICIENT_STOCK', `Requested ${requested} exceeds available ${available}`, 409,
      { requested, available });
  }
}
export class InvalidPriceError extends DomainError {
  constructor(reason: string) { super('LISTING_INVALID_PRICE', reason, 422); }
}
export class ListingConcurrencyError extends DomainError {
  constructor(id: string) {
    super('LISTING_CONCURRENCY_CONFLICT', `Listing ${id} was modified concurrently; retry`, 409);
  }
}
export class ListingNotEditableError extends DomainError {
  constructor(id: string, status: string) {
    super('LISTING_NOT_EDITABLE', `Listing ${id} cannot be edited in status ${status}`, 409, { status });
  }
}
export class InvalidRepostDurationError extends DomainError {
  constructor(days: number) { super('LISTING_INVALID_REPOST_DURATION', `Repost duration must be 1–60 days (got ${days})`, 422, { days }); }
}
export class InvalidExtendDurationError extends DomainError {
  constructor(days: number) { super('LISTING_INVALID_EXTEND_DURATION', `Extend duration must be 1–30 days (got ${days})`, 422, { days }); }
}
export class TrustDocumentMediaInvalidError extends DomainError {
  constructor() { super('LISTING_TRUST_DOCUMENT_MEDIA_INVALID', 'Media asset is not a clean, owned document', 422, {}); }
}
export class PhotoMediaInvalidError extends DomainError {
  constructor() { super('LISTING_PHOTO_MEDIA_INVALID', 'Media asset is not a clean, owned image', 422, {}); }
}
export class TooManyPhotosError extends DomainError {
  constructor(max: number) { super('LISTING_TOO_MANY_PHOTOS', `A listing may have at most ${max} photos`, 422, { max }); }
}

// ---- PC-56 TENANT-2a · QC (W126/W127) ----
export class ListingSelfReviewError extends DomainError {
  constructor(code: 'QC_OWN_LISTING' | 'QC_OWN_DRAFT', message: string) { super(code, message, 403, {}); }
}
export class ListingRejectReasonError extends DomainError {
  constructor(message: string) { super('QC_REJECT_REASON', message, 422, {}); }
}
export class UnknownRejectReasonError extends DomainError {
  constructor(code: string, known: string[]) {
    super('QC_UNKNOWN_REJECT_REASON',
      `"${code}" is not a rejection reason this platform teaches with — the vocabulary is: ${known.join(', ')} (lookup 'listing_reject_reason'). Nothing was decided.`, 422, { code, known });
  }
}

// ---- PC-56 TENANT-2b · detail + form (W124/W125) ----
export class OnBehalfConsentMissingError extends DomainError {
  constructor(memberUserId: string) {
    super('LISTING_ONBEHALF_CONSENT',
      'staff-created listings need the member\'s recorded on-behalf consent (purpose on_behalf_listing) before anything is created — their produce, their yes', 403, { memberUserId });
  }
}
export class ArchiveReasonError extends DomainError {
  constructor() {
    super('LISTING_ARCHIVE_REASON',
      'archiving removes the listing from every buyer surface and the seller is told why — a reason of at least 5 characters is required, and the seller sees it', 422, {});
  }
}
export class ListingInQcError extends DomainError {
  constructor() {
    super('LISTING_IN_QC',
      'this listing is waiting for QC — a reviewer decides it (approve publishes, reject teaches). To edit it instead, withdraw it back to draft first', 409, {});
  }
}

// ---- PC-56 FOLLOW-1b · THE SELLER VERBS (founder D-1 / Q-T1): a seller never releases a platform hold and never takes a lot out of a
// live auction. Refused BY NAME so every client can say which of the two it is; 0258's trigger is the guarantee behind both.
export class ListingHeldByPlatformError extends DomainError {
  constructor(id: string) {
    super('LISTING_HELD_BY_PLATFORM',
      `Listing ${id} is held by the platform's moderation desk — only the desk releases it. Nothing was changed.`, 409, { status: 'held' });
  }
}
export class ListingInAuctionError extends DomainError {
  constructor(id: string) {
    super('LISTING_IN_AUCTION',
      `Listing ${id} is under auction — only the auction moves it on (settle, cancel or no sale). Nothing was changed.`, 409, { status: 'reserved_auction' });
  }
}
