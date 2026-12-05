-- 0031 · PC-56 FOLLOW-2a (H-Q1, 0263) · the closing sentence of the seller notice a platform hold's RELEASE sends, by outcome, en / hi / gu.
-- admin-api's ListingModerationService reads `moderation.notice.release.<outcome>` in the notice's language (else the English row, else the
-- domain's English — admin-api moderation-queue/domain/listing-hold.ts RELEASE_NOTICE_FALLBACK_EN; a spec compares the two). Before this the
-- sentence was a literal in the service (Law 7; survey_follow2 §7 P4), and it said "live again" even when the listing had been paused.
-- IDEMPOTENT: PK (key, language_code), DO NOTHING.
INSERT INTO ui_messages (key, language_code, text) VALUES
 ('moderation.notice.release.live_again', 'en', 'Your listing is live again.'),
 ('moderation.notice.release.live_again', 'hi', 'आपकी लिस्टिंग फिर से लाइव है।'),
 ('moderation.notice.release.live_again', 'gu', 'તમારી લિસ્ટિંગ ફરીથી લાઇવ છે.'),
 ('moderation.notice.release.back_to_paused', 'en', 'Your listing is back to paused, as you left it. Publish it again when you are ready.'),
 ('moderation.notice.release.back_to_paused', 'hi', 'आपकी लिस्टिंग फिर से रुकी हुई है, जैसे आपने छोड़ी थी। जब आप तैयार हों, इसे फिर से प्रकाशित करें।'),
 ('moderation.notice.release.back_to_paused', 'gu', 'તમારી લિસ્ટિંગ ફરી થોભાવેલી છે, જેમ તમે છોડી હતી. તમે તૈયાર હો ત્યારે તેને ફરી પ્રકાશિત કરો.')
ON CONFLICT DO NOTHING;
