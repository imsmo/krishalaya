# Launch feature flags — the recommended switch list (PC-56 FLAGS-1)

**Status: RECOMMENDATION — the founder approves or edits it; nothing here has been switched.**
Written 2026-11-24 by the lead as product owner, from the flag table built from empty (`krishalaya_qa_pay9`: 120 server
flags, 10 ON) and `apps/mobile/src/core/flags/flags.ts` (39 mobile flags). Every row says what turning it on depends on.
Law 10 stays: every flag below remains a kill-switch after launch.

## The launch, in one sentence

**Stage 1 (launch day):** farmers and organisations list produce; buyers find it on the web storefront and in the app,
order it, and **pay the seller on delivery or directly** (`online_payments` OFF). Sellers deliver themselves. Support
tickets, reviews and the DPDP privacy screens work. **Stage 2 (after the money reviews, target +2–4 weeks):** online
payment through Razorpay, commission and the platform fee, disputes with refunds, wallet withdrawals.

Why two stages: every money flag below depends on the Law 9 reviews still owed (migrations 0174 and 0180–0240), the
open checkout questions, and Razorpay live activation. Shipping the marketplace first gets real users and real listings
without putting money on a path nobody has signed off.

## Server flags (`feature_flags`, seed `db/seeds/core/0009_feature_flags.sql`)

### Already ON (keep)
`group_lots` · `kyc` · `listing_boost` · `notification_routine_single_channel` · `org_self_signup` · `product_batches` ·
`selfserve_onboarding` · `storefront_browse` · `storefront_cart` · `storefront_pwa`

**PC-56 KYC-1a:** the provider eKYC path needs `kyc` AND its own switch `kyc_ekyc` (Stage 2, below), so the desk can stay ON while the paid checks stay OFF.

**Check before launch:** `listing_boost` is a PAID feature (wallet-funded). With `online_payments` OFF nobody can fund a
wallet, so it is harmless but useless; switch it OFF for Stage 1 so no screen offers a paid boost that cannot be paid.

