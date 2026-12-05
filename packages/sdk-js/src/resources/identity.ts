// @krishalaya/sdk-js · KYC + bank-account resources (module 1, identity). KYC submission references an uploaded
// media id (the doc image) — raw doc numbers are NEVER sent (only a masked value); review is admin-only (server).
// Bank accounts store a SERVER-derived vault ref + last-4/IFSC only — never a raw account number, never a client ref. Both POSTs
// require an Idempotency-Key (Law 3). KYC is gated server-side by the `kyc` flag.
import { HttpClient } from '../http';
import { KycClaim, KycClaimResult, KycSkipReason, KycDeskOverview, KycDeskRow, KycDeskQueueQuery, KycDeskRecord, KycDeskCatalogue, KycSubmitInput, KycSubmitReview, KycSubmitResult, KycActPreview, KycActResult, KycDeskAct, KycDocument, KycReviewItem, KycDocType, BankAccount, Address, AddressCreateInput, AddressUpdateInput, AddressWriteResult, AddressRemoveResult, EkycStartResult, EkycVerifyResult, EkycSessionSummary, BankCheckView, BankCheckDeskRow, BankCheckReveal, BusinessKycStatus, BusinessType } from '../types';

export class KycResource {
  constructor(private readonly http: HttpClient) {}
  /** Accepted document types (seeded catalogue). Lets the client show a name + submit a real docTypeId. */
  async docTypes(signal?: AbortSignal): Promise<KycDocType[]> {
    return (await this.http.request<KycDocType[]>('GET', 'kyc/doc-types', { signal })).data;
  }
  /** Submit a KYC document (docTypeId + uploaded mediaId). Status starts 'pending' (manual review). */
  async submit(input: { docTypeId: string; mediaId: string; roleId?: string; docNoMasked?: string; issuedBy?: string; validFrom?: string; validUntil?: string }, idempotencyKey: string): Promise<{ id: string }> {
    return (await this.http.request<{ id: string }>('POST', 'kyc', { idempotencyKey, body: input })).data;
  }
  /** The caller's KYC documents + statuses (optionally filtered). */
  async list(status?: string, signal?: AbortSignal): Promise<KycDocument[]> {
    return (await this.http.request<KycDocument[]>('GET', 'kyc', { query: { status }, signal })).data;
  }
  /** Tenant-admin: review a member's KYC doc (approve/reject). Needs identity.approve — authorized SERVER-SIDE,
   * tenant-scoped (NOT god-mode, Law 11). The reviewer never sees raw doc numbers (masked only). */
  // [PC-56 TENANT-9a] on the desk's rules now: `kyc.review`, maker ≠ checker, evidence before decision, a coded reason,
  // and an Idempotency-Key (required). Prefer `deskAct`.
  async review(id: string, input: { decision: 'verify' | 'reject'; reason?: string; reasonCode?: string }, idempotencyKey: string): Promise<{ status: string }> {
    return (await this.http.request<{ status: string }>('POST', `kyc/${encodeURIComponent(id)}/review`, { idempotencyKey, body: input })).data;
  }

  // --- PC-56 TENANT-9a · THE KYC DESK (W121 / W122 / W2319–W2325) ---
  /** W121: the organisation's documents (verified COMPUTED, missing types named) + the member desk tiles. */
  async desk(signal?: AbortSignal): Promise<KycDeskOverview> {
    return (await this.http.request<KycDeskOverview>('GET', 'kyc/desk', { signal })).data;
  }
  /** W121's queue (GET-form filters; keyset — pass back `nextCursor`). */
  async deskQueue(q: KycDeskQueueQuery = {}, signal?: AbortSignal): Promise<{ items: KycDeskRow[]; nextCursor: string | null }> {
    const r = await this.http.request<KycDeskRow[]>('GET', 'kyc/desk/queue', { query: { ...q, limit: q.limit ?? 25 } as Record<string, string | number | undefined>, signal });
    return { items: r.data, nextCursor: (r.meta?.nextCursor as string | null) ?? null };
  }
  /** The submit form's catalogue (types per subject, what each evidences, the member's roles, the reasons). */
  async deskCatalogue(userId?: string, signal?: AbortSignal): Promise<KycDeskCatalogue> {
    return (await this.http.request<KycDeskCatalogue>('GET', 'kyc/desk/catalogue', { query: { userId }, signal })).data;
  }
  /** W2320: the review the API computes (read-only — no key). */
  async deskPreview(input: KycSubmitInput): Promise<KycSubmitReview> {
    return (await this.http.request<KycSubmitReview>('POST', 'kyc/desk/preview', { body: input })).data;
  }
  /** W2321: submit — keyed by the review page. */
  async deskSubmit(input: KycSubmitInput, idempotencyKey: string): Promise<KycSubmitResult> {
    return (await this.http.request<KycSubmitResult>('POST', 'kyc/desk/documents', { idempotencyKey, body: input })).data;
  }
  /** W122: one document — roles, validity, history, the acts as verdicts. */
  async deskDocument(id: string, signal?: AbortSignal): Promise<KycDeskRecord> {
    return (await this.http.request<KycDeskRecord>('GET', `kyc/desk/documents/${encodeURIComponent(id)}`, { signal })).data;
  }
  /** W2323: the verdict at confirm (read-only — no key). */
  async deskActPreview(id: string, act: KycDeskAct, input: { reasonCode?: string; note?: string } = {}): Promise<KycActPreview> {
    return (await this.http.request<KycActPreview>('POST', `kyc/desk/documents/${encodeURIComponent(id)}/acts/${encodeURIComponent(act)}/preview`, { body: input })).data;
  }
  /** W2324: the act — keyed by the confirm page. A reveal answers a 15-minute signed link (recorded first). */
  async deskAct(id: string, act: KycDeskAct, input: { reasonCode?: string; note?: string }, idempotencyKey: string): Promise<KycActResult> {
    return (await this.http.request<KycActResult>('POST', `kyc/desk/documents/${encodeURIComponent(id)}/acts/${encodeURIComponent(act)}`, { idempotencyKey, body: input })).data;
  }

