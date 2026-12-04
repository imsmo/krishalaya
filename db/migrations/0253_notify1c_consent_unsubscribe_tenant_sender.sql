-- ==================================================================================================================
-- MIGRATION 0253 — PC-56 NOTIFY-1c · CONSENT, UNSUBSCRIBE, THE TENANT'S OWN SENDER, THE APP INBOX (launch blocker 6, part 3).
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0252 are applied; nothing here edits them.)
-- Touches NO wallet / ledger table (not a CODEOWNERS money migration). Listed for the founder's review: 253.1 changes which notices a
-- member may switch off (D-10), 253.2 widens the DPDP consent channel vocabulary, 253.3 is a new tenant table read by the dispatch job.
-- ==================================================================================================================
--
-- FOUNDER DECISIONS (2026-12-05): D-10 locked notices · D-11 one-click unsubscribe on PROMOTIONAL email only · D-12 the tenant's own
-- sender, built now behind a flag that ships OFF · D-13 the app inbox for every role group, behind a mobile kill-switch that ships OFF.
--
-- WHAT IS TRUE AFTER THIS FILE:
--   253.1  D-10 · A MEMBER CANNOT SWITCH OFF a notice about their own MONEY, their account's SECURITY or their own ORDER. The data is
--          `notification_events.user_can_opt_out = false` (the preferences API refuses an opt-out of these by name —
--          NOTIFICATION_CANNOT_OPT_OUT — and `resolveChannels` already ignores an opt-out row of a locked event at send time). The new
--          column `opt_out_lock_class` says WHY (money · security · own_order) so a preference screen can say "always on — about your own
--          money / orders / account" instead of a bare lock. The codes are the CATALOGUE's own (none invented); the D-10 words with no
--          catalogued code are listed below and in the build notes.
--            money     : payment.success · order.payment_failed · billing.autopay_failed · billing.payment_received · saas.invoice_paid ·
--                        dispute.refunded · dispute.resolved · payout.credited · payout.completed · wage.paid
--            security  : auth.otp · api_key.revoked · impersonation.session_started · impersonation.session_ended
--            own_order : order.created · order.confirmed · order.delivered · shipment.delivered
--          NEWLY LOCKED by this file (they were switchable): billing.payment_received · saas.invoice_paid · payout.credited ·
--          payout.completed · wage.paid · order.created · order.confirmed · order.delivered · shipment.delivered.
--          ALREADY LOCKED (class recorded only): payment.success · order.payment_failed · billing.autopay_failed · dispute.refunded ·
--          dispute.resolved · auth.otp · api_key.revoked · impersonation.session_started · impersonation.session_ended.
--          NOT IN THE CATALOGUE (D-10 names them; nothing is invented here): a "new device" notice, a "phone changed" notice, a separate
--          "order placed" code (order.created is the placement notice), a separate "refund" code (dispute.refunded is the refund notice).
--          Locked events outside D-10 (dairy consent/bill codes, saas grace/trial, dispute.opened, …) were locked by earlier decisions and
--          are NOT unlocked here: their class stays NULL ("always on" with no D-10 reason).
--          Existing `notification_preferences` rows that switched a now-locked code OFF are KEPT (consent and preference history is never
--          deleted) and IGNORED at send time; their count is RAISEd as a NOTICE below and reported.
--          Template authoring (ADMIN-11b "security copy is platform-controlled") keeps its meaning: an own_order lock is about who may
--          SWITCH IT OFF, not who may WORD IT — a cooperative may still override its own order notices (the services read the class).
--   253.2  D-11 · `consents.channel` may be `email_link` — a consent withdrawn (or restored) through the signed one-click link in a
--          promotional email, recorded through identity's append-only path. NOT VALID as 0108's constraint was (existing rows untouched).
--   253.3  D-12 · `tenant_messaging_senders` — a tenant's own email domain (verified by Amazon SES DKIM) or SMS header (verified by a
--          platform operator after the tenant's own DLT paperwork; maker ≠ checker by CHECK). RLS forced; kv_app reads/registers its own
--          tenant's rows and may update only the provider facts; kv_relay may only READ (the dispatch job's choice of sender); the admin
--          realm decides (approve an SMS header · disable = the kill-switch).
--   253.4  Flags, OFF (Law 10): `tenant_own_sender` (the dispatch job uses a VERIFIED tenant sender only for a tenant this flag is on for)
--          and `mobile_inbox` (the app inbox for every role group; mobile-only key, the FLAGS-2 pattern — seed core/0009 carries it too).
--   253.5  The email footers in en/hi/gu (`ui_messages`): the unsubscribe line on promotional email, the manage-notifications line on
--          every other email.
--   253.6  `unsubscribe` is a reserved storefront slug: the one-click landing page is the platform route `/unsubscribe` (Next's static
--          segment wins over `/[tenantSlug]`, so an organisation slugged `unsubscribe` would be unreachable — the STORE-1b rule).
--   253.7  0122's `assert_security_copy_platform_only` no longer counts an `own_order` lock as security copy (a cooperative may still word
--          its own order notices; money / security locks, critical events and unknown codes are refused as before).
--
-- REVERSAL (hand-run, in this order):
--   re-run 0122 section 122.5's CREATE OR REPLACE FUNCTION assert_security_copy_platform_only() (before dropping the column below);
--   DELETE FROM reserved_tenant_slugs WHERE slug = 'unsubscribe';
--   DELETE FROM ui_messages WHERE key IN ('notify.email.footer.unsubscribe', 'notify.email.footer.manage');
--   DELETE FROM feature_flags WHERE key IN ('tenant_own_sender', 'mobile_inbox');
--   DROP TABLE tenant_messaging_senders; DROP FUNCTION trg_tms_guard();
--   ALTER TABLE consents DROP CONSTRAINT ck_consents_channel;
--   ALTER TABLE consents ADD CONSTRAINT ck_consents_channel CHECK (channel IN ('app','web','ambassador_assisted','ivr')) NOT VALID;
--   UPDATE notification_events SET user_can_opt_out = true WHERE code IN ('billing.payment_received','saas.invoice_paid','payout.credited',
--     'payout.completed','wage.paid','order.created','order.confirmed','order.delivered','shipment.delivered');
--   ALTER TABLE notification_events DROP CONSTRAINT ck_notification_events_lock_class_locked, DROP COLUMN opt_out_lock_class;
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 253.1  D-10 · THE LOCKED NOTICES
-- ------------------------------------------------------------------------------------------------------------------
ALTER TABLE notification_events ADD COLUMN IF NOT EXISTS opt_out_lock_class varchar(12);
ALTER TABLE notification_events DROP CONSTRAINT IF EXISTS ck_notification_events_lock_class;
ALTER TABLE notification_events ADD CONSTRAINT ck_notification_events_lock_class
  CHECK (opt_out_lock_class IS NULL OR opt_out_lock_class IN ('money', 'security', 'own_order'));
