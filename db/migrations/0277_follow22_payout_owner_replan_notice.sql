-- ==================================================================================================================
-- MIGRATION 0277 — PC-56 FOLLOW-22 N-1 · A FAILED LOAN OR CO-OP PAYOUT REACHES ITS OWNER (F21-4).
-- (Brief `wave-reports/brief_follow22.md`; the survey is `build_follow22_notes.md` §0. Lead-applied as product owner under the founder's
-- 2026-12-06 delegation; his to confirm or reopen.)
--
-- **MONEY-ADJACENT — LAW 9, ON THE FOUNDER'S LIST (the lead signs).** Words only. No money moves; no grant, no revoke, no column, no CHECK,
-- no trigger, no function, no flag. Since FOLLOW-21 a loan disbursement or co-op payout that could not be completed posts NO wallet leg and
-- writes the outbox event `payments.payout_owner_replan` — which reached nobody (F21-4). This file gives that event its words:
--   277.1  the catalogue row `payout.owner_replan` (important, push + in-app, opt-out allowed — the FOLLOW-17b / FOLLOW-18 payout notices'
--          shape);
--   277.2  push + in-app × en / hi / gu copy (platform-authored, tenant_id NULL). It says a payout to a payee could not be completed, that
--          no money left the account for it, and that it must be planned again. NO amount (nothing that needs a currency format), NO bank
--          detail, NO payee name: the existing payout notices name no payee, so neither does this one ("a payee"). No variables;
--   277.3  each template's version 1 (approved) and its serving pointer — the shape of seed core/0007's TENANT-6c-2 backfill, so the copy is
--          servable on a database that is migrated and not re-seeded (0122's send-time gate INNER JOINs the serving version);
--   277.4  SELF-CHECK.
-- Seed core/0007 carries the SAME catalogue row and the SAME six rows (ON CONFLICT DO NOTHING, above its version backfill), so a database
-- built from the seeds alone has them too; a unit spec pins the two copies byte-identical.
--
-- WHO IS TOLD (code, not SQL here): the notification map routes `payments.payout_owner_replan` to `payout.owner_replan` with recipient key
-- `recipientUserIds`, ONLY when the payload's owner is `tenant_lending_desk` or `coop_admin`. The settling transaction resolves the people
-- as kv_app under RLS (no kv_relay grant): a loan → the tenant's live holders of `payout.approve`; a co-op run → its live `tenant_admin`s.
-- An unidentified payout notifies no tenant member; platform ops get the FOLLOW-19 audit signal (`payout.owner_replan_escalated`).
--
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0276 are applied; nothing here edits them.)
--
-- REVERSAL (hand-run; the event would then be recorded `no_template` and send nothing, as before this file):
--   UPDATE notification_templates SET serving_version_id = NULL WHERE event_code = 'payout.owner_replan' AND tenant_id IS NULL;
--   DELETE FROM notification_template_versions WHERE event_code = 'payout.owner_replan' AND tenant_id IS NULL;
--   DELETE FROM notification_templates WHERE event_code = 'payout.owner_replan' AND tenant_id IS NULL;
--   (the notification_events row may stay: an event nobody routes sends nothing)
-- ==================================================================================================================

-- ------------------------------------------------------------------------------------------------------------------
-- 277.1  THE NOTICE — catalogue
-- ------------------------------------------------------------------------------------------------------------------
INSERT INTO notification_events (code, default_name, priority, default_channels, user_can_opt_out, batchable) VALUES
  ('payout.owner_replan', 'A payout could not be completed and must be planned again', 'important', '["push","inapp"]', true, false)
ON CONFLICT (code) DO NOTHING;