  // --- PC-56 TENANT-SW-c · W157 "Take next" / W158 "Skip (take next)" ---
  /** Claim the oldest pending member document you may decide (15 minutes). Keyed. */
  async claimNext(idempotencyKey: string): Promise<KycClaimResult> {
    return (await this.http.request<KycClaimResult>('POST', 'kyc/queue/claim', { idempotencyKey })).data;
  }
  /** Your live claim, or null. */
  async myClaim(signal?: AbortSignal): Promise<KycClaim | null> {
    return (await this.http.request<KycClaim | null>('GET', 'kyc/queue/claims/mine', { signal })).data;
  }
  /** Skip with a coded reason (`other` needs a note ≥ 10) and take the next one. Keyed. */
  async skipClaim(claimId: string, input: { reasonCode: KycSkipReason; note?: string }, idempotencyKey: string): Promise<KycClaimResult> {
    return (await this.http.request<KycClaimResult>('POST', `kyc/queue/claims/${encodeURIComponent(claimId)}/skip`, { idempotencyKey, body: input })).data;
  }
  /** Give the document back to the queue. */
  async releaseClaim(claimId: string): Promise<{ released: true; documentId: string }> {
    return (await this.http.request<{ released: true; documentId: string }>('POST', `kyc/queue/claims/${encodeURIComponent(claimId)}/release`, {})).data;
  }

  // --- eKYC through the vendor-neutral port (PC-56 KYC-1b, D-6). No Aadhaar number and no OTP pass through the app: start returns
  // the vendor's consent screen to open; the SERVER fetches the result itself (callback or `completeEkyc`). PAN / GSTIN are one call. ---
  /** Begin an Aadhaar check through DigiLocker. Returns the session id + the URL to open. Idempotent (Law 3).
   * Needs a granted `kyc_identity_verification` consent first (EKYC_CONSENT_REQUIRED); refused EKYC_NOT_OFFERED while no vendor runs
   * (`switched_off`, `no_provider`, or `awaiting_contract` for a vendor whose adapter awaits its contract). */
  async startEkyc(input: { docType: 'aadhaar' }, idempotencyKey: string): Promise<EkycStartResult> {
    return (await this.http.request<EkycStartResult>('POST', 'kyc/ekyc/start', { idempotencyKey, body: input })).data;
  }
  /** Back from the vendor's consent screen: the server fetches the result itself and says what it found. */
  async completeEkyc(sessionId: string): Promise<EkycVerifyResult> {
    return (await this.http.request<EkycVerifyResult>('POST', `kyc/ekyc/sessions/${encodeURIComponent(sessionId)}/complete`, {})).data;
  }
  /** A synchronous PAN check (the raw PAN is sent once; only a masked value + last-4 are kept). Idempotent. */
  async checkPan(input: { pan: string }, idempotencyKey: string): Promise<EkycVerifyResult> {
    return (await this.http.request<EkycVerifyResult>('POST', 'kyc/ekyc/pan', { idempotencyKey, body: input })).data;
  }
  /** A synchronous GSTIN check. Its check character is validated by the server first (GSTIN_CHECKSUM_INVALID, nothing sent). */
  async checkGstin(input: { gstin: string }, idempotencyKey: string): Promise<EkycVerifyResult> {
    return (await this.http.request<EkycVerifyResult>('POST', 'kyc/ekyc/gstin', { idempotencyKey, body: input })).data;
  }
  /** The caller's recent eKYC sessions (masked-only). */
  async ekycSessions(signal?: AbortSignal): Promise<EkycSessionSummary[]> {
    return (await this.http.request<EkycSessionSummary[]>('GET', 'kyc/ekyc/sessions', { signal })).data;
  }