-- a class is a REASON for a lock, so it can only sit on a locked event
ALTER TABLE notification_events DROP CONSTRAINT IF EXISTS ck_notification_events_lock_class_locked;
ALTER TABLE notification_events ADD CONSTRAINT ck_notification_events_lock_class_locked
  CHECK (opt_out_lock_class IS NULL OR user_can_opt_out = false);
COMMENT ON COLUMN notification_events.opt_out_lock_class IS
  'PC-56 NOTIFY-1c (0253, founder D-10): why a member cannot switch this notice off — money | security | own_order. NULL on a switchable event, and on an event locked for another (earlier) reason. own_order locks the member''s opt-out only; a tenant may still word it (template overrides).';

DO $$
DECLARE
  locks constant text[][] := ARRAY[
    ['payment.success', 'money'], ['order.payment_failed', 'money'], ['billing.autopay_failed', 'money'], ['billing.payment_received', 'money'],
    ['saas.invoice_paid', 'money'], ['dispute.refunded', 'money'], ['dispute.resolved', 'money'], ['payout.credited', 'money'],
    ['payout.completed', 'money'], ['wage.paid', 'money'],
    ['auth.otp', 'security'], ['api_key.revoked', 'security'], ['impersonation.session_started', 'security'], ['impersonation.session_ended', 'security'],
    ['order.created', 'own_order'], ['order.confirmed', 'own_order'], ['order.delivered', 'own_order'], ['shipment.delivered', 'own_order']
  ];
  i int; missing text[] := '{}'; stale int;