-- ------------------------------------------------------------------------------------------------------------------
-- 277.2  THE WORDS — push + in-app × en / hi / gu (identical to seed core/0007's rows)
-- ------------------------------------------------------------------------------------------------------------------
INSERT INTO notification_templates (event_code, channel, language_code, tenant_id, subject, body, provider_template_ref, is_active) VALUES
 ('payout.owner_replan','push','en',NULL,'A payout was not completed','A payout to a payee could not be completed. No money has left your account for it. It needs to be planned again.',NULL,true),
 ('payout.owner_replan','push','hi',NULL,'एक भुगतान पूरा नहीं हुआ','एक प्राप्तकर्ता को भेजा गया भुगतान पूरा नहीं हो सका। इसके लिए आपके खाते से कोई पैसा नहीं गया है। इसकी योजना फिर से बनानी होगी।',NULL,true),
 ('payout.owner_replan','push','gu',NULL,'એક ચુકવણી પૂર્ણ થઈ નહીં','એક પ્રાપ્તકર્તાને મોકલેલી ચુકવણી પૂર્ણ થઈ શકી નહીં. તેના માટે તમારા ખાતામાંથી કોઈ પૈસા ગયા નથી. તેનું આયોજન ફરીથી કરવું પડશે.',NULL,true),
 ('payout.owner_replan','inapp','en',NULL,'A payout was not completed','A payout to a payee could not be completed. No money has left your account for it. It needs to be planned again.',NULL,true),
 ('payout.owner_replan','inapp','hi',NULL,'एक भुगतान पूरा नहीं हुआ','एक प्राप्तकर्ता को भेजा गया भुगतान पूरा नहीं हो सका। इसके लिए आपके खाते से कोई पैसा नहीं गया है। इसकी योजना फिर से बनानी होगी।',NULL,true),
 ('payout.owner_replan','inapp','gu',NULL,'એક ચુકવણી પૂર્ણ થઈ નહીં','એક પ્રાપ્તકર્તાને મોકલેલી ચુકવણી પૂર્ણ થઈ શકી નહીં. તેના માટે તમારા ખાતામાંથી કોઈ પૈસા ગયા નથી. તેનું આયોજન ફરીથી કરવું પડશે.',NULL,true)
ON CONFLICT DO NOTHING;

-- ------------------------------------------------------------------------------------------------------------------
-- 277.3  SERVABLE — version 1 (approved) + the serving pointer, for these six rows only (seed core/0007's backfill shape)
-- ------------------------------------------------------------------------------------------------------------------
INSERT INTO notification_template_versions (
  template_id, tenant_id, event_code, channel, language_code, version_no, subject, body,
  provider_template_ref, body_sha256, lifecycle, needs_second_person, approved_at, reason)
SELECT t.id, NULL, t.event_code, t.channel, t.language_code, 1, t.subject, t.body, t.provider_template_ref,
       encode(digest(t.body, 'sha256'), 'hex'), 'approved', (e.user_can_opt_out = false OR e.priority = 'critical'), now(),
       'PC-56 FOLLOW-22 N-1 (0277): platform copy for payout.owner_replan, servable on a migrated database.'
  FROM notification_templates t
  JOIN notification_events e ON e.code = t.event_code
 WHERE t.event_code = 'payout.owner_replan' AND t.tenant_id IS NULL AND t.serving_version_id IS NULL AND t.deleted_at IS NULL AND t.is_active
ON CONFLICT (template_id, version_no) DO NOTHING;

UPDATE notification_templates t
   SET serving_version_id = v.id
  FROM notification_template_versions v
 WHERE v.template_id = t.id AND v.version_no = 1 AND v.lifecycle = 'approved'
   AND t.event_code = 'payout.owner_replan' AND t.tenant_id IS NULL AND t.serving_version_id IS NULL;

-- ------------------------------------------------------------------------------------------------------------------
-- 277.4  SELF-CHECK — catalogued; exactly push + in-app × en / gu / hi, each active with an APPROVED serving version; no amount variable
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE
  got text[];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM notification_events WHERE code = 'payout.owner_replan' AND priority = 'important') THEN
    RAISE EXCEPTION '0277: payout.owner_replan is not catalogued (important)';
  END IF;
  SELECT array_agg(t.channel || '/' || t.language_code ORDER BY t.channel, t.language_code) INTO got
    FROM notification_templates t
    JOIN notification_template_versions v ON v.id = t.serving_version_id AND v.lifecycle = 'approved'
   WHERE t.event_code = 'payout.owner_replan' AND t.tenant_id IS NULL AND t.deleted_at IS NULL AND t.is_active;
  IF got IS DISTINCT FROM ARRAY['inapp/en', 'inapp/gu', 'inapp/hi', 'push/en', 'push/gu', 'push/hi'] THEN
    RAISE EXCEPTION '0277: payout.owner_replan servable templates are % — expected push + in-app × en / gu / hi', got;
  END IF;
  IF EXISTS (SELECT 1 FROM notification_templates WHERE event_code = 'payout.owner_replan' AND body ~ '\{\{') THEN
    RAISE EXCEPTION '0277: payout.owner_replan copy must carry no variable (no amount, no bank detail, no payee name)';
  END IF;
END $$;
