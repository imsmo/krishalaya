-- ==================================================================================================================
-- MIGRATION 0251 — PC-56 NOTIFY-1a · THE DELIVERY CODE REACHES THE BUYER (and stops living in plaintext in the outbox).
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. Touches NO wallet / ledger / money table (not a CODEOWNERS money
-- migration); listed for the founder's review all the same (DEV contract §8: a migration plus a provider path).
-- ==================================================================================================================
--
-- WHAT WAS TRUE (survey_notify1 §1G, F-2): `ShipmentService.markOutForDelivery` generated a 6-digit code, stored its HMAC on the
-- shipment, and wrote the RAW code into `outbox_events.payload` (`logistics.delivery_otp_issued` {v:1, shipmentId, orderId, otp}) for "the
-- (deferred) SMS relay". Nothing consumed that event — and nothing consumed its twin `logistics.pickup_otp_issued` — so the buyer never got
-- the code (no shipment could be proved delivered) while the code sat in plaintext in a table with no purge.
--
-- WHAT IS TRUE NOW:
--   251.1  `shipments.delivery_otp_sealed` / `pickup_otp_sealed` — the code SEALED with core/secrets/secret-envelope (AES-256-GCM under a
--          per-value data key wrapped by the KEK; additional data `delivery_otp:<shipment id>` / `pickup_otp:<shipment id>`, so a sealed
--          copy moved onto another shipment does not open). Text, because that is what the envelope token is and what its other holders
--          (0199 staff_invites.token_sealed, 0225 partner_invites.token_sealed) use. A sealed copy can exist ONLY while its code is live:
--          the CHECKs below refuse a delivery copy on a shipment that is not out for delivery and a pickup copy on one not awaiting pickup —
--          so the state machine's clear (Shipment.to(), Law 5) is also a database fact.
--   251.2  The outbox REDACTED: every already-written delivery / pickup code event loses its `otp` key (outbox_events is not partitioned —
--          0014 — so there is no partition to prune). From this wave the events carry {v:2, shipmentId, orderId} only.
--   251.3  `shipment_code_sends` — one row per attempt to text a code (sent · suppressed · failed + a reason), so "did the buyer get it?"
--          has an answer. NEVER the code and NEVER the phone: the recipient is named by role, the person by nothing.
--   251.4  Flags `notify_sms` and `notify_email` (Law 10, both OFF): the per-channel DELIVERY kill-switches (survey C-1 / F-5 — `communication`
--          never was one). OFF ⇒ the notification fan-out writes `suppressed · channel_off` and sends nothing on that channel, and the
--          delivery-code SMS is recorded `suppressed` — the buyer still reads the code on their own order page (founder D-4), so the switch
--          can never block a delivery.

-- ------------------------------------------------------------------------------------------------------------------
-- 251.1  THE SEALED COPIES
-- ------------------------------------------------------------------------------------------------------------------
ALTER TABLE shipments ADD COLUMN IF NOT EXISTS delivery_otp_sealed text;
ALTER TABLE shipments ADD COLUMN IF NOT EXISTS pickup_otp_sealed text;

ALTER TABLE shipments DROP CONSTRAINT IF EXISTS ck_shipments_delivery_otp_sealed_live;
ALTER TABLE shipments ADD CONSTRAINT ck_shipments_delivery_otp_sealed_live
  CHECK (delivery_otp_sealed IS NULL OR status = 'out_for_delivery');
ALTER TABLE shipments DROP CONSTRAINT IF EXISTS ck_shipments_pickup_otp_sealed_live;
ALTER TABLE shipments ADD CONSTRAINT ck_shipments_pickup_otp_sealed_live
  CHECK (pickup_otp_sealed IS NULL OR status = 'pickup_scheduled');

COMMENT ON COLUMN shipments.delivery_otp_sealed IS
  'PC-56 NOTIFY-1a (0251): the live delivery code, SEALED (core/secrets/secret-envelope v2 token, AAD delivery_otp:<shipment id>). Opened only by the logistics SMS handler (to text the BUYER) and by the buyer''s own order-page read (founder D-4). Cleared by the state machine in the transaction the shipment leaves out_for_delivery; re-dispatch replaces it with the hash. Never logged, audited or put in the outbox.';
COMMENT ON COLUMN shipments.pickup_otp_sealed IS
  'PC-56 NOTIFY-1a (0251): the live pickup code, SEALED (AAD pickup_otp:<shipment id>). Opened only by the logistics SMS handler (to text the SELLER). Cleared by the state machine when the shipment leaves pickup_scheduled.';

-- ------------------------------------------------------------------------------------------------------------------
-- 251.2  THE OUTBOX FORGETS THE CODES IT WAS GIVEN
-- ------------------------------------------------------------------------------------------------------------------
UPDATE outbox_events
   SET payload = payload - 'otp'
 WHERE event_type IN ('logistics.delivery_otp_issued', 'logistics.pickup_otp_issued')
   AND payload ? 'otp';