BEGIN
  FOR i IN 1 .. array_length(locks, 1) LOOP
    IF NOT EXISTS (SELECT 1 FROM notification_events WHERE code = locks[i][1]) THEN missing := missing || locks[i][1]; END IF;
  END LOOP;
  -- Never INSERT a code here (never invent one). On a database built from empty the catalogue is mostly SEEDED after the migrations
  -- (seed core/0007, ON CONFLICT DO NOTHING), so a code absent now is locked by the same list at the end of core/0007; an existing
  -- database already holds every one of them. Named, not silent:
  IF array_length(missing, 1) > 0 THEN RAISE NOTICE '0253: not yet catalogued (seed core/0007 locks them when it creates them): %', missing; END IF;
  FOR i IN 1 .. array_length(locks, 1) LOOP
    UPDATE notification_events SET user_can_opt_out = false, opt_out_lock_class = locks[i][2] WHERE code = locks[i][1];
  END LOOP;
  SELECT count(*) INTO stale FROM notification_preferences p JOIN notification_events e ON e.code = p.event_code
   WHERE p.is_enabled = false AND e.opt_out_lock_class IS NOT NULL;
  -- kept, never deleted (consent / preference history); ignored at send time by resolveChannels
  RAISE NOTICE '0253: % existing opt-out row(s) name a locked (D-10) notice; kept and ignored at send time', stale;
END $$;

-- ------------------------------------------------------------------------------------------------------------------
-- 253.2  D-11 · A CONSENT WITHDRAWN THROUGH THE EMAIL LINK
-- ------------------------------------------------------------------------------------------------------------------
ALTER TABLE consents DROP CONSTRAINT IF EXISTS ck_consents_channel;
ALTER TABLE consents ADD CONSTRAINT ck_consents_channel CHECK (
  channel IN ('app', 'web', 'ambassador_assisted', 'ivr', 'email_link')
) NOT VALID;

-- ------------------------------------------------------------------------------------------------------------------
-- 253.3  D-12 · THE TENANT'S OWN SENDER
-- ------------------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tenant_messaging_senders (
  id                       uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id),
  channel                  varchar(8) NOT NULL CHECK (channel IN ('email', 'sms')),
  -- email: the tenant's own domain, verified for sending by SES (DKIM); the From is <from_local_part>@<from_domain>
  from_domain              varchar(253),
  from_local_part          varchar(64),
  -- sms: the tenant's own DLT header (6 letters), registered by the TENANT on the DLT portal (its own entity's paperwork)
  sms_header               varchar(6),
  display_name             varchar(120) NOT NULL CHECK (length(btrim(display_name)) BETWEEN 2 AND 120),
  status                   varchar(10) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'failed', 'disabled')),
  -- the provider's facts (SES GetEmailIdentity): never a secret — the DKIM tokens are the public CNAME targets the tenant publishes
  provider_identity_status varchar(40),
  dkim_status              varchar(30),
  dkim_tokens              jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(dkim_tokens) = 'array'),
  last_checked_at          timestamptz,
  failure_reason           varchar(60),
  verified_at              timestamptz,
  created_by               uuid NOT NULL REFERENCES users(id),
  -- the admin realm's two people for an SMS header (maker ≠ checker), and the kill-switch
  verify_requested_by      uuid,
  verify_requested_at      timestamptz,
  approved_by              uuid,
  disabled_by              uuid,
  disabled_at              timestamptz,
  disabled_reason          varchar(300),
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_tms_email_shape CHECK (channel <> 'email' OR (
    sms_header IS NULL AND from_domain IS NOT NULL AND from_local_part IS NOT NULL
    AND from_domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'
    AND from_local_part ~ '^[a-z0-9]([a-z0-9._-]{0,62}[a-z0-9])?$')),
  CONSTRAINT ck_tms_sms_shape CHECK (channel <> 'sms' OR (
    from_domain IS NULL AND from_local_part IS NULL AND sms_header ~ '^[A-Z]{6}$')),
  CONSTRAINT ck_tms_verified_has_time CHECK (status <> 'verified' OR verified_at IS NOT NULL),
  -- an SMS header is verified ONLY by two different platform operators (Law 11: the admin realm); the tenant's own role cannot set them
  CONSTRAINT ck_tms_sms_verified_two_people CHECK (channel <> 'sms' OR status <> 'verified' OR (
    verify_requested_by IS NOT NULL AND approved_by IS NOT NULL AND approved_by <> verify_requested_by)),
  CONSTRAINT ck_tms_maker_ne_checker CHECK (approved_by IS NULL OR verify_requested_by IS NULL OR approved_by <> verify_requested_by),
  CONSTRAINT ck_tms_disabled_has_who CHECK (status <> 'disabled' OR (disabled_by IS NOT NULL AND disabled_at IS NOT NULL AND disabled_reason IS NOT NULL))
);
-- one LIVE sender per tenant per channel (a disabled or failed one is history; a new registration starts over)
CREATE UNIQUE INDEX IF NOT EXISTS ux_tms_live_per_channel ON tenant_messaging_senders (tenant_id, channel) WHERE status IN ('pending', 'verified');
CREATE INDEX IF NOT EXISTS idx_tms_tenant ON tenant_messaging_senders (tenant_id, created_at DESC);
COMMENT ON TABLE tenant_messaging_senders IS
  'PC-56 NOTIFY-1c (0253, founder D-12): a tenant''s own email domain (SES DKIM) or SMS DLT header. Used by the dispatch job ONLY when status = verified AND the flag tenant_own_sender is ON for the tenant; otherwise the platform sender ("<Tenant> via Krishalaya", D-2). Status moves only through communication/domain/tenant-sender.state.ts (api) and the admin realm''s messaging-senders-ops (approve an SMS header, maker <> checker; disable = kill-switch).';

