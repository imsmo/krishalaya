-- ==================================================================================================================
-- MIGRATION 0252 — PC-56 NOTIFY-1b · THE REAL SENDERS: MSG91 transactional SMS + Amazon SES email, dispatched OUTSIDE the relay
-- transaction by a retrying job, under a platform SMS budget held in the database, with provider receipts and bounce suppression.
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0251 are applied; nothing here edits them.)
-- Touches NO wallet / ledger table (not a CODEOWNERS money migration). The SMS SPEND CAP is money-adjacent and founder-owned
-- (D-7 / D-8): listed for the founder's review.
-- ==================================================================================================================
--
-- WHAT WAS TRUE (survey_notify1 §1A–1F, F-1 F-3 F-6 F-7 F-9 F-10 F-12 F-13): production had no sender for SMS or email notices (the
-- noop gateway wrote `failed · notifier_not_configured`), nothing retried a failed row, the provider call ran INSIDE the relay's
-- transaction, `SMS_DAILY_BUDGET_PAISE` was read by nothing, email would have gone to unverified addresses, no money code had SMS
-- or email copy, and no bounce ever stopped a second email.
--
-- WHAT IS TRUE NOW:
--   252.1  `notifications.attempts` + `next_attempt_at` (+ the partial due index): a row the fan-out hands to a real provider is written
--          `queued` with `next_attempt_at = now()`; the dispatch job (apps/api, ScheduledJobsRunner) claims due rows FOR UPDATE SKIP
--          LOCKED, sends, and either settles the row or puts it back on the ladder 1 m · 5 m · 30 m · 2 h · 12 h (critical/important only,
--          D-9). The table is RANGE-partitioned on created_at: ALTER on the parent reaches every partition; the job's scan is bounded on
--          created_at (Law 8 — notification ids are derived, so uuid_v7_time(id) cannot prune them; 0176's note).
--   252.2  The vocabularies widen: suppressed `budget` · `price_unset` · `address_suppressed`; failure `channel_unavailable` ·
--          `unverified_address` · `bounced` (`no_template` exists since 0176).
--   252.3  `email_suppressions` — an address that bounced or complained is never mailed again. The ADDRESS IS NEVER STORED: only its
--          HMAC (keyed by the platform pepper, computed in the API). Global (an address is a person's, not a tenant's).
--   252.4  The SMS budget as DATA (Law 6, founder D-7): four platform settings (the daily cap ₹1,000 = 100,000 paise, the alert threshold
--          80 %, the price per segment — NULL: the founder fills it from the MSG91 contract, never invented here — and the zone that
--          defines "a day", IST) and `sms_spend_daily`, the per-day counter the send path moves atomically.
--   252.5  `notification_events.sms_budget_class` — which notices still go out at the cap (D-8): `code` and `security`; every other
--          SMS is `notice` and is suppressed at the cap.
--   252.6  `platform_ops_notices` (0200, the admin realm's in-app queue — the platform has no other alert path) takes PLATFORM notices:
--          tenant_id may be NULL, and three new kinds — `sms_budget_80`, `sms_budget_100` (once each per budget day: the ref is derived
--          from the day) and `notification_failed_final` (once per notification). The summary stays PII-free by CHECK.
--   252.7  `notification_tenant_for_provider_ref(ref)` — a provider receipt (MSG91 DLR, SES via SNS) names a message, never a tenant.
--          One question, one answer (0225's `partner_invite_partner` precedent): which tenant's row carries this provider reference,
--          bounded to RECEIPT_LOOKBACK_DAYS (7) on created_at.
--   252.8  COPY (founder D-3, F-3): SMS + email words en/hi/gu for the money notices — payment.success, dispute.refunded,
--          dispute.resolved, order.created, order.confirmed, order.delivered, shipment.delivered, payout.credited (+ the missing
--          English wage.paid SMS) — each with a version row, approved, `provider_template_ref` NULL (the founder registers the DLT ids;
--          under MSG91 a NULL ref is refused `failed · no_template`, never sent). Email joins the money codes' channels; email is only
--          ever sent to a VERIFIED address (lead-applied rule) and only while `notify_email` is ON (shipped OFF, Law 10).
--
-- FLAGS: none added, none switched (Law 10). `notify_sms` / `notify_email` (0251) stay OFF and remain the delivery switches.
--
-- REVERSAL (hand-run, never by the runner; ship the code revert first):
--   DROP FUNCTION notification_tenant_for_provider_ref(text);
--   DELETE FROM platform_ops_notices WHERE kind <> 'setup_call_requested';  -- then restore 0200's kind / summary CHECKs, tenant_id NOT NULL
--   DROP TABLE sms_spend_daily; DROP TABLE email_suppressions;
--   DELETE FROM setting_definitions WHERE key LIKE 'notify.sms_%';
--   ALTER TABLE notification_events DROP COLUMN sms_budget_class;
--   ALTER TABLE notifications DROP COLUMN attempts, DROP COLUMN next_attempt_at;   -- (restore 0215's suppressed-reason CHECK first)
--   the 252.8 templates: DELETE the versions + templates whose versions carry the reason 'PC-56 NOTIFY-1b (0252)…'.
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 252.1  THE RETRY LADDER'S COLUMNS (on the partitioned parent)
-- ------------------------------------------------------------------------------------------------------------------
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS attempts smallint NOT NULL DEFAULT 0;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz;
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS ck_notif_attempts;
ALTER TABLE notifications ADD CONSTRAINT ck_notif_attempts CHECK (attempts >= 0 AND attempts <= 20);
-- A due time belongs to a row that is still going somewhere: queued (first send) or failed (on the ladder).
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS ck_notif_next_attempt_live;
ALTER TABLE notifications ADD CONSTRAINT ck_notif_next_attempt_live CHECK (next_attempt_at IS NULL OR status IN ('queued', 'failed'));
CREATE INDEX IF NOT EXISTS idx_notif_due ON notifications (next_attempt_at, created_at) WHERE next_attempt_at IS NOT NULL;

COMMENT ON COLUMN notifications.attempts IS
  'PC-56 NOTIFY-1b (0252). How many times the dispatch job handed this row to its provider. 0 for rows the fan-out settled itself (in-app, push, refusals).';
COMMENT ON COLUMN notifications.next_attempt_at IS
  'PC-56 NOTIFY-1b (0252). When the dispatch job may next send this row: now() at fan-out for a real provider (MSG91 / SES — the send never runs inside the relay transaction), then the D-9 ladder 1 m · 5 m · 30 m · 2 h · 12 h after a transient failure of a critical/important notice. NULL = settled (sent, failed final, suppressed).';

-- ------------------------------------------------------------------------------------------------------------------
-- 252.2  THE VOCABULARIES
-- ------------------------------------------------------------------------------------------------------------------
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS ck_notif_suppressed_reason;
ALTER TABLE notifications ADD CONSTRAINT ck_notif_suppressed_reason CHECK (
  suppressed_reason IS NULL OR suppressed_reason IN ('quiet_hours', 'channel_off', 'routine_collapsed', 'opted_out', 'no_consent',
                                                     'budget', 'price_unset', 'address_suppressed'));
COMMENT ON COLUMN notifications.suppressed_reason IS
  'Why this channel was NOT sent: quiet_hours (held, then released) · opted_out · routine_collapsed · no_consent (STORE-4c D2) · channel_off (the per-channel delivery switch notify_sms / notify_email is OFF, 0251) · budget (NOTIFY-1b D-8: the platform''s daily SMS cap is reached and this is not a code or security notice) · price_unset (NOTIFY-1b: the SMS price per segment is not set yet, so a non-exempt SMS cannot be costed and is refused by name) · address_suppressed (NOTIFY-1b: the email address bounced or complained before).';

-- the type is 0176's; guaranteed here too (TENANT-4d-5's chain rule: a migration never depends on reference data it cannot see)
INSERT INTO lookup_types (code, default_name, is_tenant_extendable)
VALUES ('notification_failure_reason', 'Why a notification channel was not delivered', false)
ON CONFLICT (code) DO NOTHING;

INSERT INTO lookup_values (type_code, tenant_id, code, default_name, meta, sort_order)
SELECT 'notification_failure_reason', NULL, v.code, v.name, v.meta::jsonb, v.ord
  FROM (VALUES
    ('channel_unavailable', 'No sender is connected for this channel (WhatsApp / IVR today)', '{"stage":"fanout"}', 15),
    ('unverified_address',  'The member''s email address is not verified, so nothing is mailed to it', '{"stage":"fanout"}', 16),
    ('bounced',             'The email bounced (the provider''s receipt said so)', '{"stage":"provider"}', 17)
  ) AS v(code, name, meta, ord)
 WHERE NOT EXISTS (SELECT 1 FROM lookup_values l
                    WHERE l.type_code = 'notification_failure_reason' AND l.tenant_id IS NULL AND l.code = v.code);

-- ------------------------------------------------------------------------------------------------------------------
-- 252.3  EMAIL SUPPRESSIONS — a hash, never an address
-- ------------------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS email_suppressions (
  address_hash  char(64) PRIMARY KEY CHECK (address_hash ~ '^[0-9a-f]{64}$'),
  reason        varchar(12) NOT NULL CHECK (reason IN ('bounce', 'complaint', 'manual')),
  source        varchar(12) NOT NULL DEFAULT 'ses' CHECK (source IN ('ses', 'manual')),
  created_at    timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE email_suppressions IS
  'PC-56 NOTIFY-1b (0252). Email addresses that must never be mailed again — bounced or complained (SES events via a signature-verified SNS topic) or suppressed by an operator. The address itself is NEVER stored: address_hash = HMAC-SHA256(lower(trim(address))) keyed by the platform pepper, computed in the API. Global (no tenant): a person''s mailbox is not a tenant''s. kv_app reads it (the send path) and inserts (the SES receipt); kv_relay reads it (the dispatch job).';
-- 0014 / 0018's DEFAULT PRIVILEGES would hand kv_app UPDATE and kv_relay every write on a new table: revoked first, then exactly these
REVOKE ALL ON email_suppressions FROM PUBLIC, kv_app, kv_relay, kv_readonly, kv_admin;
GRANT SELECT, INSERT ON email_suppressions TO kv_app;
GRANT SELECT ON email_suppressions TO kv_relay, kv_readonly;
GRANT SELECT, INSERT, DELETE ON email_suppressions TO kv_admin;

-- ------------------------------------------------------------------------------------------------------------------
-- 252.4  THE SMS BUDGET AS DATA (founder D-7)
-- ------------------------------------------------------------------------------------------------------------------
INSERT INTO setting_definitions (key, value_type, scope, risk_class, default_value, description) VALUES
  ('notify.sms_daily_cap_paise', 'int', 'platform', 'money_path', '100000',
   'PC-56 NOTIFY-1b (0252, founder D-7): the platform''s daily SMS spend cap in paise (₹1,000). At the cap only code and security SMS still go (D-8); every other SMS is suppressed · budget and stays in-app. Changeable without a release (admin realm settings-ops, maker-checker: money_path).'),
  ('notify.sms_alert_threshold_pct', 'int', 'platform', 'money_path', '80',
   'PC-56 NOTIFY-1b (0252, founder D-7): the share of the daily SMS cap at which ops is alerted (once per day), as a whole percentage; a second alert fires at 100 %.'),
  ('notify.sms_price_paise_per_segment', 'int', 'platform', 'money_path', 'null',
   'PC-56 NOTIFY-1b (0252): the price of ONE SMS segment in paise, from the founder''s MSG91 contract. NULL until he sets it — never invented. While NULL a non-exempt SMS cannot be costed and is refused by name (suppressed · price_unset); codes and security notices still go.'),
  ('notify.sms_budget_timezone', 'string', 'platform', 'ordinary', '"Asia/Kolkata"',
   'PC-56 NOTIFY-1b (0252, founder D-7): the zone whose calendar day is the SMS budget day (IST).')
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS sms_spend_daily (
  day             date NOT NULL,
  scope           varchar(20) NOT NULL DEFAULT 'platform' CHECK (scope = 'platform'),
  estimated_paise bigint NOT NULL DEFAULT 0 CHECK (estimated_paise >= 0),
  segments        bigint NOT NULL DEFAULT 0 CHECK (segments >= 0),
  sends           integer NOT NULL DEFAULT 0 CHECK (sends >= 0),
  exempt_sends    integer NOT NULL DEFAULT 0 CHECK (exempt_sends >= 0),
  refused         integer NOT NULL DEFAULT 0 CHECK (refused >= 0),
  alert_threshold_at timestamptz,
  alert_cap_at    timestamptz,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (day, scope)
);
COMMENT ON TABLE sms_spend_daily IS
  'PC-56 NOTIFY-1b (0252, founder D-7/D-8). One row per budget day (IST, notify.sms_budget_timezone): the ESTIMATED spend (segments × notify.sms_price_paise_per_segment — an estimate, never an invoice), moved atomically by the send path before each SMS (SmsBudgetService, row lock) and given back when a send fails. alert_threshold_at / alert_cap_at make the 80 % and 100 % ops alerts once-per-day facts. Platform scope only today; a per-tenant cap is a later scope value.';
REVOKE ALL ON sms_spend_daily FROM PUBLIC;
-- (DEFAULT PRIVILEGES revoked first: kv_relay holds NOTHING on a money-signal table — the 0079 sweep pins it; the budget runs as kv_app)
REVOKE ALL ON sms_spend_daily FROM PUBLIC, kv_app, kv_relay, kv_readonly, kv_admin;
GRANT SELECT, INSERT, UPDATE ON sms_spend_daily TO kv_app;
GRANT SELECT ON sms_spend_daily TO kv_readonly, kv_admin;

-- ------------------------------------------------------------------------------------------------------------------
-- 252.5  WHICH NOTICES STILL GO AT THE CAP (founder D-8)
-- ------------------------------------------------------------------------------------------------------------------
ALTER TABLE notification_events ADD COLUMN IF NOT EXISTS sms_budget_class varchar(10) NOT NULL DEFAULT 'notice';
ALTER TABLE notification_events DROP CONSTRAINT IF EXISTS ck_notification_events_sms_budget_class;
ALTER TABLE notification_events ADD CONSTRAINT ck_notification_events_sms_budget_class CHECK (sms_budget_class IN ('notice', 'security', 'code'));
UPDATE notification_events SET sms_budget_class = 'code' WHERE code = 'auth.otp' AND sms_budget_class <> 'code';
UPDATE notification_events SET sms_budget_class = 'security'
 WHERE code IN ('impersonation.session_started', 'impersonation.session_ended', 'api_key.revoked') AND sms_budget_class <> 'security';
COMMENT ON COLUMN notification_events.sms_budget_class IS
  'PC-56 NOTIFY-1b (0252, founder D-8): code (a one-time code) and security (sign-in-adjacent: someone acting in your account, a key revoked, a new device, a phone change) still send at the daily SMS cap; notice is suppressed · budget at the cap. The delivery / pickup code SMS (logistics) and the invite codes are code-class on their own paths.';

-- ------------------------------------------------------------------------------------------------------------------
-- 252.6  PLATFORM OPS NOTICES — the alert path for the budget and for a notice that could not be delivered
-- ------------------------------------------------------------------------------------------------------------------
ALTER TABLE platform_ops_notices ALTER COLUMN tenant_id DROP NOT NULL;
ALTER TABLE platform_ops_notices DROP CONSTRAINT IF EXISTS platform_ops_notices_kind_check;
ALTER TABLE platform_ops_notices ADD CONSTRAINT platform_ops_notices_kind_check
  CHECK (kind IN ('setup_call_requested', 'sms_budget_80', 'sms_budget_100', 'notification_failed_final'));
ALTER TABLE platform_ops_notices DROP CONSTRAINT IF EXISTS ck_pon_platform_kinds;
ALTER TABLE platform_ops_notices ADD CONSTRAINT ck_pon_platform_kinds
  CHECK (tenant_id IS NOT NULL OR kind IN ('sms_budget_80', 'sms_budget_100', 'notification_failed_final'));
ALTER TABLE platform_ops_notices DROP CONSTRAINT IF EXISTS ck_pon_summary;
-- still no PII: the slot, the language, four digits; and now the budget figures and the failed notice's code, channel, attempts and reason
ALTER TABLE platform_ops_notices ADD CONSTRAINT ck_pon_summary CHECK (
  jsonb_typeof(summary) = 'object'
  AND (summary - ARRAY['slotStart', 'slotEnd', 'language', 'phoneMasked',
                       'day', 'spentPaise', 'capPaise', 'thresholdPct',
                       'eventCode', 'channel', 'attempts', 'reason']) = '{}'::jsonb);
-- kv_app writes the platform notices (the SMS budget runs in a kv_app unit of work with no tenant): INSERT only, platform kinds only.
DROP POLICY IF EXISTS platform_ops_notices_insert_platform ON platform_ops_notices;
CREATE POLICY platform_ops_notices_insert_platform ON platform_ops_notices FOR INSERT TO kv_app
  WITH CHECK (tenant_id IS NULL AND kind IN ('sms_budget_80', 'sms_budget_100', 'notification_failed_final'));
COMMENT ON TABLE platform_ops_notices IS
  'PC-56 TENANT-SW-d + NOTIFY-1b: the ADMIN REALM''s in-app queue (the platform has no other alert channel to the ops team). Tenant notices (setup_call_requested) carry their tenant; PLATFORM notices (sms_budget_80 / sms_budget_100 once per budget day, notification_failed_final once per notification) carry NULL. Idempotent on (kind, ref_id); summary PII-free by CHECK; read and acknowledged by apps/admin-api (kv_admin).';

-- ------------------------------------------------------------------------------------------------------------------
-- 252.7  WHOSE ROW DOES THIS RECEIPT NAME?
-- ------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION notification_tenant_for_provider_ref(p_ref text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT n.tenant_id FROM notifications n
   WHERE n.provider_msg_ref = p_ref
     AND n.created_at >= now() - interval '7 days' AND n.created_at < now() + interval '1 day'
   ORDER BY n.created_at DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION notification_tenant_for_provider_ref(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION notification_tenant_for_provider_ref(text) TO kv_app;
COMMENT ON FUNCTION notification_tenant_for_provider_ref(text) IS
  'PC-56 NOTIFY-1b (0252): a provider receipt (MSG91 DLR, SES via SNS) names a message, never a tenant. Returns the tenant of the delivery row carrying this provider reference (NULL for a platform row or none), bounded to 7 days of created_at (Law 8). The receipt is then applied under that tenant''s RLS.';

-- ------------------------------------------------------------------------------------------------------------------
-- 252.8  THE MONEY NOTICES' SMS AND EMAIL WORDS (en / hi / gu), provider_template_ref NULL until the DLT ids exist
-- ------------------------------------------------------------------------------------------------------------------
-- Email joins the channels of the money notices (the person's own VERIFIED inbox; sent only while notify_email is ON).
UPDATE notification_events SET default_channels = default_channels || '["email"]'::jsonb
 WHERE code IN ('payment.success', 'dispute.refunded', 'dispute.resolved', 'order.created', 'order.confirmed', 'order.delivered', 'shipment.delivered')
   AND NOT default_channels ? 'email';

INSERT INTO notification_templates (event_code, channel, language_code, tenant_id, subject, body, provider_template_ref, is_active)
SELECT v.event_code, v.channel, v.lang, NULL, v.subject, v.body, NULL, true
  FROM (VALUES
    -- payment.success
    ('payment.success', 'sms', 'en', NULL, 'We received your payment for your order. Open My orders to follow it. - Krishalaya'),
    ('payment.success', 'sms', 'hi', NULL, 'हमें आपके ऑर्डर का भुगतान मिल गया है। इसे देखने के लिए मेरे ऑर्डर खोलें। - Krishalaya'),
    ('payment.success', 'sms', 'gu', NULL, 'અમને તમારા ઓર્ડરની ચુકવણી મળી ગઈ છે. જોવા માટે મારા ઓર્ડર ખોલો. - Krishalaya'),
    ('payment.success', 'email', 'en', 'Payment received', 'We received your payment for your order. Open My orders to follow it.'),
    ('payment.success', 'email', 'hi', 'भुगतान मिला', 'हमें आपके ऑर्डर का भुगतान मिल गया है। इसे देखने के लिए मेरे ऑर्डर खोलें।'),
    ('payment.success', 'email', 'gu', 'ચુકવણી મળી', 'અમને તમારા ઓર્ડરની ચુકવણી મળી ગઈ છે. જોવા માટે મારા ઓર્ડર ખોલો.'),
    -- dispute.refunded
    ('dispute.refunded', 'sms', 'en', NULL, 'A refund for your dispute was issued to your wallet. Open the app to see it. - Krishalaya'),
    ('dispute.refunded', 'sms', 'hi', NULL, 'आपके विवाद का रिफ़ंड आपके वॉलेट में भेज दिया गया है। देखने के लिए ऐप खोलें। - Krishalaya'),
    ('dispute.refunded', 'sms', 'gu', NULL, 'તમારા વિવાદનું રિફંડ તમારા વૉલેટમાં મોકલાયું છે. જોવા માટે એપ ખોલો. - Krishalaya'),
    ('dispute.refunded', 'email', 'en', 'Refund issued', 'A refund for your dispute was issued to your wallet. Open the app to see it.'),
    ('dispute.refunded', 'email', 'hi', 'रिफ़ंड भेजा गया', 'आपके विवाद का रिफ़ंड आपके वॉलेट में भेज दिया गया है। देखने के लिए ऐप खोलें।'),
    ('dispute.refunded', 'email', 'gu', 'રિફંડ મોકલાયું', 'તમારા વિવાદનું રિફંડ તમારા વૉલેટમાં મોકલાયું છે. જોવા માટે એપ ખોલો.'),
    -- dispute.resolved (buyer and seller both hear it)
    ('dispute.resolved', 'sms', 'en', NULL, 'The dispute on your order has been resolved. Open the app to see the decision. - Krishalaya'),
    ('dispute.resolved', 'sms', 'hi', NULL, 'आपके ऑर्डर के विवाद का निपटारा हो गया है। फ़ैसला देखने के लिए ऐप खोलें। - Krishalaya'),
    ('dispute.resolved', 'sms', 'gu', NULL, 'તમારા ઓર્ડરના વિવાદનો નિકાલ થયો છે. નિર્ણય જોવા માટે એપ ખોલો. - Krishalaya'),
    ('dispute.resolved', 'email', 'en', 'Dispute resolved', 'The dispute on your order has been resolved. Open the app to see the decision.'),
    ('dispute.resolved', 'email', 'hi', 'विवाद का निपटारा', 'आपके ऑर्डर के विवाद का निपटारा हो गया है। फ़ैसला देखने के लिए ऐप खोलें।'),
    ('dispute.resolved', 'email', 'gu', 'વિવાદનો નિકાલ', 'તમારા ઓર્ડરના વિવાદનો નિકાલ થયો છે. નિર્ણય જોવા માટે એપ ખોલો.'),
    -- order.created
    ('order.created', 'sms', 'en', NULL, 'Your order was placed. Open My orders to follow it. - Krishalaya'),
    ('order.created', 'sms', 'hi', NULL, 'आपका ऑर्डर दे दिया गया है। इसे देखने के लिए मेरे ऑर्डर खोलें। - Krishalaya'),
    ('order.created', 'sms', 'gu', NULL, 'તમારો ઓર્ડર અપાઈ ગયો છે. તેને જોવા માટે મારા ઓર્ડર ખોલો. - Krishalaya'),
    ('order.created', 'email', 'en', 'Order placed', 'Your order was placed. Open My orders to follow it.'),
    ('order.created', 'email', 'hi', 'ऑर्डर दिया गया', 'आपका ऑर्डर दे दिया गया है। इसे देखने के लिए मेरे ऑर्डर खोलें।'),
    ('order.created', 'email', 'gu', 'ઓર્ડર અપાયો', 'તમારો ઓર્ડર અપાઈ ગયો છે. તેને જોવા માટે મારા ઓર્ડર ખોલો.'),
    -- order.confirmed
    ('order.confirmed', 'sms', 'en', NULL, 'Your order {{orderNo}} is confirmed. - Krishalaya'),
    ('order.confirmed', 'sms', 'hi', NULL, 'आपका ऑर्डर {{orderNo}} पक्का हो गया है। - Krishalaya'),
    ('order.confirmed', 'sms', 'gu', NULL, 'તમારો ઓર્ડર {{orderNo}} પાકો થયો છે. - Krishalaya'),
    ('order.confirmed', 'email', 'en', 'Order confirmed', 'Your order {{orderNo}} is confirmed.'),
    ('order.confirmed', 'email', 'hi', 'ऑर्डर पक्का', 'आपका ऑर्डर {{orderNo}} पक्का हो गया है।'),
    ('order.confirmed', 'email', 'gu', 'ઓર્ડર પાકો', 'તમારો ઓર્ડર {{orderNo}} પાકો થયો છે.'),
    -- order.delivered
    ('order.delivered', 'sms', 'en', NULL, 'Your order was marked delivered. Open My orders to see it. - Krishalaya'),
    ('order.delivered', 'sms', 'hi', NULL, 'आपका ऑर्डर डिलीवर हुआ दर्ज किया गया है। देखने के लिए मेरे ऑर्डर खोलें। - Krishalaya'),
    ('order.delivered', 'sms', 'gu', NULL, 'તમારો ઓર્ડર ડિલિવર થયેલો નોંધાયો છે. જોવા માટે મારા ઓર્ડર ખોલો. - Krishalaya'),
    ('order.delivered', 'email', 'en', 'Delivered', 'Your order was marked delivered. Open My orders to see it.'),
    ('order.delivered', 'email', 'hi', 'डिलीवर हो गया', 'आपका ऑर्डर डिलीवर हुआ दर्ज किया गया है। देखने के लिए मेरे ऑर्डर खोलें।'),
    ('order.delivered', 'email', 'gu', 'ડિલિવર થયો', 'તમારો ઓર્ડર ડિલિવર થયેલો નોંધાયો છે. જોવા માટે મારા ઓર્ડર ખોલો.'),
    -- shipment.delivered
    ('shipment.delivered', 'sms', 'en', NULL, 'Your parcel was delivered. If anything is wrong, open My orders. - Krishalaya'),
    ('shipment.delivered', 'sms', 'hi', NULL, 'आपका पार्सल पहुँचा दिया गया है। कोई गड़बड़ हो तो मेरे ऑर्डर खोलें। - Krishalaya'),
    ('shipment.delivered', 'sms', 'gu', NULL, 'તમારું પાર્સલ પહોંચાડી દેવાયું છે. કંઈ ખોટું હોય તો મારા ઓર્ડર ખોલો. - Krishalaya'),
    ('shipment.delivered', 'email', 'en', 'Parcel delivered', 'Your parcel was delivered. If anything is wrong, open My orders.'),
    ('shipment.delivered', 'email', 'hi', 'पार्सल पहुँचा', 'आपका पार्सल पहुँचा दिया गया है। कोई गड़बड़ हो तो मेरे ऑर्डर खोलें।'),
    ('shipment.delivered', 'email', 'gu', 'પાર્સલ પહોંચ્યું', 'તમારું પાર્સલ પહોંચાડી દેવાયું છે. કંઈ ખોટું હોય તો મારા ઓર્ડર ખોલો.'),
    -- payout.credited (email already in its channels since 0068; it never had email words)
    ('payout.credited', 'sms', 'en', NULL, '{{amount}} has been sent to your bank account ending {{last4}}. It usually arrives within a few hours. - Krishalaya'),
    ('payout.credited', 'sms', 'hi', NULL, '{{amount}} आपके बैंक खाते (…{{last4}}) में भेज दिया गया है। आम तौर पर कुछ घंटों में पहुँच जाता है। - Krishalaya'),
    ('payout.credited', 'sms', 'gu', NULL, '{{amount}} તમારા બેંક ખાતા (…{{last4}}) માં મોકલી દીધા છે. સામાન્ય રીતે થોડા કલાકમાં પહોંચી જાય છે. - Krishalaya'),
    ('payout.credited', 'email', 'en', 'Money sent to your bank', '{{amount}} has been sent to your bank account ending {{last4}}. It usually arrives within a few hours.'),
    ('payout.credited', 'email', 'hi', 'आपके बैंक में पैसा भेजा गया', '{{amount}} आपके बैंक खाते (…{{last4}}) में भेज दिया गया है। आम तौर पर कुछ घंटों में पहुँच जाता है।'),
    ('payout.credited', 'email', 'gu', 'તમારી બેંકમાં પૈસા મોકલ્યા', '{{amount}} તમારા બેંક ખાતા (…{{last4}}) માં મોકલી દીધા છે. સામાન્ય રીતે થોડા કલાકમાં પહોંચી જાય છે.'),
    -- wage.paid had hi/gu SMS words and no English
    ('wage.paid', 'sms', 'en', NULL, '{{amount}} credited to your account. Work: {{task}}. Krishalaya')
  ) AS v(event_code, channel, lang, subject, body)
 WHERE EXISTS (SELECT 1 FROM notification_events e WHERE e.code = v.event_code)
   AND NOT EXISTS (SELECT 1 FROM notification_templates t
                    WHERE t.event_code = v.event_code AND t.channel = v.channel AND t.language_code = v.lang
                      AND t.tenant_id IS NULL AND t.deleted_at IS NULL);

-- Each gets its version 1, approved (platform-authored copy), needs_second_person by 0122's own rule; then the serving pointer.
INSERT INTO notification_template_versions (
  template_id, tenant_id, event_code, channel, language_code, version_no, subject, body,
  provider_template_ref, body_sha256, lifecycle, needs_second_person, approved_at, reason)
SELECT t.id, NULL, t.event_code, t.channel, t.language_code, 1, t.subject, t.body, t.provider_template_ref,
       encode(digest(t.body, 'sha256'), 'hex'), 'approved',
       (e.user_can_opt_out = false OR e.priority = 'critical'), now(),
       'PC-56 NOTIFY-1b (0252): SMS and email words for the money notices (founder D-3, survey F-3), platform-authored in en/hi/gu. The SMS rows carry no DLT template id yet: under MSG91 they are refused failed · no_template until the founder registers each one and an operator records it.'
  FROM notification_templates t
  JOIN notification_events e ON e.code = t.event_code
 WHERE t.tenant_id IS NULL AND t.serving_version_id IS NULL AND t.deleted_at IS NULL AND t.is_active
   AND t.channel IN ('sms', 'email')
   AND t.event_code IN ('payment.success', 'dispute.refunded', 'dispute.resolved', 'order.created', 'order.confirmed', 'order.delivered',
                        'shipment.delivered', 'payout.credited', 'wage.paid')
ON CONFLICT (template_id, version_no) DO NOTHING;

UPDATE notification_templates t
   SET serving_version_id = v.id
  FROM notification_template_versions v
 WHERE v.template_id = t.id AND v.version_no = 1 AND v.lifecycle = 'approved'
   AND t.tenant_id IS NULL AND t.serving_version_id IS NULL AND t.channel IN ('sms', 'email')
   AND t.event_code IN ('payment.success', 'dispute.refunded', 'dispute.resolved', 'order.created', 'order.confirmed', 'order.delivered',
                        'shipment.delivered', 'payout.credited', 'wage.paid');