  // --- Business KYC (buyer, P0-5). The RAW gstin/pan are sent ONCE on submit; the server validates + masks them,
  // and only ever returns masked values (DPDP §4). Submit is an upsert (re-submit resets to 'pending'). ---
  /** Submit (or re-submit) the caller's business-KYC profile. Returns the masked stored profile. */
  async submitBusiness(input: { businessType: BusinessType; legalName: string; gstin?: string; pan: string; docMediaIds?: string[] }): Promise<BusinessKycStatus> {
    return (await this.http.request<BusinessKycStatus>('POST', 'kyc/business', { body: input })).data;
  }
  /** The caller's OWN business-KYC status (masked). `status:'none'` when nothing has been submitted yet. */
  // --- PC-54 W54-1: reviewer read-models (Approve-gated server-side) ---
  /** The reviewer QUEUE: cross-user submissions by status (default pending), keyset-paged. */
  async reviewQueue(params: { status?: 'pending' | 'verified' | 'rejected' | 'expired'; cursor?: string; limit?: number } = {}, signal?: AbortSignal): Promise<{ items: KycReviewItem[]; nextCursor: string | null }> {
    const r = await this.http.request<KycReviewItem[]>('GET', 'kyc/review/queue', { query: { status: params.status, cursor: params.cursor, limit: params.limit ?? 50 }, signal });
    return { items: r.data, nextCursor: (r.meta?.nextCursor as string | null) ?? null };
  }
  /** The reviewer CASE read: submission facts + mediaId evidence pointer (PII arrives masked). */
  async reviewCase(id: string, signal?: AbortSignal): Promise<KycReviewItem> {
    return (await this.http.request<KycReviewItem>('GET', `kyc/review/${encodeURIComponent(id)}`, { signal })).data;
  }

  /** PC-54 W54-14: my verified documents nearing expiry (default 90 days) — the licence reminder feed. */
  async expiringDocuments(days = 90, signal?: AbortSignal): Promise<KycDocument[]> {
    return (await this.http.request<KycDocument[]>('GET', 'kyc/expiring', { query: { days }, signal })).data;
  }

  async businessStatus(signal?: AbortSignal): Promise<BusinessKycStatus> {
    return (await this.http.request<BusinessKycStatus>('GET', 'kyc/business', { signal })).data;
  }
  /** Tenant-admin: review a member's business-KYC (approve/reject). Needs identity.approve (server-side). */
  async reviewBusiness(id: string, input: { decision: 'verify' | 'reject'; reason?: string }): Promise<{ id: string; status: string }> {
    return (await this.http.request<{ id: string; status: string }>('POST', `kyc/business/${encodeURIComponent(id)}/review`, { body: input })).data;
  }
}

export class BankAccountsResource {
  constructor(private readonly http: HttpClient) {}
  async list(signal?: AbortSignal): Promise<BankAccount[]> {
    return (await this.http.request<BankAccount[]>('GET', 'bank-accounts', { signal })).data;
  }
  /** Add a UPI payout destination by its UPI ID. PC-56 KYC-1a (E-6): the client never sends a vault reference (the server
   * refuses one, BANK_VAULT_REF_FROM_CLIENT, and derives its own); a bank account goes through `addFull` (server tokenise). */
  async add(input: { accountKind: 'upi'; upiId: string; holderName?: string; isPrimary?: boolean }, idempotencyKey: string): Promise<BankAccount> {
    return (await this.http.request<BankAccount>('POST', 'bank-accounts', { idempotencyKey, body: input })).data;
  }
  /** P1-16 · add a FULL bank account: send the raw account number + IFSC ONCE; the SERVER tokenises it at the
   * gateway and persists ONLY the vault ref + last-4 (raw number never stored/logged). Idempotency-keyed (Law 3). */
  async addFull(input: { accountNumber: string; ifsc: string; holderName: string; isPrimary?: boolean }, idempotencyKey: string): Promise<{ id: string; verification?: BankCheckView | { refused: string } | null }> {
    return (await this.http.request<{ id: string; verification?: BankCheckView | { refused: string } | null }>('POST', 'bank-accounts/tokenise', { idempotencyKey, body: input })).data;
  }
  /** PC-56 KYC-1b (E-3) · ask for the ₹1 check on one of MY bank accounts (once per account per day; with the switch OFF the answer is
   *  BANK_NOT_VERIFIED · switched_off and nothing is sent). */
  async check(bankAccountId: string, idempotencyKey: string): Promise<BankCheckView | { refused: string } | null> {
    return (await this.http.request<BankCheckView | { refused: string } | null>('POST', `bank-accounts/${encodeURIComponent(bankAccountId)}/check`, { idempotencyKey })).data;
  }
}