-- THE KILL-SWITCH IS FINAL: a disabled sender never comes back by an UPDATE (whoever runs it — a new registration starts over), and the
-- identity of a sender (tenant, channel, domain, header) never changes after registration.
CREATE OR REPLACE FUNCTION trg_tms_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'disabled' AND NEW.status <> 'disabled' THEN
    RAISE EXCEPTION 'tenant_messaging_senders: a disabled sender is final (register a new one)' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.channel <> OLD.channel OR NEW.from_domain IS DISTINCT FROM OLD.from_domain
     OR NEW.from_local_part IS DISTINCT FROM OLD.from_local_part OR NEW.sms_header IS DISTINCT FROM OLD.sms_header OR NEW.created_by <> OLD.created_by THEN
    RAISE EXCEPTION 'tenant_messaging_senders: a sender''s identity is fixed at registration' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS tms_guard ON tenant_messaging_senders;
CREATE TRIGGER tms_guard BEFORE UPDATE ON tenant_messaging_senders FOR EACH ROW EXECUTE FUNCTION trg_tms_guard();

ALTER TABLE tenant_messaging_senders ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_messaging_senders FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tms_read ON tenant_messaging_senders;
DROP POLICY IF EXISTS tms_insert_own ON tenant_messaging_senders;
DROP POLICY IF EXISTS tms_update_own ON tenant_messaging_senders;
DROP POLICY IF EXISTS tms_admin_realm ON tenant_messaging_senders;
CREATE POLICY tms_read ON tenant_messaging_senders FOR SELECT USING (tenant_id = current_tenant_id());
CREATE POLICY tms_insert_own ON tenant_messaging_senders FOR INSERT WITH CHECK (tenant_id = current_tenant_id());
CREATE POLICY tms_update_own ON tenant_messaging_senders FOR UPDATE USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
CREATE POLICY tms_admin_realm ON tenant_messaging_senders FOR ALL TO kv_admin USING (true) WITH CHECK (true);

-- the default privileges of 0014 / 0018 would otherwise hand every role everything: start from nothing
REVOKE ALL ON tenant_messaging_senders FROM PUBLIC, kv_app, kv_relay, kv_readonly, kv_admin;
GRANT SELECT ON tenant_messaging_senders TO kv_app;
-- INSERT is column-limited to the sender's identity (lead QA, NOTIFY-1c): a registration always starts at the column default status
-- 'pending' with no requester, approver or disabler — the tenant tier can never insert a row that is already verified or already approved.
GRANT INSERT (tenant_id, channel, from_domain, from_local_part, sms_header, display_name, created_by) ON tenant_messaging_senders TO kv_app;
-- the tenant refreshes the PROVIDER's facts only; it can never name an approver, a disabler, or move a header to verified
GRANT UPDATE (status, provider_identity_status, dkim_status, dkim_tokens, last_checked_at, failure_reason, verified_at, updated_at)
  ON tenant_messaging_senders TO kv_app;
GRANT SELECT ON tenant_messaging_senders TO kv_relay;      -- the dispatch job picks the From / header; it writes nothing here
GRANT SELECT ON tenant_messaging_senders TO kv_readonly;
GRANT SELECT ON tenant_messaging_senders TO kv_admin;
GRANT UPDATE (status, verify_requested_by, verify_requested_at, approved_by, verified_at, disabled_by, disabled_at, disabled_reason, failure_reason, updated_at)
  ON tenant_messaging_senders TO kv_admin;

