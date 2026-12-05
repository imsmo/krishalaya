# communication (PRD M13) — the notification spine

Krishalaya owns the **policy + content** of notifications; the actual **send** is delegated to an external
notification product (push / in-app / email / sms / whatsapp / ivr) across a resilience-wrapped gateway port.
Gated by the `communication` feature flag (default **OFF**).

## What it owns

- **Event catalog** (`notification_events`, GLOBAL, read-only here) — the trigger vocabulary with each event's
  `priority`, `default_channels`, `user_can_opt_out`, `batchable`.
- **Templates** (`notification_templates`) — per `event × channel × language`, with **tenant overrides** layered
  over platform defaults. `{{variable}}` rendering lives only in the template entity (ReDoS-safe token, missing
  keys render blank — a token never leaks to a user).
  **[PC-56 TENANT-8a] A tenant override is a VERSION, and it serves only after a second person approves it.** The
  words `resolve()` sends come from the row's `serving_version_id` (0122); a tenant writes a DRAFT version
  (`authored_by_user_id`), submits it, and a colleague with `notification.templates.approve` — never the author (the
  verdict in `domain/template-override.ts` AND 0175's `trg_ntv_tenant_decision`, 23514) — approves it, which moves the
  pointer. On SMS / WhatsApp the approval goes to `submitted_to_provider` and never serves (ADMIN-11b-Q1 owns the
  provider). The channel must be in the event's `default_channels` (F-11, review + trigger). The platform row and the
  catalogue (`notification_events`, `notification_event_variables`, `messaging_sender_ids`) are read-only to `kv_app`
  (0175). Reviewer: `domain/template-override-review.ts`; SMS segments: `domain/sms-segments.ts` (the tenant realm's
  port of ADMIN-11b's).
- **Preferences + quiet hours** (`notification_preferences`, `user_quiet_hours`, user-scoped) — per-channel
  opt-in/out and a DST-correct quiet window (resolved via `Intl`, no library).
- **Delivery log** (`notifications`, PARTITIONED by `created_at`) — one row per recipient×channel, with
  `cost_minor` for the SMS cost-bomb monitor and a `notif_status` state machine.

- **Broadcasts** (`tenant_broadcasts`, `tenant_broadcast_recipients`) — **[PC-56 TENANT-8e] an IN-APP ANNOUNCEMENT, not
  WhatsApp.** No WhatsApp provider exists (`whatsapp_provider_connected()` = false; `apps/whatsapp-bot` exits 1), so
  `channel` is `inapp` and 0179's CHECK admits `whatsapp` only while a provider row exists. Born a DRAFT (the form chain,
  `domain/broadcast-review.ts`), sent or cancelled by the mutate chain (`domain/broadcast-acts.ts`) on
  `notification.broadcast.send` (tenant_admin only), keyed by the form; the state machine is `domain/broadcast.state.ts`
  and 0179's guard. `scheduled_at` is honoured by `jobs/broadcast-schedule.cadence-job.ts` (registered, on the kv_relay
  runner; FOLLOW-8: it writes only 0179's kv_relay columns, and a broadcast it first meets more than 1 hour past its time
  is failed `missed_schedule` instead of sent late — `BROADCAST_MISSED_AFTER_MS` in the state file). The fan-out
  writes one recipients row per member with its delivery-instance key and never takes the routine rule's SMS fallback;
  every count on a receipt is the delivery log's (`domain/broadcast-counts.ts`) — nothing writes a sent count. The
  review prints the audience, the frame's templates (en · hi · gu) and the quiet-hours estimate (`domain/broadcast-audience.ts`).
  Export dataset `communication.broadcasts` (`exports/broadcasts.dataset.ts`); WhatsApp's honest surfaces and the
  opt-in policy record (`whatsapp_optin_policies`, `not_collected`) are `services/whatsapp.service.ts`.

## The fanout (how every module's events become notifications)

Each module emits domain events through the transactional outbox. `notification-event-map.ts` maps a real
outbox `event_type` → a catalog `event_code` + which payload keys hold the recipient(s). At init the module
registers one `DomainEventFanoutHandler` per mapped type into the shared `OUTBOX_HANDLER_REGISTRY`. Inside the
relay's per-event transaction the handler:

1. resolves the catalog event → channel set via `resolveChannels` (default channels ∩ the user's preferences;
   **mandatory events ignore opt-out**, and **`critical` events bypass quiet hours** while intrusive channels —
   push/sms/whatsapp/ivr — are suppressed in quiet hours for non-critical; email/in-app are never suppressed);
2. resolves the effective template (tenant override → platform default; the reader's language → the emitter's →
   THIS tenant's `tenant_languages` in its order → `en` — `domain/fallback-languages.ts`, TENANT-8a / F-22; it was a
   hardcoded `en`/`hi` for every tenant) and renders it;
