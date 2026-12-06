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
  // PC-56 KYC-1a · KYC refused by name
  'error.EKYC_NOT_OFFERED': 'Identity verification through a provider is not offered yet. Your cooperative can check your documents instead.',
  'error.EKYC_CONSENT_REQUIRED': 'Agree to the identity-check notice first. Nothing was sent.',
  'error.EKYC_DAILY_LIMIT': 'You can start identity verification 3 times a day. Please try again tomorrow.',
  'error.KYC_PRICE_UNSET': 'This check cannot run yet: its price has not been set. Nothing was sent.',
  // PC-56 FOLLOW-1b · a seller verb never lifts a platform hold or takes a lot out of a live auction (refused by name)
  'error.LISTING_HELD_BY_PLATFORM': 'This listing is on hold by the platform’s review team. Only they can release it. Nothing was changed.',
  'error.LISTING_IN_AUCTION': 'This listing is in an auction. Only the auction can put it back on sale. Nothing was changed.',
  // PC-56 FOLLOW-1a · a withdrawal to a bank account that has not passed its ₹1 check is refused by name
  'error.BANK_ACCOUNT_NOT_VERIFIED': 'This bank account has not passed its ₹1 check yet. No money was taken from your wallet.',
  'error.KYC_CAP_UNSET': 'This check cannot run yet: the daily limit has not been set. Nothing was sent.',
  'error.KYC_BUDGET_EXHAUSTED': 'This check cannot run again today. Please try tomorrow. Nothing was sent.',
  // PC-56 KYC-1b
  'error.EKYC_FLOW_RETIRED': 'Aadhaar is now checked only through DigiLocker. The app does not take your Aadhaar number or OTP.',
  'error.IDENTITY_CALLBACK_REFUSED': 'This identity-check message could not be accepted.',
  'error.GSTIN_CHECKSUM_INVALID': 'That GSTIN is not valid: its last character does not match. Please check it. Nothing was sent.',
  'error.BANK_NOT_VERIFIED': 'This bank account is not verified yet, so money cannot be sent to it.',
  'error.BANK_VALIDATION_REVIEW_REFUSED': 'This bank-name check cannot be decided by you. Another person must decide it, with a note.',
  'error.BANK_VALIDATION_NOT_FOUND': 'This bank account check was not found.',
  'error.BANK_VALIDATION_ILLEGAL_TRANSITION': 'This bank account check has already been decided.',
  'error.BANK_VALIDATION_VENDOR_FAILED': 'The bank account check could not be started right now. Please try again later.',
  'error.BANK_VAULT_REF_FROM_CLIENT': 'A payout account reference is created only by our server, never sent by the app. Nothing was saved.',
  'error.BANK_ACCOUNT_NEEDS_TOKENISE': 'Add a bank account with its account number and IFSC code.',
  'error.BANK_UPI_ID_INVALID': 'Enter a valid UPI ID.',
  'error.BUSINESS_KYC_REVIEW_REFUSED': 'You cannot review a business profile that is your own or that you submitted.',
  // PC-56 FOLLOW-15 R-1 · the run-batch submit, refused by name
  'error.RUN_BATCH_APPROVAL_OFF': 'Submitting payout runs for approval is switched off for your organisation. Nothing was changed.',
  'error.RUN_BATCH_NOT_OPEN': 'This payout run has already been submitted, or is no longer open. Nothing was changed.',
  'error.RUN_BATCH_NOT_A_RUN': 'Only a loan disbursement or co-op payout run can be submitted this way. Nothing was changed.',
  'error.RUN_BATCH_MAKER_NOT_MEMBER': 'Only a member of the organisation that owns this money can submit it. Nothing was changed.',
  'error.RUN_BATCH_CHECKER_NOT_MEMBER': 'Only a member of the organisation that owns this money can approve or reject it. Nothing was changed.',
  // DEV-27 (Q23, G0-4 founder ruling 2026-07-22): billing-document header badge — TS-002 §a "Documents"
  // row + DOC-000 §a/§b. Rendered alongside the tenant's own brand name, never in place of it.
  'doc.poweredByKrishalaya': 'Powered by Krishalaya',
};
export default en;
export type MessageKey = keyof typeof en;