/** The buyer's delivery address book (owner-scoped server-side). Used by checkout. Contact phone/name are PII —
 * stored server-side, shown back to the owner only. */
export class AddressesResource {
  constructor(private readonly http: HttpClient) {}
  async list(signal?: AbortSignal): Promise<Address[]> {
    return (await this.http.request<Address[]>('GET', 'addresses', { signal })).data;
  }
  /** PC-56 STORE-4a · B3: ONE of your live addresses (with `labelCode` and `deliveryNote`) — 404 `ADDRESS_NOT_FOUND` for anybody else's. */
  async get(id: string, signal?: AbortSignal): Promise<Address> {
    return (await this.http.request<Address>('GET', `addresses/${encodeURIComponent(id)}`, { signal })).data;
  }
  /** Add an address. PC-56 HOTFIX-6 · B4/B7: `countryCode` + the one postal rule (AddressCreateInput); an OPTIONAL Idempotency-Key makes a
   *  retry return the first answer (one row). The API answers `{ id }` (the `Address` return type is kept for the existing callers). */
  async create(input: AddressCreateInput, idempotencyKey?: string): Promise<Address> {
    return (await this.http.request<Address>('POST', 'addresses', { body: input, ...(idempotencyKey ? { idempotencyKey } : {}) })).data;
  }
  /** Edit an address. PC-56 HOTFIX-6 · B3: COPY-ON-WRITE — when an order, shipment or booking points at it, the answer's `id` is a NEW
   *  address (`copied: true`, `previousId`) and the old one is retired with its values; `countryCode` is editable. Optional key as create. */
  async update(id: string, patch: AddressUpdateInput, idempotencyKey?: string): Promise<Address & AddressWriteResult> {
    return (await this.http.request<Address & AddressWriteResult>('PATCH', `addresses/${encodeURIComponent(id)}`, { body: patch, ...(idempotencyKey ? { idempotencyKey } : {}) })).data;
  }
  /** Remove your own address (404 for one that is not yours). Removing the default makes the NEWEST remaining one the default (`defaultId`). */
  async remove(id: string): Promise<AddressRemoveResult> {
    return (await this.http.request<AddressRemoveResult>('DELETE', `addresses/${encodeURIComponent(id)}`)).data;
  }
}

// --- PC-56 FOLLOW-1e (F-13) · THE BANK-CHECK DESK (`client.kycDesk.bankChecks`) — the API's `kyc/desk/bank-checks` (KYC-1b E-3).
// Behind the `kyc` flag and `kyc.review`. A SECOND person decides: never the account's owner, never whoever asked for the check (the
// service refuses OWN_ACCOUNT / MAKER_IS_CHECKER by name, and 0255's trigger again underneath). The reveal's reason and a decision's note
// are at least 20 characters (the API's DTO; refused at the door otherwise). Approve and reject need an Idempotency-Key (Law 3).
export class BankChecksDeskResource {
  constructor(private readonly http: HttpClient) {}
  /** The queue: name mismatches waiting for a second person. No registered name and no account number in it. */
  async list(signal?: AbortSignal): Promise<BankCheckDeskRow[]> {
    return (await this.http.request<BankCheckDeskRow[]>('GET', 'kyc/desk/bank-checks', { signal })).data;
  }
  /** Look at the bank's registered name once — fetched live, audited with `reason` (≥ 20 characters), returned once, stored nowhere. */
  async reveal(validationId: string, input: { reason: string }): Promise<BankCheckReveal> {
    return (await this.http.request<BankCheckReveal>('POST', `kyc/desk/bank-checks/${encodeURIComponent(validationId)}/reveal`, { body: { reason: input.reason } })).data;
  }
  /** Accept the account despite the name mismatch (a note ≥ 20 characters). Keyed. Answers the account's gate as it now stands. */
  async approve(validationId: string, input: { note: string }, idempotencyKey: string): Promise<BankCheckView> {
    return (await this.http.request<BankCheckView>('POST', `kyc/desk/bank-checks/${encodeURIComponent(validationId)}/approve`, { idempotencyKey, body: { note: input.note } })).data;
  }
  /** Refuse the account (a note ≥ 20 characters). Keyed. */
  async reject(validationId: string, input: { note: string }, idempotencyKey: string): Promise<BankCheckView> {
    return (await this.http.request<BankCheckView>('POST', `kyc/desk/bank-checks/${encodeURIComponent(validationId)}/reject`, { idempotencyKey, body: { note: input.note } })).data;
  }
}

/** PC-56 FOLLOW-1e · the KYC desks a reviewer works (today: the bank-check desk). */
export class KycDeskResource {
  readonly bankChecks: BankChecksDeskResource;
  constructor(http: HttpClient) { this.bankChecks = new BankChecksDeskResource(http); }
}