-- ------------------------------------------------------------------------------------------------------------------
-- 251.3  THE ATTEMPT LOG — no code, no phone
-- ------------------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS shipment_code_sends (
  id               uuid PRIMARY KEY DEFAULT uuid_generate_v7(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  shipment_id      uuid NOT NULL,
  outbox_event_id  bigint NOT NULL,
  code_kind        varchar(10) NOT NULL CHECK (code_kind IN ('delivery', 'pickup')),
  recipient_role   varchar(10) NOT NULL CHECK (recipient_role IN ('buyer', 'seller')),
  outcome          varchar(12) NOT NULL CHECK (outcome IN ('sent', 'suppressed', 'failed')),
  reason           varchar(40) CHECK (reason IS NULL OR reason ~ '^[a-z][a-z0-9_]*$'),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK ((outcome = 'sent') = (reason IS NULL))
);
COMMENT ON TABLE shipment_code_sends IS
  'PC-56 NOTIFY-1a (0251): one row per attempt to text a shipment code (delivery → the buyer, pickup → the seller), written by the logistics handler of logistics.delivery_otp_issued / pickup_otp_issued. outcome sent | suppressed (notify_sms OFF: channel_off) | failed (no_address · provider_error). Holds NO code and NO phone number. The request tier is granted SELECT and INSERT only (no UPDATE, no DELETE).';
CREATE INDEX IF NOT EXISTS idx_shipment_code_sends_shipment ON shipment_code_sends (tenant_id, shipment_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shipment_code_sends_event ON shipment_code_sends (outbox_event_id) WHERE outcome = 'sent';

ALTER TABLE shipment_code_sends ENABLE ROW LEVEL SECURITY;
ALTER TABLE shipment_code_sends FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS shipment_code_sends_read ON shipment_code_sends;
DROP POLICY IF EXISTS shipment_code_sends_insert_own ON shipment_code_sends;
DROP POLICY IF EXISTS shipment_code_sends_admin_realm ON shipment_code_sends;
CREATE POLICY shipment_code_sends_read ON shipment_code_sends FOR SELECT USING (tenant_id = current_tenant_id());
CREATE POLICY shipment_code_sends_insert_own ON shipment_code_sends FOR INSERT WITH CHECK (tenant_id = current_tenant_id());
CREATE POLICY shipment_code_sends_admin_realm ON shipment_code_sends FOR ALL TO kv_admin USING (true) WITH CHECK (true);

-- Append-only for the request tier; the relay role holds nothing (the handler writes in kv_app's unit of work, HOTFIX-2).
REVOKE ALL ON shipment_code_sends FROM kv_app, kv_relay;
GRANT SELECT, INSERT ON shipment_code_sends TO kv_app;
GRANT SELECT ON shipment_code_sends TO kv_readonly;

-- ------------------------------------------------------------------------------------------------------------------
-- 251.4  THE PER-CHANNEL DELIVERY SWITCHES (Law 10, OFF)
-- ------------------------------------------------------------------------------------------------------------------
INSERT INTO feature_flags (key, description, is_enabled)
SELECT 'notify_sms',
       'PC-56 NOTIFY-1a (survey F-5, lead-applied founder call): the SMS DELIVERY kill-switch. OFF ⇒ every SMS notice is written suppressed · channel_off and nothing is sent on SMS; the delivery-code SMS is recorded suppressed (the buyer still reads the code on their own order page, founder D-4 — a delivery is never blocked by this switch). Sign-in OTPs are NOT behind it. `communication` keeps the interactive features (chat, calls, broadcasts, push registration) and is not a delivery switch.',
       false
WHERE NOT EXISTS (SELECT 1 FROM feature_flags WHERE key = 'notify_sms');

INSERT INTO feature_flags (key, description, is_enabled)
SELECT 'notify_email',
       'PC-56 NOTIFY-1a (survey F-5): the EMAIL delivery kill-switch. OFF ⇒ every email notice is written suppressed · channel_off and nothing is sent by email. The email provider itself (Amazon SES ap-south-1, founder D-1) arrives in NOTIFY-1b.',
       false
WHERE NOT EXISTS (SELECT 1 FROM feature_flags WHERE key = 'notify_email');

-- ------------------------------------------------------------------------------------------------------------------
-- 251.5  THE PAYLOAD ALLOW-LIST READS THE DECLARED VARIABLES ON THE RELAY TRANSACTION
-- ------------------------------------------------------------------------------------------------------------------
-- NotificationService.fanout now cuts every payload to the event's DECLARED variables (0122 `notification_event_variables`)
-- + the tokens its bodies use. The fan-out runs on the relay transaction (kv_relay — see 0195's header for why it must), and
-- 0122 REVOKEd ALL on this table from kv_relay. The HOTFIX-2 relay gate caught it (42501 on every mapped event). The rows are
-- the platform's authoring vocabulary (names, a prose source, a DECLARED sample — never a production value), the same class of
-- read 0195 granted on `notification_template_versions`. Read-only; nothing else granted; nothing revoked.
GRANT SELECT ON notification_event_variables TO kv_relay;