-- ------------------------------------------------------------------------------------------------------------------
-- 253.4  THE FLAGS (OFF — Law 10; the founder switches them)
-- ------------------------------------------------------------------------------------------------------------------
INSERT INTO feature_flags (key, description, is_enabled, rollout_pct, rules) VALUES
  ('tenant_own_sender',
   'PC-56 NOTIFY-1c (founder D-12, Law 10): the dispatch job sends a tenant''s email from ITS OWN verified domain / its SMS under ITS OWN verified DLT header — only for a tenant this flag is ON for, and only while the sender is verified. OFF = every notice goes from the platform sender ("<Tenant> via Krishalaya", D-2). Also gates the tenant console''s sender registration (/v1/communication/senders). Kill-switch.',
   false, 100, '{}'),
  ('mobile_inbox',
   'PC-56 NOTIFY-1c (founder D-13, mobile-only key, Law 10): the notification inbox tab for EVERY role group in the app (list, mark read, unread badge, deep links). Mirrors apps/mobile/src/core/flags/flags.ts so GET /v1/config/flags can switch it without an app release (the FLAGS-2 pattern). The inbox API itself is never switched off (STORE-4c Q12).',
   false, 100, '{}')
ON CONFLICT (key) DO NOTHING;

-- ------------------------------------------------------------------------------------------------------------------
-- 253.5  THE EMAIL FOOTERS (Law 7 — words in the database, en / hi / gu; `{url}` is the only slot)
-- ------------------------------------------------------------------------------------------------------------------
INSERT INTO ui_messages (key, language_code, text) VALUES
  ('notify.email.footer.unsubscribe', 'en', 'You receive offers because you agreed to them. Stop these emails: {url}'),
  ('notify.email.footer.unsubscribe', 'hi', 'आपको ऑफ़र इसलिए मिलते हैं क्योंकि आपने इसकी सहमति दी थी। ये ईमेल बंद करें: {url}'),
  ('notify.email.footer.unsubscribe', 'gu', 'તમે સંમતિ આપી હોવાથી તમને ઑફર મળે છે. આ ઇમેઇલ બંધ કરો: {url}'),
  ('notify.email.footer.manage', 'en', 'This notice is about your own account. Manage your notifications: {url}'),
  ('notify.email.footer.manage', 'hi', 'यह सूचना आपके अपने खाते के बारे में है। अपनी सूचनाएँ प्रबंधित करें: {url}'),
  ('notify.email.footer.manage', 'gu', 'આ સૂચના તમારા પોતાના ખાતા વિશે છે. તમારી સૂચનાઓ સંચાલિત કરો: {url}')
ON CONFLICT (key, language_code) DO NOTHING;

-- ------------------------------------------------------------------------------------------------------------------
-- 253.6  THE LANDING PAGE IS NOT AN ORGANISATION ADDRESS (the STORE-1b rule; mirrored in apps/api tenancy/domain/signup.ts)
-- ------------------------------------------------------------------------------------------------------------------
INSERT INTO reserved_tenant_slugs (slug, reason) VALUES
  ('unsubscribe', 'storefront one-click unsubscribe landing page (NOTIFY-1c)')
ON CONFLICT (slug) DO NOTHING;

DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM tenants WHERE lower(slug) = 'unsubscribe' AND deleted_at IS NULL;
  IF n > 0 THEN
    RAISE WARNING 'NOTIFY-1c: % organisation(s) already use the slug "unsubscribe" — their path-mode store is shadowed by the landing page; rename them in the admin realm', n;
  END IF;
END $$;

-- ------------------------------------------------------------------------------------------------------------------
-- 253.7  AN OWN-ORDER LOCK IS NOT SECURITY COPY (0122's trigger, kept in step with the services — D-10)
-- ------------------------------------------------------------------------------------------------------------------
-- 0122 refuses a tenant override for any opt-out-locked or critical event ("security copy is platform-controlled"). 253.1 locks a
-- member's own ORDER notices (order.created · order.confirmed · order.delivered · shipment.delivered) so they cannot be switched OFF —
-- that is about the member's opt-out, not about who may WORD them: a cooperative overrode its own order notices before 0253 and still
-- may. The same rule as apps/api communication/domain/template-override.ts and apps/admin-api templates-ops isSecurityCopy. Money and
-- security locks, critical events and unknown codes are refused exactly as before.
CREATE OR REPLACE FUNCTION assert_security_copy_platform_only() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE locked boolean;
BEGIN
  IF NEW.tenant_id IS NULL THEN RETURN NEW; END IF;   -- platform defaults are exactly what this protects
  SELECT (e.priority = 'critical' OR (e.user_can_opt_out = false AND e.opt_out_lock_class IS DISTINCT FROM 'own_order')) INTO locked
    FROM notification_events e WHERE e.code = NEW.event_code;
  -- UNKNOWN IS NOT PERMITTED (0122): an event code with no catalogue row cannot be shown to be safe to override.
  IF locked IS NULL OR locked THEN
    RAISE EXCEPTION 'security copy is platform-controlled: % is opt-out-locked or critical and takes no tenant override', NEW.event_code
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
