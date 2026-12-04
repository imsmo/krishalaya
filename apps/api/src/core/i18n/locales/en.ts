// core/i18n/locales/en.ts · source-of-truth English strings (keys, never literals — Law 7).
const en = {
  'sms.otp': 'Krishalaya code: {code} (valid {minutes} min). Do not share.',
  'sms.otp_slots': 'Krishalaya code: {code} to answer the pickup windows your cooperative proposed (valid {minutes} min). Do not share.',
  'sms.otp_handover': 'Krishalaya code: {code}. Read it to the driver ONLY once the parcel is in your hands at the drop point (valid {minutes} min).',
  'sms.otp_collect': 'Krishalaya code: {code}. Read it to the drop point ONLY when you collect your parcel (valid {minutes} min).',
  'sms.otp_delivery': 'Your Krishalaya delivery code is {code}. Share it only with the rider at your door.',
  'sms.otp_pickup': 'Your Krishalaya pickup code is {code}. Share it only with the driver who collects your goods.',
  'error.BAD_REQUEST': 'Bad request',
  'error.VALIDATION_FAILED': 'Some details are not valid. Please check and try again.',
  'error.UNAUTHORIZED': 'Please sign in to continue.',
  'error.FORBIDDEN': 'You do not have permission to do this.',
  'error.NOT_FOUND': 'Not found.',
  'error.CONFLICT': 'This conflicts with the current state. Please refresh and retry.',
  'error.TOO_MANY_REQUESTS': 'Too many attempts. Please wait a little and try again.',
  'error.QUOTA_EXCEEDED': 'Your plan limit has been reached.',
  'error.INTERNAL': 'Something went wrong. Please try again.',
  'error.OTP_INVALID': 'Invalid or expired code.',
  'error.REFRESH_INVALID': 'Your session has expired. Please sign in again.',
  'error.LISTING_NOT_FOUND': 'Listing not found.',
  'error.NOTIFICATION_CANNOT_OPT_OUT': 'This notice is always on — it is about your own money, orders or account.',
  'error.UNSUBSCRIBE_TOKEN_REFUSED': 'This link is not valid any more. Open your notification settings to change what you receive.',
  'error.SENDER_FORM_REFUSED': 'This sender could not be registered. Check the details and try again.',
  'error.SENDER_NOT_FOUND': 'This sender was not found.',
  'error.SENDER_ACT_REFUSED': 'This sender cannot be changed now.',
  // DEV-27 (Q23, G0-4 founder ruling 2026-07-22): billing-document header badge — TS-002 §a "Documents"
  // row + DOC-000 §a/§b. Rendered alongside the tenant's own brand name, never in place of it.
  'doc.poweredByKrishalaya': 'Powered by Krishalaya',
};
export default en;
export type MessageKey = keyof typeof en;