3. dispatches each non-`inapp` channel via the gateway (resilience-wrapped, **degrades to a `failed` row** if
   the notifier is down — never throws into the relay); `inapp` needs no send (the row IS the inbox item);
4. records ONE delivery row per channel in its final state and writes its own outbox events.

The notification id is **derived deterministically** from `(outbox event id, recipient, channel)`, so a relay
re-delivery never double-records, and the gateway (which dedups on that id) never double-sends.

## Surface (v1, all under the `communication` flag)

- `GET /v1/notifications` — the caller's own inbox (keyset; `status`, `unreadOnly`). `POST /v1/notifications/:id/read`.
- `GET/PUT /v1/notifications/preferences`, `GET/PUT /v1/notifications/quiet-hours` — the caller's own settings.
- [TENANT-8b · THE INBOX, migration 0176] The inbox is the **in-app row only** (F-9), each item naming its other channels
  (`fanout_key`, one per event × recipient); `GET …/notifications/bell` (unread capped at 100, latest 8, what is held),
  `GET …/filters`, `GET …/:id/ladder?at=` (W434 — every channel of one delivery instance as a ladder from its own
  columns), `GET/POST …/read-all` (keyed, one audit row with the count), `GET …/delivery-health` (24 h, `notification.manage`),
  `GET …/matrix` (W433 — the member's OWN catalogue read, F-13), `POST …/quiet-hours/preview` · `…/preferences/preview` ·
  `…/language/preview` (the form chain's reviews). Every channel NOT sent is now a row (`suppressed` +
  `suppressed_reason`); a quiet-hours suppression is a HOLD (`held_until`) that `HeldReleaseCadenceJob` sends when the
  window ends (kill-switch `notification.held_release_kill_switch`); a member with no window gets the cooperative's
  `notification.quiet_hours_default` (21:00–06:00) in `countries.timezone` (F-5); a zone the process cannot use is sanitised,
  never thrown (F-6) and refused at write (`pg_timezone_names`); the webhook's `failed` is applied with a vocabulary reason
  (F-10). Point lookups on `created_at` are a one-millisecond range (`AT()` — JS Dates lose the column's microseconds).
- `GET /v1/notifications/events` — catalog browse (`notification.manage`).
- [TENANT-8a] `GET /v1/notifications/templates` (W180, keyset on the slot + live summary), `GET …/templates/catalogue`,
  `GET …/templates/languages`, `POST …/templates/preview` (the form's review), `POST …/templates` (a DRAFT version,
  Idempotency-Key), `GET …/templates/:id` (W181), `GET …/templates/:id/acts`, `POST …/templates/:id/acts/:act`
  (submit · approve · reject · withdraw · retire, reason + key, audited `communication.template.<act>`). Authoring is
  `notification.templates.manage`; the checker is `notification.templates.approve`.
- `POST /v1/notifications/delivery-callback` — the external notifier's delivery-status webhook (PUBLIC, trust
  via HMAC-SHA256 over the raw body against `NOTIFY_WEBHOOK_SECRET`; fail-closed if unconfigured).
- [PC-56 NOTIFY-1b] `POST /v1/notifications/receipts/msg91` — MSG91's delivery report (PUBLIC; the shared secret in
  `x-msg91-dlr-secret`, constant-time against `MSG91_DLR_WEBHOOK_SECRET`). `POST /v1/notifications/receipts/ses` — SES events via
  SNS (PUBLIC; the SNS SIGNATURE is verified — certificate only from `sns.<region>.amazonaws.com`, the configured topic only). A
  permanent bounce / complaint puts the address's HMAC on `email_suppressions`. Receipts are applied under their row's own tenant
  (`notification_tenant_for_provider_ref`, 0252) and recorded redacted (no number, no address).

## The real senders (PC-56 NOTIFY-1b)

One sender per channel (`gateway/channel-router.ts`): SMS → MSG91's transactional (flow) API on the template version's DLT id with
the variables by name (never the body; a NULL id is `failed · no_template`); email → Amazon SES v2 from "<Tenant> via Krishalaya"
through the configuration set, to a VERIFIED address only (`failed · unverified_address`), never to a suppressed one
(`suppressed · address_suppressed`). The fan-out (inside the relay transaction) only QUEUES those rows (`next_attempt_at`);
`NotificationDispatchCadenceJob` sends them on its own short kv_relay transactions — claim (SKIP LOCKED) · lease · send outside
any transaction · settle — and owns the retry ladder (founder D-9): critical / important only, transient failures only,
1 m · 5 m · 30 m · 2 h · 12 h, then `failed` final + one `notification_failed_final` ops notice. A routine primary is never retried; a
final failure (or a FAILED receipt) takes Q24's ONE SMS fallback instead. The daily SMS budget (`core/notify/sms-budget.ts`, D-7/D-8):
100,000 paise per IST day, 80 % and 100 % ops notices once each, codes and security notices exempt at the cap, everything else
`suppressed · budget`; with no price set every notice is `suppressed · price_unset`. WhatsApp / IVR, and any channel with no
sender in production, are `failed · channel_unavailable`. Dev and test keep the legacy inline gateway when no real sender is set.

