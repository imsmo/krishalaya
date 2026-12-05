// apps/mobile/src/app/(farmer)/kyc/aadhaar.tsx · screen 72 (Verify Aadhaar — eKYC start). Thin screen (guide §3):
// the Aadhaar-number entry + "why verify" benefits + a data-safety note, then "Send OTP" → the REAL eKYC start
// (startAadhaarEkyc → session id, idempotent Law 3). The RAW Aadhaar is held ONLY in component state and sent ONLY
// to start(); it is NEVER logged/cached/persisted, and the server returns a MASKED id (§4/DPDP). FLAG_SECURE (KYC
// surface). Behind the `kyc` flag AND the `kyc_ekyc` flag (PC-56 KYC-1a, OFF): while `kyc_ekyc` is OFF the screen says plainly that
// Aadhaar verification is not available yet and collects nothing. When ON, the person must first agree to the KYC consent notice
// (purpose `kyc_identity_verification`, recorded server-side) — the server refuses a start without it (EKYC_CONSENT_REQUIRED) and
// matches the name ON FILE (the app sends none). Degrade-never-die: inline validation + friendly error; a designed "OTP sent"
// confirmation state (the OTP-entry step is screen 73). Client-side Verhoeff check is UX-only — the server + UIDAI
// are the authority (a patched APK can't self-verify).
//
// §13: every label here is fixed UI chrome (headings, the "why verify" benefits, the consent notice, the safety note). PC-56 KYC-1a
// replaced the false sentences (no "UIDAI XML API", no "RBI-compliant", no ₹2,000/₹50,000 wallet limits, no PM-KISAN
// auto-eligibility, no buyer-facing badge — none of those existed) — none of it is per-user data, so it lives in i18n, not the DB. The only dynamic value is the
// masked Aadhaar the SERVER echoes back after start() (never fabricated locally).
import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView } from 'react-native';
import { useRouter } from 'expo-router';
import { Button, Card, EmptyState, Input, ScreenScaffold, Toggle, color, font, space, radius } from '@krishalaya/ui-native';
import { useTranslation } from '../../../core/i18n/useTranslation';
import { useFlag } from '../../../core/flags/useFlag';
import { useSecureScreen } from '../../../core/security/screen-guard';
import { startAadhaarEkyc, KYC_CONSENT_PURPOSE, DIGILOCKER_IN_APP_BUILT } from '../../../features/kyc/kyc.api';
import { setConsent } from '../../../features/system/system.api';
import { ekycErrorKey } from '../../../features/kyc/ekyc-refusal';
import { normalizeAadhaar, formatAadhaar, isAadhaarComplete, isValidAadhaar, maskAadhaar } from '../../../features/kyc/aadhaar';

const BENEFITS = ['payout', 'land'] as const;


