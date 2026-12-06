-- ==================================================================================================================
-- MIGRATION 0280 — PC-56 FOLLOW-25 C-2 · NO NOTICE SAYS SOMETHING HAPPENED WHEN NOTHING DID (F17b-3).
-- (Brief `wave-reports/brief_follow25.md`; the survey is `build_follow25_notes.md` §0. Lead-applied as product owner under the founder's
-- 2026-12-06 delegation; his to confirm or reopen.)
--
-- WORDS ONLY. No money moves; no grant, no revoke, no column, no CHECK, no trigger, no function, no flag change. Both payout-batch
-- clocks stay dark (`payout_batch_expiry`, `payout_batch_stall_release`: OFF, asserted below).
--
-- THE DECISION (brief C-2):
--   * `payout.batch_expired` STILL goes out when an expired batch held 0 payouts — the batch itself expired, and that is news — and it
--     says the count truthfully. The 0274 copy read "Its {{payoutCount}} payouts are back in the queue, unpaid, and will go in the next
--     batch …", which for a count of 0 says "Its 0 payouts are back in the queue" (and for 1, "Its 1 payouts"). This file replaces the
--     body in en / hi / gu, push and in-app, with copy in which the count stands as a figure after a label:
--       "… so it has expired. Payouts it sent back to the queue: {{payoutCount}}. Any payout sent back is unpaid and will go in the next
--        batch that is prepared — which needs a second person's approval again."
--     True for 0, for 1 and for many. The subject ("Your payout batch expired") and the two variables are unchanged; no amount.
--   * `payout.batch_items_released` is NOT emitted for a count of 0 — code, not SQL: PayoutBatchStallReleaseService returns before its
--     outbox write when nothing was released (already so at HEAD; FOLLOW-25 pins it). Its copy is not touched here.
--
-- HOW (0122: a version's words are immutable): for each platform template of `payout.batch_expired` whose SERVING version carries the
-- 0274 words for its language, a NEW version (max + 1, approved, the same subject and provider ref, the new body and its sha256) is
-- written; the old serving version becomes `superseded`; the template's pointer and its `body` move to the new words. A template that
-- already carries other words (a later edit) is left alone — the self-check then refuses, by name, rather than guess.
-- On a database built from EMPTY the migrations run before the seeds, so there is no row yet and this file changes nothing: seed core/0007
-- carries the same new words (a unit spec pins the two copies identical).
--
-- Runner: db/scripts/migrate.js wraps this file in ONE transaction and records it in schema_migrations.
-- NEVER edit an applied migration — add a new numbered one. (0001–0279 are applied; nothing here edits them.)
--
-- REVERSAL (hand-run; the 0274 words come back):
--   UPDATE notification_templates t SET serving_version_id = v.id, body = v.body FROM notification_template_versions v
--    WHERE v.template_id = t.id AND v.lifecycle = 'superseded' AND t.event_code = 'payout.batch_expired' AND t.tenant_id IS NULL
--      AND v.version_no = (SELECT max(version_no) - 1 FROM notification_template_versions w WHERE w.template_id = t.id);
--   UPDATE notification_template_versions SET lifecycle = 'approved' WHERE id IN (SELECT serving_version_id FROM notification_templates
--    WHERE event_code = 'payout.batch_expired' AND tenant_id IS NULL);
--   UPDATE notification_template_versions SET lifecycle = 'superseded' WHERE event_code = 'payout.batch_expired' AND tenant_id IS NULL
--      AND reason LIKE 'PC-56 FOLLOW-25 C-2 (0280):%';
-- ==================================================================================================================

CREATE TEMP TABLE f25_expired_copy (language_code text PRIMARY KEY, old_body text NOT NULL, new_body text NOT NULL) ON COMMIT DROP;
INSERT INTO f25_expired_copy (language_code, old_body, new_body) VALUES
    ('en', 'Nobody approved the payout batch set to pay on {{executeOn}} before its cut-off, so it has expired. Its {{payoutCount}} payouts are back in the queue, unpaid, and will go in the next batch that is prepared — which needs a second person''s approval again.',
            'Nobody approved the payout batch set to pay on {{executeOn}} before its cut-off, so it has expired. Payouts it sent back to the queue: {{payoutCount}}. Any payout sent back is unpaid and will go in the next batch that is prepared — which needs a second person''s approval again.'),
    ('hi', '{{executeOn}} को भुगतान के लिए तय बैच को कट-ऑफ से पहले किसी ने मंज़ूरी नहीं दी, इसलिए यह समाप्त हो गया है। इसके {{payoutCount}} भुगतान बिना चुकाए कतार में वापस आ गए हैं और अगले तैयार किए गए बैच में जाएंगे — जिसे फिर से किसी दूसरे व्यक्ति की मंज़ूरी चाहिए।',
            '{{executeOn}} को भुगतान के लिए तय बैच को कट-ऑफ से पहले किसी ने मंज़ूरी नहीं दी, इसलिए यह समाप्त हो गया है। कतार में वापस भेजे गए भुगतान: {{payoutCount}}। वापस भेजा गया हर भुगतान बिना चुकाए है और अगले तैयार किए गए बैच में जाएगा — जिसे फिर से किसी दूसरे व्यक्ति की मंज़ूरी चाहिए।'),
    ('gu', '{{executeOn}} ના રોજ ચૂકવવા માટે નક્કી બેચને કટ-ઑફ પહેલાં કોઈએ મંજૂરી આપી નહીં, તેથી તે સમાપ્ત થયો છે. તેની {{payoutCount}} ચુકવણીઓ ચૂકવ્યા વગર કતારમાં પાછી આવી છે અને તૈયાર થનાર આગલા બેચમાં જશે — જેને ફરીથી બીજી વ્યક્તિની મંજૂરી જોઈએ.',
            '{{executeOn}} ના રોજ ચૂકવવા માટે નક્કી બેચને કટ-ઑફ પહેલાં કોઈએ મંજૂરી આપી નહીં, તેથી તે સમાપ્ત થયો છે. કતારમાં પાછી મોકલાયેલી ચુકવણીઓ: {{payoutCount}}. પાછી મોકલાયેલી દરેક ચુકવણી ચૂકવ્યા વગરની છે અને તૈયાર થનાર આગલા બેચમાં જશે — જેને ફરીથી બીજી વ્યક્તિની મંજૂરી જોઈએ.');

-- ------------------------------------------------------------------------------------------------------------------
-- 280.1  THE NEW WORDS — a new approved version for every platform template still serving the 0274 words
-- ------------------------------------------------------------------------------------------------------------------
INSERT INTO notification_template_versions (
  template_id, tenant_id, event_code, channel, language_code, version_no, subject, body,
  provider_template_ref, body_sha256, lifecycle, needs_second_person, approved_at, reason)
SELECT t.id, NULL, t.event_code, t.channel, t.language_code,
       (SELECT max(w.version_no) + 1 FROM notification_template_versions w WHERE w.template_id = t.id),
       v.subject, c.new_body, v.provider_template_ref, encode(digest(c.new_body, 'sha256'), 'hex'), 'approved',
       (e.user_can_opt_out = false OR e.priority = 'critical'), now(),
       'PC-56 FOLLOW-25 C-2 (0280): the expiry notice reads truthfully for any count, 0 included (F17b-3) — approved by the lead under the founder''s delegation, 2026-12-06.'
  FROM notification_templates t
  JOIN notification_template_versions v ON v.id = t.serving_version_id
  JOIN notification_events e ON e.code = t.event_code
  JOIN f25_expired_copy c ON c.language_code = t.language_code
 WHERE t.event_code = 'payout.batch_expired' AND t.tenant_id IS NULL AND t.deleted_at IS NULL
   AND v.body = c.old_body
ON CONFLICT (template_id, version_no) DO NOTHING;

-- 280.2  the old serving version is superseded, then the pointer and the template's own body move to the new words
UPDATE notification_template_versions old
   SET lifecycle = 'superseded'
  FROM notification_templates t, f25_expired_copy c
 WHERE old.id = t.serving_version_id AND t.event_code = 'payout.batch_expired' AND t.tenant_id IS NULL
   AND c.language_code = t.language_code AND old.body = c.old_body
   AND EXISTS (SELECT 1 FROM notification_template_versions n WHERE n.template_id = t.id AND n.reason LIKE 'PC-56 FOLLOW-25 C-2 (0280):%');

UPDATE notification_templates t
   SET serving_version_id = n.id, body = n.body
  FROM notification_template_versions n
 WHERE n.template_id = t.id AND n.reason LIKE 'PC-56 FOLLOW-25 C-2 (0280):%' AND n.lifecycle = 'approved'
   AND t.event_code = 'payout.batch_expired' AND t.tenant_id IS NULL;

-- ------------------------------------------------------------------------------------------------------------------
-- 280.3  SELF-CHECK
-- ------------------------------------------------------------------------------------------------------------------
DO $$
DECLARE
  n int; bad text; got text[];
BEGIN
  -- the new words themselves: the count is a figure after a label in every language, never "<count> payouts are back"
  SELECT string_agg(language_code, ',') INTO bad FROM f25_expired_copy
   WHERE new_body NOT LIKE '%: {{payoutCount}}%' OR old_body NOT LIKE '%{{payoutCount}}%'
      OR (SELECT array_agg(DISTINCT m[1] ORDER BY m[1]) FROM regexp_matches(new_body, '\{\{\s*([a-zA-Z]+)\s*\}\}', 'g') AS m)
         IS DISTINCT FROM ARRAY['executeOn', 'payoutCount']
      OR new_body ~* 'amount|₹|minor';
  IF bad IS NOT NULL THEN RAISE EXCEPTION '0280: the new payout.batch_expired copy is malformed for %', bad; END IF;
  IF EXISTS (SELECT 1 FROM f25_expired_copy WHERE replace(new_body, '{{payoutCount}}', '0') ~ '(Its|इसके|તેની) 0 ') THEN
    RAISE EXCEPTION '0280: the new payout.batch_expired copy still reads "<0> payouts are back" for a count of 0';
  END IF;

  -- every live platform template of the event (0 on a database built from EMPTY: the seed comes after) serves the new words
  SELECT count(*) INTO n FROM notification_templates WHERE event_code = 'payout.batch_expired' AND tenant_id IS NULL AND deleted_at IS NULL;
  IF n NOT IN (0, 6) THEN RAISE EXCEPTION '0280: payout.batch_expired has % platform templates — expected 0 (seed pending) or 6', n; END IF;
  SELECT array_agg(t.channel || '/' || t.language_code ORDER BY t.channel, t.language_code) INTO got
    FROM notification_templates t
    LEFT JOIN notification_template_versions v ON v.id = t.serving_version_id
    LEFT JOIN f25_expired_copy c ON c.language_code = t.language_code
   WHERE t.event_code = 'payout.batch_expired' AND t.tenant_id IS NULL AND t.deleted_at IS NULL
     AND (v.lifecycle = 'approved' AND v.body = c.new_body AND t.body = c.new_body
          AND v.body_sha256 = encode(digest(c.new_body, 'sha256'), 'hex')) IS NOT TRUE;
  IF got IS NOT NULL THEN
    RAISE EXCEPTION '0280: payout.batch_expired templates not serving the new approved words: %', got;
  END IF;
  IF EXISTS (SELECT 1 FROM notification_template_versions v JOIN f25_expired_copy c ON c.new_body = v.body
              WHERE v.event_code = 'payout.batch_expired' AND v.tenant_id IS NULL AND v.lifecycle = 'approved'
              GROUP BY v.template_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION '0280: a payout.batch_expired template holds the new words twice';
  END IF;

  -- the items-released notice is untouched here; both clocks stay dark
  IF NOT EXISTS (SELECT 1 FROM notification_events WHERE code = 'payout.batch_expired' AND priority = 'important') THEN
    RAISE EXCEPTION '0280: payout.batch_expired is not catalogued (0274)';
  END IF;
  IF EXISTS (SELECT 1 FROM feature_flags WHERE key IN ('payout_batch_expiry', 'payout_batch_stall_release') AND is_enabled) THEN
    RAISE EXCEPTION '0280: payout_batch_expiry / payout_batch_stall_release must stay OFF';
  END IF;
  IF (SELECT count(*) FROM feature_flags WHERE key IN ('payout_batch_expiry', 'payout_batch_stall_release')) <> 2 THEN
    RAISE EXCEPTION '0280: the payout-batch flags are not both present (0274, 0275)';
  END IF;
END;
$$;