## Threats considered (§4)

- **Tenant isolation / RLS** — `notifications` + `notification_templates` are RLS-protected; `tenant_id` binds
  every tenant query. The catalog is global (no tenant data). Preferences/quiet-hours are user-scoped, always
  filtered by `user_id`.
- **No IDOR** — the inbox + mark-read act only on `ctx.userId`; a non-owner read returns **404**. Template
  authoring writes only the caller's own `tenant_id` (platform defaults aren't editable here, Law 11).
- **Opt-out abuse** — disabling a mandatory event (OTP/dispute/payment) **throws** `CannotOptOutError`; an
  unknown event code is rejected. The fanout is **fail-closed**: an uncatalogued event sends nothing.
- **Webhook spoofing** — constant-time HMAC over the raw body; missing secret ⇒ refuse (fail-closed).
- **Cost / DoS** — bounded preference batch (≤200) and list `LIMIT`; one delivery row per channel (no write
  amplification); SMS `cost_minor` recorded for the cost-bomb monitor; gateway timeout + breaker + bulkhead.
- **No PII/secrets in logs** — the gateway adapters log channel + event only, never body/contact/OTP.

## Config

`NOTIFY_GATEWAY_URL` (absent ⇒ the noop gateway: dev accepts, prod warns + drops), `NOTIFY_GATEWAY_API_KEY`,
`NOTIFY_WEBHOOK_SECRET`. Pointing at the external product is config, not code (`gateway.provider.ts`).

## Messaging (chat + masked calls)

The second half of M13. **Conversations** (`order`/`requirement`/`dispute`/`booking`/`direct`/`support_ticket`)
hold participants; **messages** are append-only (partitioned), carrying body / voice / attachment with an
AI-transparency badge and an abuse `is_flagged` flag. Access is gated by **participant membership** resolved
server-side — a non-participant read returns **404** (no IDOR); `conversation_participants` has no `tenant_id`
and is always joined to `conversations` so membership can't leak across tenants. A locked thread refuses new
messages. Posting a message emits `comm.message_posted` carrying the *other* participants as `recipientUserIds`
— the same notification fanout turns that into a `chat.message_posted` push/in-app alert.

**Masked calls** (PRD §9.13) bridge two users through an external number-masking telephony provider
(`MASKING_PROVIDER` port, resilience-wrapped, degrade-not-die) so neither sees the other's number. We persist
**only** user ids + the provider's call ref + duration — **never raw phone numbers** (the provider owns the
directory). Initiation is idempotent; a call-status webhook (HMAC over the raw body against
`MASKING_WEBHOOK_SECRET`, fail-closed) records the duration.

Surface: `POST /v1/conversations` (open, Idempotency-Key), `GET /v1/conversations`, `GET /v1/conversations/:id`,
`POST /v1/conversations/:id/{read,lock}`, `POST /v1/conversations/:id/messages` (Idempotency-Key),
`GET /v1/conversations/:id/messages`, `POST /v1/conversations/messages/:id/flag`; `POST /v1/masked-calls`
(Idempotency-Key), `GET /v1/masked-calls`, `POST /v1/masked-calls/status-callback` (HMAC webhook).
Moderation (`message.moderate`) can lock threads + unflag after review.

## Config (messaging)

`MASKING_PROVIDER_URL` (absent ⇒ noop: dev returns a synthetic ref, prod drops), `MASKING_PROVIDER_API_KEY`,
`MASKING_WEBHOOK_SECRET`.

## Deferred (schema present, not built)

The smart-digest batching engine (`batchable` + `batched_into` — refused by name on W204/W433, TENANT-8b); collapse threads / archive / channel master
switches / a one-night quiet-hours suspension (W431/W433, refused by name);
IVR/voice rendering; call recording retrieval (consent-gated `recording_media_id` is stored but not exposed).

## Tests

`__tests__/communication-domain.spec.ts` (render, state machine, channel resolution, quiet hours),
`notification.service.spec.ts` (fanout, gateway-degrade, fail-closed, deterministic id, mark-read 404),
`tenant-isolation.spec.ts` (CI gate: user/tenant binding, keyset, partition-bound updates, template fallback),
`communication.integration.spec.ts` (real Postgres + seeded catalog: fanout → channel rows → inbox → mark-read
→ opt-out suppression → cross-tenant RLS denial; runs when `DATABASE_URL` is set, else skipped).