export default function VerifyAadhaar() {
  useSecureScreen();
  const { t } = useTranslation();
  const router = useRouter();
  const enabled = useFlag('kyc');
  const offered = useFlag('kyc_ekyc');
  const [agreed, setAgreed] = useState(false);
  const [digits, setDigits] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  if (!enabled) return <ScreenScaffold title={t('kycAadhaar.title')}><EmptyState title={t('kyc.unavailable')} /></ScreenScaffold>;
  // PC-56 KYC-1a (E-1): eKYC not offered — say so, collect nothing.
  // PC-56 KYC-1b (D-6): the typed-number + OTP flow is retired server-side (EKYC_FLOW_RETIRED); the DigiLocker hand-off is K1-B21 —
  // until it is built the screen says "not offered" even with the flag ON, and collects nothing.
  if (!offered || !DIGILOCKER_IN_APP_BUILT) return <ScreenScaffold title={t('kycAadhaar.title')}><EmptyState title={t('kycAadhaar.notOffered.title')} message={t('kycAadhaar.notOffered.body')} /></ScreenScaffold>;

  const complete = isAadhaarComplete(digits);

  const onSend = async () => {
    if (!isValidAadhaar(digits)) { setError(t('kycAadhaar.invalid')); return; }
    if (!agreed) { setError(t('kycAadhaar.consent.required')); return; }
    setBusy(true); setError(undefined);
    try {
      // E-3: the consent is recorded server-side BEFORE the number leaves the phone; a failed grant stops here.
      const c = await setConsent(KYC_CONSENT_PURPOSE, true);
      if (!c.ok) { setError(t('kycAadhaar.failed')); return; }
      const masked = maskAadhaar(digits); // derive the mask BEFORE we clear the raw value
      const res = await startAadhaarEkyc(); // KYC-1b: the number never leaves the phone (DigiLocker-shaped start)
      setDigits(''); // clear the raw number from state as soon as it's handed off (§4)
      // On to the OTP step (screen 73). We forward only the session id + a MASKED reference — never the raw number.
      router.push({ pathname: '/(farmer)/kyc/verify-otp', params: { sessionId: res.id, masked } });
    } catch (e) {
      setError(t(ekycErrorKey(e)));
    } finally { setBusy(false); }
  };

  const footer = (
    <View style={styles.footer}>
      <Button title={t('kycAadhaar.skip')} variant="ghost" onPress={() => router.back()} />
      <View style={{ flex: 1 }}>
        <Button title={t('kycAadhaar.sendOtp')} onPress={onSend} loading={busy} disabled={!complete || !agreed || busy} fullWidth />
      </View>
    </View>
  );

  return (
    <ScreenScaffold title={t('kycAadhaar.title')} scroll={false} footer={footer}>
      <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: space[4] }}>
        <Text style={styles.heading}>{t('kycAadhaar.heading')}</Text>
        <Text style={styles.headingVern}>{t('kycAadhaar.headingVern')}</Text>
        <Text style={styles.subtitle}>{t('kycAadhaar.subtitleTrue')}</Text>

        <View style={styles.field}>
          <Input
            label={t('kycAadhaar.numberLabel')}
            value={formatAadhaar(digits)}
            onChangeText={(v) => { setDigits(normalizeAadhaar(v)); if (error) setError(undefined); }}
            keyboardType="number-pad"
            maxLength={14}
            placeholder="1234 5678 9012"
            error={error}
          />
          <Text style={styles.helper}>{t('kycAadhaar.otpHint')}</Text>
        </View>

        {/* Why verify? */}
        <Text style={styles.section}>{t('kycAadhaar.whyTitle')}</Text>
        <Card>
          {BENEFITS.map((b, i) => (
            <View key={b} style={[styles.benefit, i > 0 && styles.benefitDivider]}>
              <Text style={styles.benefitIcon}>{t(`kycAadhaar.benefit.${b}.icon`)}</Text>
              <View style={{ flex: 1 }}>
                <Text style={styles.benefitTitle}>{t(`kycAadhaar.benefit.${b}.title`)}</Text>
                <Text style={styles.benefitDesc}>{t(`kycAadhaar.benefit.${b}.desc`)}</Text>
              </View>
            </View>
          ))}
        </Card>

        {/* Data-safety note */}
        <View style={styles.safe}>
          <Text style={styles.safeTitle}>{t('kycAadhaar.safeTitle')}</Text>
          <Text style={styles.safeBody}>{t('kycAadhaar.safeBodyTrue')}</Text>
        </View>

        {/* E-3 · the KYC consent notice (DRAFT wording, lawyer-owed) — agreed BEFORE the number is sent */}
        <Card>
          <Text style={styles.benefitDesc}>{t('kycAadhaar.consent.notice')}</Text>
          <Toggle label={t('kycAadhaar.consent.agree')} value={agreed} onValueChange={(v) => { setAgreed(v); if (error) setError(undefined); }} />
        </Card>
      </ScrollView>
    </ScreenScaffold>
  );
}

const styles = StyleSheet.create({
  heading: { fontFamily: font.display, fontSize: font.size.xl, fontWeight: font.weight.bold, color: color.ink900, marginTop: space[2] },
  headingVern: { fontFamily: font.body, fontSize: font.size.md, fontWeight: font.weight.semibold, color: color.primary700, marginTop: 2 },
  subtitle: { fontFamily: font.body, fontSize: font.size.sm, color: color.ink600, marginTop: space[2], lineHeight: font.size.sm * 1.5 },
  field: { marginTop: space[4] },
  helper: { fontFamily: font.body, fontSize: font.size.xs, color: color.ink500, marginTop: space[1] },
  section: { fontFamily: font.body, fontSize: font.size.xs, color: color.ink500, fontWeight: font.weight.bold, textTransform: 'uppercase', letterSpacing: 0.5, marginTop: space[5], marginBottom: space[2] },
  benefit: { flexDirection: 'row', alignItems: 'flex-start', gap: space[3], paddingVertical: space[3] },
  benefitDivider: { borderTopWidth: 1, borderTopColor: color.ink100 },
  benefitIcon: { fontSize: font.size.xl },
  benefitTitle: { fontFamily: font.body, fontSize: font.size.md, fontWeight: font.weight.semibold, color: color.ink800 },
  benefitDesc: { fontFamily: font.body, fontSize: font.size.sm, color: color.ink500, marginTop: 2, lineHeight: font.size.sm * 1.4 },
  safe: { marginTop: space[4], padding: space[3], borderRadius: radius.md, backgroundColor: color.successLight },
  safeTitle: { fontFamily: font.body, fontSize: font.size.sm, fontWeight: font.weight.bold, color: color.successDark },
  safeBody: { fontFamily: font.body, fontSize: font.size.xs, color: color.successDark, marginTop: space[1], lineHeight: font.size.xs * 1.5 },
  footer: { flexDirection: 'row', gap: space[3], alignItems: 'center' },
});
