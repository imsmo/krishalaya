-- 0032 · PC-56 FOLLOW-3 G-6 · the closing sentence of the seller notice a platform HOLD and a REMOVE send, en / hi / gu.
-- admin-api's ListingModerationService reads `moderation.notice.hold.under_review` / `moderation.notice.remove.removed` in the notice's
-- language (else the English row, else the domain's English — admin-api moderation-queue/domain/listing-hold.ts HOLD_NOTICE_FALLBACK_EN /
-- REMOVE_NOTICE_FALLBACK_EN; a spec compares the two). Before this both were literals in the service (Law 7; FOLLOW-2a NOT DONE), the same
-- defect seed 0031 closed for the release. `{until}` is the hold's real deadline, filled in by the service.
-- IDEMPOTENT: PK (key, language_code), DO NOTHING.
INSERT INTO ui_messages (key, language_code, text) VALUES
 ('moderation.notice.hold.under_review', 'en', 'Your listing is under review until {until}.'),
 ('moderation.notice.hold.under_review', 'hi', 'आपकी लिस्टिंग {until} तक समीक्षा में है।'),
 ('moderation.notice.hold.under_review', 'gu', 'તમારી લિસ્ટિંગ {until} સુધી સમીક્ષા હેઠળ છે.'),
 ('moderation.notice.remove.removed', 'en', 'Your listing has been removed. You can appeal this decision.'),
 ('moderation.notice.remove.removed', 'hi', 'आपकी लिस्टिंग हटा दी गई है। आप इस निर्णय के विरुद्ध अपील कर सकते हैं।'),
 ('moderation.notice.remove.removed', 'gu', 'તમારી લિસ્ટિંગ દૂર કરવામાં આવી છે. તમે આ નિર્ણય સામે અપીલ કરી શકો છો.')
ON CONFLICT DO NOTHING;