### Stage 1 — turn ON (no money moves; nothing pending)
| Flag | Why at launch | Depends on |
|---|---|---|
| `support` | Grievances must have a working door (IT Rules / DPDP); tickets + SLA + escalation (the worker's escalation job already runs) | a support helpline number in platform facts |
| `reviews` | Trust on a new marketplace; verified-purchase only | — |
| `communication` | Chat, calls, broadcasts and push registration (the interactive features) | **Correction (PC-56 NOTIFY-1a):** this flag is NOT the delivery switch. Notices are written (in-app inbox) whatever it says; SMS and email DELIVERY are `notify_sms` / `notify_email` below. Turn ON per the chat/broadcast decision |
| `cms` | Organisations publish their own refund/shipping policies (the LEGAL-1 pages read the tenant's own version first) | LEGAL-1 shipped |
| `logistics` | The order page's delivery section and OTP proof of delivery | **ON at Stage 1 (founder D-6).** PC-56 NOTIFY-1a is a **launch blocker** for it: before 1a the buyer never received the delivery code (it sat in the outbox payload, sent to no one). Since 1a the buyer reads it on their order page (always) and by SMS when `notify_sms` is ON |
| `traceability` + `certificates_public` | Farm-to-fork QR is a differentiator and moves no money | per organisation (tenant allow-list), not global |
| `notify_sms` | SMS DELIVERY kill-switch (0251, OFF). OFF ⇒ every SMS notice is written `suppressed · channel_off` and nothing is sent; the delivery-code SMS is recorded suppressed (the buyer still reads the code on the order page). Sign-in OTPs are NOT behind it | MSG91 live + a DLT-registered template per purpose: **`MSG91_TEMPLATE_ID_PARCEL_DELIVERY` is required at boot** with `SMS_PROVIDER=msg91`; slot-proposal / handover / collect / pickup refuse to send in production until their own id is set. Turn ON per tenant (allow-list) first |
| `notify_email` | EMAIL DELIVERY kill-switch (0251, OFF). OFF ⇒ every email notice is written `suppressed · channel_off` | the email provider (Amazon SES ap-south-1, founder D-1) arrives in NOTIFY-1b — keep OFF until then |

### Stage 2 — turn ON only after the named review (MONEY)
| Flag | What it does | Blocked by |
|---|---|---|
| `online_payments` | The Pay step at checkout (Razorpay) | Law 9 reviews 0180–0240 · checkout questions (payment-attempt lifetime, duplicate-capture refunds, wallet pay per order or per checkout) · Razorpay live KYC · legal pages live (LEGAL-1) |
| `commission_split` | Escrow splits into seller-net + commission + GST/TDS. **OFF = the platform earns nothing on an order** | the same review + a CA's sign-off on GST/TDS lines |
| `buyer_charges` | Delivery slab + platform fee at checkout | pricing decision |
| `disputes` + `dispute_refunds` | Disputes with an escrow → buyer refund | dispute moderators staffed · refund path review |
| `document_pdfs` | Invoice / statement PDFs to S3 | GST invoice format reviewed by a CA |
| `promotions` | Coupons | a promotion budget decision |
| `kyc_ekyc` | PC-56 KYC-1a (0254, OFF): the provider eKYC path (`/v1/kyc/ekyc/*`) and the app's Aadhaar screen — separate from `kyc` (the desk + self-submission). OFF ⇒ every eKYC route refuses `EKYC_NOT_OFFERED` and the app says verification is not available yet. A PAID check per start. KYC-1b: DigiLocker-shaped (no Aadhaar number or OTP through the app; the OTP route answers 410 `EKYC_FLOW_RETIRED`) | the vendor's adapter, written from the founder's contract documents and passing the conformance kit (karza / digio bind `awaiting_contract` until then; production boots only with `none`, `karza`, `digio`) · the app's DigiLocker hand-off (K1-B21) · the lawyer's KYC consent wording published · `kyc.daily_cap_paise` + `kyc.price_paise.*` set from the vendor contract (while NULL a paid check is refused `KYC_PRICE_UNSET`). Turn ON per tenant first |
| `kyc_bank_validation` | PC-56 KYC-1a (0254, OFF) → built in KYC-1b (0255): the ₹1 bank-account check (RazorpayX Fund Account Validation) + OUR name rule; a mismatch goes to a second person (`/v1/kyc/desk/bank-checks`). OFF ⇒ no RazorpayX call, every account reads `BANK_NOT_VERIFIED · switched_off`, so **no batch payout can pass approval** | RazorpayX FAV enabled on the LIVE account (not available in test mode) · `RAZORPAYX_ACCOUNT_NUMBER` + the `fund_account.validation.*` webhook events · `kyc.price_paise.bank_validation` + `kyc.daily_cap_paise` set (NULL ⇒ `KYC_PRICE_UNSET`) · turn ON per tenant first (apps/api/PAYMENTS-GO-LIVE.md §6b) |
| `media_storage_purge` | PC-56 KYC-1c (0256, OFF, **platform-wide** — ON only at 100 % with no targeting rules): the worker job `media-storage-purge` DELETES erased files from storage (every version + thumbnail) with evidence per object (`media_storage_purge_evidence`). OFF ⇒ nothing deleted, said by name every tick; **while OFF an erasure is INCOMPLETE for files** (soft-deleted, never presigned, still stored) | the worker env has `S3_MEDIA_BUCKET` (no static keys, no endpoint — boot refuses them in production) · the worker IRSA role carries the `media_purge` policy (infra/terraform/modules/irsa: `s3:ListBucketVersions` + `s3:DeleteObjectVersion`) and the media KMS key · `PrivacyAlerts` rules loaded (ops/alerts/privacy-alerts.yml) · the privacy notice's deletion wording matches (lawyer) |

### Built DARK — idle jobs behind their own switch (PC-56 FOLLOW-10b, migration 0267; all three seeded OFF)
Each job reads its flag FIRST and, while it is OFF, runs no other statement (no row is read or written; nothing a user sees changes).
Each is **platform-wide**: ON only at 100 % with no targeting rules. The founder switches each one; nobody else does.

| Flag | Owner | What turns on | Pre-checks before ON |
|---|---|---|---|
| `plan_downgrade_apply` | **Founder** — MONEY-ADJACENT (Law 9: 0267 is on the review list) | The worker job `pending-plan-change` (hourly) APPLIES each scheduled plan downgrade whose date has come: the plan and price move, the plan-change row is stamped applied, one audit row, one `tenancy.plan_change_applied` notice — since FOLLOW-14 (0271) it reaches the tenant's owners (active, unsuspended `tenant_admin` holders) in en/hi/gu, naming the old plan, the new plan and the date, never a price. Until 0267 it was refused every hour (FOLLOW-6 M-1), so **no downgrade has ever applied**. The first tick after ON applies the WHOLE backlog at once, with today's audit row and notice | **Run the report and review it before switching `plan_downgrade_apply` ON:** `node db/scripts/report-pending-plan-changes.js` (read-only: `BEGIN READ ONLY … ROLLBACK`) lists every overdue downgrade per tenant — tenant id, from-plan, to-plan, scheduled date, days overdue, both prices. **Credits for past over-charges are a separate founder decision**: this flag issues no credit and changes no past invoice. Law 9 review of 0267 |
| `batch_expiry_alerts` | Founder (product); not money | The clock `batch-expiry-alerts` (apps/api, every 6 h) writes `catalogue.batch_expiring` reminders through the outbox. **FOLLOW-14: milestones, not a daily drip** — at most ONE reminder per batch per milestone: 7 days before its expiry date, 1 day before, and on the day (India calendar days; named constants, a tenant setting is a TODO). Deduped durably on (batch, milestone) in `batch_expiry_reminders` (0271), so a repeat tick is a no-op. An already-expired batch is no longer reminded | `product_batches` ON for the stores concerned · the words exist since FOLLOW-13 (0270 + seed core/0007: push + in-app × en/hi/gu, mapped to the batch's store owner `product_batches.seller_user_id`; a batch with no store owner recorded notifies nobody) · a batch first stocked inside its last 7 days gets only the milestones still ahead of it |
| `equipment_booking_timeout` | Founder (product); not money | The 15-minute clock `equipment-booking-confirm-timeout` (apps/api) cancels a machine hire still `requested` / `quoted` past its scheduled time (`confirm_timeout`), with its `equipment.booking_cancelled` event. No escrow is held before confirmation, so no money moves | `equipment` ON (the module itself; it is OFF at launch) · the renter and the machine's owner are told (FOLLOW-13: 0270 + seed core/0007, push + in-app × en/hi/gu) · FOLLOW-14: a person is never told of their own cancel — the renter's cancel reaches the owner only, the owner's the renter only; the timeout (and an administrator who is neither party) reaches both |

### Built DARK — the rules the founder handed over (PC-56 FOLLOW-11, migration 0269; all three OFF)
The lead decided each rule as product owner under the founder's mandate; each is the founder's to confirm or reopen before ON.

| Flag | Owner | What turns on | Pre-checks before ON |
|---|---|---|---|
| `membership_auto_lapse` | Founder (product); moves no money | **Platform-wide** (ON only at 100 % with no rules). The hourly clock `membership-lapse` (apps/api, kv_relay claim on five columns, kv_app transitions): a membership whose `current_period_end` has passed moves `active → past_due` the day after (UTC date) with one `membership.past_due` notice; `past_due → expired` after the 7-day grace (`MEMBERSHIP_GRACE_DAYS`, day 8) with one `membership.lapsed` notice; a renewal during grace returns it to active. Until 0269 nothing ran this clock, so **no membership has ever lapsed**: the first tick moves the whole backlog (a row already past its grace goes straight to expired, one notice). No auto-charge | `memberships` ON where memberships are sold · count the backlog first (`SELECT status, count(*) FROM user_memberships WHERE deleted_at IS NULL AND current_period_end < current_date AND status IN ('active','past_due') GROUP BY 1`) · confirm 7 days (TODO `memberships.grace_days`) |
| `notification_retention` | Founder (data retention, DPDP) | **Platform-wide.** The owner-run `node db/scripts/archive-partitions.js --retain-months 6 [--apply]` drops WHOLE monthly partitions of `notifications` older than six months — never a row DELETE, never the current or previous month (guarded twice). OFF lists and drops nothing. The worker's retention-enforcer no longer touches `notifications` (its refused row DELETE is gone; kv_relay gains no DELETE) | Run the script WITHOUT `--apply` first and read its `notificationRetention.candidates` · confirm six months against the privacy notice |
| `settlement_cycles` | **Founder** — MONEY-ADJACENT (Law 9: statements are documents; no ledger, wallet or payout) | **Per tenant** (`rules.tenant_ids`, rollout 0). ON for a tenant: the W147 cycle close (request → a different person approves → generate, resumable → closed) issues that tenant's settlement statements, and the nightly `settlement-statements` job SKIPS the tenant — one owner per line. A failed pass leaves the cycle `closing` with `last_generation_error` and a time; `POST /v1/settlements/:id/return-to-approval` (settlement.close, a reason ≥ 20 chars, audited) sends it back for a second person to re-approve. OFF: the console's close / generate actions answer `SETTLEMENT_CYCLES_OFF` | Switch one tenant at a time, at a period boundary (lines the nightly job already statemented stay with it) · **The OFF path is now its own flag:** with `settlement_cycles` OFF a tenant is statemented by the nightly job ONLY while `settlement_statements_nightly` is ON (FOLLOW-13; the nightly job never issued a statement before its actor fix) |

### Built DARK — loose ends tied (PC-56 FOLLOW-13, migration 0270; seeded OFF)
| Flag | Owner | What turns on | Pre-checks before ON |
|---|---|---|---|
| `settlement_statements_nightly` | **Founder** — MONEY-ADJACENT (Law 9: statements are documents; no ledger, wallet or payout) | **Platform-wide** (ON only at 100 % with no rules). The nightly clock `settlement-statements` (apps/api, kv_relay claim) issues YESTERDAY'S settlement statements — **yesterday's India calendar day** (FOLLOW-14 F13-1: its edges are midnight IST stated in SQL, never the database session's TimeZone; a line at 18:29Z belongs to that IST day, one at 18:30Z to the next; the settlement cycles count their days the same way), one per seller with open lines, each audited with actor NULL / role `system`. Until FOLLOW-13 it passed actor `'system-scheduled-job'`, every audit INSERT failed and every statement rolled back: **it has never issued one**. OFF: the clock reads the flag first and runs no query. **`settlement_statements_nightly` and `settlement_cycles` are ALTERNATIVES PER TENANT:** a tenant whose `settlement_cycles` is ON is skipped even with this flag ON (one owner per line, FOLLOW-11); every other tenant is statemented nightly. With both OFF for a tenant, nobody statements its lines | Run the dry run first: `node db/scripts/report-settlement-statements-nightly.js --as-of <the first night, YYYY-MM-DD>` (read-only; as the owner — it says whether it can see every tenant). It lists each (tenant, seller, period) the first night would statement, which tenants it would skip as cycle-owned, and **the older open lines the nightly job will never read** (it reads yesterday only; its "BACKLOG" section) · **review the dry run's backlog before ON; a one-off backfill is a separate founder decision** (FOLLOW-14 F13-2: switching the flag ON statements none of them, and nothing does so automatically) · **FOLLOW-15 R-3 — the owner-run backfill, AFTER ON:** `node db/scripts/backfill-settlement-statements.js [--until YYYY-MM-DD]` lists the backlog per IST day (a read-only dry run by default); `--apply` is refused while this flag is OFF, then statements the days oldest first through the nightly job's own path (documents only; cycle-owned tenants skipped; a re-run creates nothing; `--until` defaults to the day before yesterday, which the nightly job does not own) · decide per tenant: nightly or cycles, never both · `document_pdfs` decides whether PDFs are rendered too |
| `run_batch_approval` | **Founder** — MONEY-ADJACENT (Law 9, migration 0272: kv_app may write `payout_batches.prepared_by` / `prepared_at`, once, in the submit; the batch trigger admits open → pending_approval ONLY in that shape) | **Per tenant** (`is_enabled` + `rules.tenant_ids`). ON for a tenant: a member holding `payout.prepare` submits one of the tenant's OPEN loan-disbursement or co-op run batches (`POST /v1/payouts/batches/:id/submit`, Idempotency-Key, audited `payout.run_batch_submitted`) and becomes its maker; a DIFFERENT member decides it at `POST /v1/payouts/batches/:id/decision` (the existing checker path; audited `payout.batch_decided`). Maker and checker must both be live members of the tenant — the organisation that owns the money (a lender's person is refused: `RUN_BATCH_MAKER_NOT_MEMBER` / `RUN_BATCH_CHECKER_NOT_MEMBER`, and 0272's trigger refuses the same writes). The platform never signs. OFF: the submit answers `RUN_BATCH_APPROVAL_OFF` (409) and nothing changes | FOLLOW-16 (migration 0273, Law 9: kv_app may also write `cut_off_at` / `execute_at`, once, in the submit): the submit body names `executeAt` and the cut-off comes from the tenant's `payouts.batch_cut_off_minutes` through the same function as a prepared batch, so an approved run batch pays at its `execute_at` and not before, and locks unapproved at its cut-off (the F15-1 "due at once" gap is closed) · one pending/approved batch per (tenant, batch type): a second loan run waits until the first is decided · the platform console (admin-api) sees per-tenant COUNTS only (`platform_payout_batch_summary()`) |

### Built DARK — an undecided payout batch expires (PC-56 FOLLOW-17b, migration 0274; seeded OFF)
| Flag | Owner | What turns on | Pre-checks before ON |
|---|---|---|---|
| `payout_batch_expiry` | **Founder** — MONEY-ADJACENT (Law 9, migration 0274: ONE line of 0268's payouts trigger — a payout may be released `batch_id → NULL`, staying queued, from an **expired** batch as from a rejected one; no grant, no CHECK, no money) | **Platform-wide** (ON only at 100 % with no rules). Every 15 min the clock `payout-batch-expiry` (apps/api; kv_relay finds, kv_app writes) moves each `pending_approval` payout batch whose `cut_off_at` has passed undecided to `expired` (payout-batch.state.ts), releases its payouts back to the queue **unpaid** with the reject path's own SQL (they ride the next prepared batch, which needs two people again), writes one audit row (`payout.batch_expired`, actor system) and tells the maker (`payout.batch_expired`, push + in-app, en/hi/gu). An expired batch frees its (tenant, batch type) for the next prepare / run-batch submit (`uq_payout_batch_pending`). **Approved batches are never touched** (F17-2: an approved batch that cannot close is the executor's question). OFF: the clock reads the flag and runs no query | Count today's backlog first (owner, read-only): `SELECT tenant_id, batch_type, cut_off_at FROM payout_batches WHERE status = 'pending_approval' AND cut_off_at <= now() ORDER BY cut_off_at` — every row listed expires on the first tick and its maker is notified once · a pending batch with NO cut-off (none since 0273) is never expired |

### Built DARK — an approved batch always finishes (PC-56 FOLLOW-18, migration 0275; seeded OFF)
| Flag | Owner | What turns on | Pre-checks before ON |
|---|---|---|---|
| `payout_batch_stall_release` | **Founder** — MONEY TERRITORY (Law 9, migration 0275: two places of the payouts trigger — (1) a payout may be released `batch_id → NULL`, staying queued, from an **approved / executing** batch ONLY if it was **never sent** (no counted attempt, no provider reference, no failure, no backoff) and the batch is **more than 72 h past its execute_at**; (2) `PAYOUT_ATTEMPTS_KEPT`: `auto_attempts` never goes down and `failed → queued` must raise it, which is what makes "never sent" provable; no grant, no CHECK, no money) | **Platform-wide** (ON only at 100 % with no rules). Every hour the clock `payout-batch-stall-release` (apps/api; kv_relay finds, kv_app writes) takes each never-sent queued payout out of a signed batch past the 72 h grace: it stays **queued and unpaid**, waits for the next prepared batch (two people again), one audit row per payout (`payout.batch_item_released`, actor system), and the maker is told (`payout.batch_items_released`, push + in-app, en/hi/gu, a count and no amount). The existing close then finishes the batch with what actually settled, freeing its type (`uq_payout_batch_pending`). A payout that was **ever** out of the queue (processing, or retried) is never released — the trigger refuses it for every role. OFF: the clock reads the flag and runs no query | Count the backlog first (owner, read-only): `SELECT b.tenant_id, b.batch_type, b.execute_at, count(*) FROM payout_batches b JOIN payouts p ON p.batch_id = b.id WHERE b.status IN ('approved','executing') AND now() > b.execute_at + interval '72 hours' AND p.status = 'queued' AND p.auto_attempts = 0 AND p.gateway_payout_id IS NULL AND p.failure_code IS NULL AND p.failure_reason IS NULL AND p.next_retry_at IS NULL GROUP BY 1,2,3 ORDER BY 3` — every payout counted leaves its batch on the first tick, and each maker is notified once · a batch still holding a `processing` payout (provider outcome unknown) does NOT close: reconcile it by hand first · the payout-execution job must be running for the close to run (it closes after each tick) |

### Stays OFF at launch (Phase 2+ or not built for launch)
`auctions` · `offers` · `requirements` · `fintech` · `insurance` · `pmfby_sync` · `surveyor_dispatch` ·
`vet_cert_verification` · `dairy` · `livestock` · `equipment` · `warehousing` · `contract_farming` · `exports` · `labour`
· `mgnrega` · `wage_priority_payout` · `education` · `ambassadors` · `memberships` · `tenancy` (SaaS billing — Stage 3,
when organisations start paying) · `land_soil_weather` (the weather source's free tier is non-commercial) ·
`market_intel` · `schemes` · `services_marketplace` · `ai_assistant` · `ai_governance` · `assisted_doc_prefill` ·
`unified_search` · `search_indexing` · `listing_views` · `realtime_fanout` · `bulk_import` · `digital_twin` ·
`tenant_api` · `tenant_branding` · `tenant_domains` · `tenant_host_routing` (no TLS for custom domains yet) ·
`partner_console` · `gov_console` · `autopay_execution` · `audit_trail` · every TENANT-SW / OPS sub-flag
(`cod_ledger`, `pod_review`, `staff_invites`, `setup_calls`, `agm_packs`, `share_register_import`, `logistics_*`,
`cold_chain_device_ingest`, `insights_*`, `tenant_commission_rules`) · `storefront_offline_reads` ·
`storefront_install_prompt`.

## Mobile flags (`apps/mobile/src/core/flags/flags.ts`)

### Finding 1 — 32 of 39 mobile flags cannot be switched off remotely
The app hydrates its flags from `GET /v1/config/flags`, which returns the server's `feature_flags` rows. Only **7** mobile
keys have a server row of the same name (`listing_boost`, `support`, `auctions`, `kyc`, `fintech`, `dairy`,
`livestock`). The other **32** (`buyer_app`, `buyer_checkout`, `wallet`, `orders_fulfilment`, `notifications`,
`system_screens`, `release_gate`, …) fall back to the value compiled into the build: **a bad screen behind one of them
needs an app-store release to switch off.** That breaks the promise in the file's own header.
**Fix (FLAGS-2, small):** a seed adds one server row per mobile-only key, each set to the launch value below. No new
code — the hydrate path already reads them.

### Finding 2 — five Phase-2 operator apps are ON in the launch build, with their server modules OFF
PC-50 flipped these defaults ON when the apps were built: `mcc_operator`, `vet`, `store_owner`, `delivery_partner`,
`equipment_owner` (and `dairy`, `livestock`, which the server's OFF rows already override). None has a server row, so a
user given one of those roles gets an app whose every call answers "flag off" or 404 from the `dairy` / `livestock` /
`equipment` / `logistics` modules. **Fix (in FLAGS-2):** their server rows are seeded OFF; the build defaults stay.

### Recommended launch values (Stage 1)
| ON | `farmer_app` · `buyer_app` · `buyer_checkout` (checkout without the Pay step while `online_payments` is OFF) · `orders_fulfilment` · `kyc` · `notifications` (push already works) · `farmer_profile` · `system_screens` (the DPDP export/delete screens **both stores require**) · `support` · `release_gate` (the forced-update kill-switch must be live from day one) |
|---|---|
| Stage 2 | `wallet` (withdrawals) · `payments_addmoney` · `offers_chat` |
| OFF | `ota_updates` (expo-updates is not installed — blocker 3) · `voice_listing` · `voice_assistant` · `tips_assistant` · `mandi_weather` · `schemes_govt` · `auctions` · `listing_boost` · `wallet_p2p` · `labour_hire` · `worker_active_job` · `worker_app` · `trader_app` · `ambassador_app` · `ambassador_training` · `tenant_admin_lite` · `fintech` · `dairy` · `livestock` · `mcc_operator` · `vet` · `store_owner` · `vyapari` · `delivery_partner` · `equipment_owner` · `fpo_coordinator` |

## What the founder decides here
1. **Two stages (recommended), or online payment on launch day?** Online payment on day one needs every Stage 2 money
   review done before launch.
2. `logistics` ON at launch (recommended) or seller-confirmed delivery only.
3. Approve FLAGS-2 (seed server rows for the 32 mobile-only keys at the values above).
