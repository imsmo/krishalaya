// core/i18n/locales/hi.ts · Hindi (Devanagari). Missing keys fall back to English.
const hi: Record<string, string> = {
  'sms.otp': 'Krishalaya कोड: {code} ({minutes} मिनट के लिए वैध)। किसी को न बताएं।',
  'sms.otp_slots': 'Krishalaya कोड: {code} — आपकी समिति के प्रस्तावित पिकअप समय का जवाब देने के लिए ({minutes} मिनट के लिए वैध)। किसी को न बताएं।',
  'sms.otp_handover': 'Krishalaya कोड: {code}। ड्रॉप पॉइंट पर पार्सल आपके हाथ में आने के बाद ही ड्राइवर को बताएं ({minutes} मिनट के लिए वैध)।',
  'sms.otp_collect': 'Krishalaya कोड: {code}। अपना पार्सल लेते समय ही ड्रॉप पॉइंट को बताएं ({minutes} मिनट के लिए वैध)।',
  'sms.otp_delivery': 'आपका Krishalaya डिलीवरी कोड {code} है। इसे केवल अपने दरवाज़े पर आए डिलीवरी साझेदार को ही बताएं।',
  'sms.otp_pickup': 'आपका Krishalaya पिकअप कोड {code} है। इसे केवल माल लेने आए ड्राइवर को ही बताएं।',
  'error.BAD_REQUEST': 'गलत अनुरोध',
  'error.VALIDATION_FAILED': 'कुछ जानकारी सही नहीं है। कृपया जाँचकर पुनः प्रयास करें।',
  'error.UNAUTHORIZED': 'जारी रखने के लिए कृपया साइन इन करें।',
  'error.FORBIDDEN': 'आपके पास यह करने की अनुमति नहीं है।',
  'error.NOT_FOUND': 'नहीं मिला।',
  'error.CONFLICT': 'यह वर्तमान स्थिति से टकराता है। कृपया रीफ़्रेश करके पुनः प्रयास करें।',
  'error.TOO_MANY_REQUESTS': 'बहुत अधिक प्रयास। कृपया थोड़ी देर बाद प्रयास करें।',
  'error.QUOTA_EXCEEDED': 'आपकी योजना की सीमा पूरी हो गई है।',
  'error.INTERNAL': 'कुछ गड़बड़ हो गई। कृपया पुनः प्रयास करें।',
  'error.OTP_INVALID': 'अमान्य या समाप्त कोड।',
  'error.REFRESH_INVALID': 'आपका सत्र समाप्त हो गया है। कृपया पुनः साइन इन करें।',
  'error.LISTING_NOT_FOUND': 'सूची नहीं मिली।',
  'error.NOTIFICATION_CANNOT_OPT_OUT': 'यह सूचना हमेशा चालू रहती है — यह आपके अपने पैसे, ऑर्डर या खाते के बारे में है।',
  'error.UNSUBSCRIBE_TOKEN_REFUSED': 'यह लिंक अब मान्य नहीं है। आप क्या प्राप्त करते हैं, यह बदलने के लिए अपनी सूचना सेटिंग खोलें।',
  'error.SENDER_FORM_REFUSED': 'यह प्रेषक पंजीकृत नहीं हो सका। विवरण जाँचें और फिर से प्रयास करें।',
  'error.SENDER_NOT_FOUND': 'यह प्रेषक नहीं मिला।',
  'error.SENDER_ACT_REFUSED': 'यह प्रेषक अभी बदला नहीं जा सकता।',
  // DEV-27 (Q23) billing-document header badge — brand name kept in Latin script, per sms.otp's own convention above.
  'doc.poweredByKrishalaya': 'Krishalaya द्वारा संचालित',
};
export default hi;
