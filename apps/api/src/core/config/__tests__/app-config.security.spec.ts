// core/config/__tests__/app-config.security.spec.ts
// Proves assertProductionSecurity FAILS CLOSED: a secure prod env boots; any weak/dev/misconfigured value
// is reported (and crashes the constructor in production). These are the regression tests for P0-2.
import { randomBytes } from 'crypto';
import { AppConfig } from '../app-config';
import { validateEnv, Env } from '../env.validation';

// A fully-secure production env (all the things assertProductionSecurity checks, set correctly).
const SECURE_RAW: Record<string, string> = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://kv_app:Str0ng-Db-Passw0rd-9x@db.cluster.ap-south-1.rds.amazonaws.com:5432/krishalaya',
  JWT_ACCESS_SECRET: 'Zx9Qw7Vb3Nm2Kp5Lr8Td1Gh4Js6Fd0Ay2Bc7Xe', // 39 chars, no dev pattern
  JWT_REFRESH_SECRET: 'Rt4Yh8Uj2Ik6Ol0Pa5Sd9Fg3Hj7Kl1Zx5Cv9Bn', // distinct
  AUTH_HASH_PEPPER: 'Pa5Sd9Fg3Hj7Kl1Zx5Cv9BnMq2Wr6Et8Yu4Io0', // 39 chars
  AUTH_EXPOSE_OTP: 'false',
  // PC-56 STORE-1a · A1: the storefront server's client-IP signing secret (required in production).
  STOREFRONT_CALLER_SECRET: 'Sf7Kc2Lr9Qp4Wm8Xn1Bv6Hj3Td5Gy0Ze2Ua7Io',
  REDIS_URL: 'rediss://:tok3nXyz@redis.cluster.ap-south-1.cache.amazonaws.com:6379',
  S3_MEDIA_BUCKET: 'krishalaya-prod-media-123456789012',
  RAZORPAY_KEY_ID: 'rzp_live_abc123',
  RAZORPAY_WEBHOOK_SECRET: 'whsec_live_strong_secret_abcdef0123456789',
  SMS_PROVIDER: 'msg91',
  MSG91_AUTH_KEY: 'msg91-live-auth-key',
  MSG91_OTP_TEMPLATE_ID: '64a1b2c3template',
  MSG91_SENDER_ID: 'KRSHVR',
  MSG91_TEMPLATE_ID_PARCEL_DELIVERY: '64a1b2c3delivery',   // PC-56 NOTIFY-1a: the delivery-code DLT template (logistics can be ON)
  MSG91_DLR_WEBHOOK_SECRET: 'dlr-secret-0123456789abcdef0123456789abcdef',   // PC-56 NOTIFY-1b: authenticates MSG91's delivery reports
  EKYC_PROVIDER_KIND: 'none',                       // PC-56 KYC-1a: production boots honestly with NO provider (no URL, no key); sandbox forbidden
  MEDIA_SCAN_SECRET: 'media-scan-hmac-strong-secret-0123456789',  // P0-13: AV scan-result webhook HMAC
  BANK_VAULT_KIND: 'razorpayx',                                    // P1-16-C: real tokeniser required in prod (sandbox forbidden)
  RAZORPAYX_KEY_ID: 'rzp_live_x_abc123',
  RAZORPAYX_KEY_SECRET: 'rzpx_live_strong_secret_abcdef0123456789', // 40 chars, passes weak16
  RAZORPAYX_WEBHOOK_SECRET: 'rzpx_whsec_live_strong_abcdef0123456789', // verifies payout webhooks (strong)
  RAZORPAYX_ACCOUNT_NUMBER: '0000000000111122',                    // PC-56 KYC-1b (E-6): the platform's SOURCE account (synthetic)
  // KV-BL-063: the outbox relay timer's dedicated connection — MUST be kv_relay (BYPASSRLS), distinct
  // from the app's own kv_app DATABASE_URL above.
  RELAY_DATABASE_URL: 'postgresql://kv_relay:Str0ng-Relay-Passw0rd-7z@db.cluster.ap-south-1.rds.amazonaws.com:5432/krishalaya',
  // ZAP-hardening: the 4 Next.js web apps' origins allowed to read cross-origin responses (CORS).
  WEB_ORIGINS: 'https://sell.krishalaya.com,https://admin.krishalaya.com,https://krishalaya.com,https://partners.krishalaya.com',
};

// The same env with every secret (and every connection-URL password) replaced by a value generated NOW — never
// committed anywhere, so the published-secret check (SEC-7) has nothing to match.
const freshSecrets = (raw: Record<string, string>): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (/SECRET|PEPPER|_KEY$/.test(k)) out[k] = `${v.slice(0, 6)}${randomBytes(24).toString('hex')}`;
    else out[k] = v.replace(/^([a-z]+:\/\/[^:/@]*:)[^@]+@/, (_m, head: string) => `${head}${randomBytes(18).toString('hex')}@`);
  }
  return out;
};

const envWith = (overrides: Record<string, string | undefined>): Env => {
  const raw = { ...SECURE_RAW };
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete raw[k];
    else raw[k] = v;
  }
  return validateEnv(raw);
};

describe('AppConfig.collectProductionProblems (fail-closed)', () => {
  it('a fully-secure production env has ZERO problems', () => {
    expect(AppConfig.collectProductionProblems(envWith({}))).toEqual([]);
  });

  it('constructor boots on a secure prod env, throws on an insecure one', () => {
    expect(() => new AppConfig(freshSecrets(SECURE_RAW))).not.toThrow();
    expect(() => new AppConfig({ ...freshSecrets(SECURE_RAW), JWT_ACCESS_SECRET: 'dev-secret-change-me' })).toThrow(/insecure production config/i);
  });

  // PC-56 SEC-7: SECURE_RAW's values are strong-LOOKING but committed to a public repository, so they are known to
  // everyone. The constructor refuses each of them by name — and nothing else about the env is wrong.
  it('constructor refuses secrets that were committed to the public repository (SEC-7)', () => {
    let msg = '';
    try { new AppConfig(SECURE_RAW); } catch (e) { msg = (e as Error).message; }
    for (const name of ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET', 'AUTH_HASH_PEPPER', 'STOREFRONT_CALLER_SECRET', 'DATABASE_URL', 'RELAY_DATABASE_URL']) {
      expect(msg).toContain(`${name} uses a value that was committed to the public repository`);
    }
    // One published value is enough to refuse boot.
    expect(() => new AppConfig({ ...freshSecrets(SECURE_RAW), AUTH_HASH_PEPPER: SECURE_RAW.AUTH_HASH_PEPPER })).toThrow(/AUTH_HASH_PEPPER uses a value that was committed/);
  });

  it.each([
    ['weak JWT access secret', { JWT_ACCESS_SECRET: 'dev-secret-change-me-32-characters' }, /JWT_ACCESS_SECRET/],
    ['access === refresh', { JWT_REFRESH_SECRET: SECURE_RAW.JWT_ACCESS_SECRET }, /must differ/],
    ['OTP exposure on', { AUTH_EXPOSE_OTP: 'true' }, /AUTH_EXPOSE_OTP/],
    ['storefront caller secret missing (STORE-1a)', { STOREFRONT_CALLER_SECRET: undefined }, /STOREFRONT_CALLER_SECRET/],
    ['storefront caller secret dev-shaped (STORE-1a)', { STOREFRONT_CALLER_SECRET: 'dev-storefront-caller-secret-0123456789' }, /STOREFRONT_CALLER_SECRET/],
    ['storefront caller secret reuses an auth secret (STORE-1a)', { STOREFRONT_CALLER_SECRET: SECURE_RAW.AUTH_HASH_PEPPER }, /must differ from every auth secret/],
    ['DB on localhost', { DATABASE_URL: 'postgresql://kv_app:Str0ng-Db-Passw0rd-9x@localhost:5432/krishalaya' }, /localhost/],
    ['DB as superuser', { DATABASE_URL: 'postgresql://postgres:Str0ng-Db-Passw0rd-9x@db.rds.amazonaws.com:5432/k' }, /least-privilege/],
    ['DB dev password', { DATABASE_URL: 'postgresql://kv_app:dev@db.rds.amazonaws.com:5432/krishalaya' }, /strong, non-default password/],
    ['DB sslmode=disable', { DATABASE_URL: 'postgresql://kv_app:Str0ng-Db-Passw0rd-9x@db.rds.amazonaws.com:5432/k?sslmode=disable' }, /TLS/],
    ['Redis missing', { REDIS_URL: undefined }, /REDIS_URL must be set/],
    ['Redis non-TLS', { REDIS_URL: 'redis://redis.cache.amazonaws.com:6379' }, /TLS \(rediss/],
    ['Redis localhost', { REDIS_URL: 'rediss://localhost:6379' }, /localhost/],
    ['S3 bucket missing', { S3_MEDIA_BUCKET: undefined }, /S3_MEDIA_BUCKET/],
    ['S3 static key present', { S3_ACCESS_KEY_ID: 'AKIAIOSFODNN7EXAMPLE' }, /static keys must be EMPTY/],
    ['S3 MinIO endpoint', { S3_ENDPOINT: 'http://minio:9000' }, /S3_ENDPOINT must be empty/],
    ['OpenSearch http', { OPENSEARCH_URL: 'http://search.local:9200' }, /https/],
    ['OpenSearch no auth', { OPENSEARCH_URL: 'https://search.es.amazonaws.com' }, /USERNAME\/PASSWORD/],
    ['payments not configured', { RAZORPAY_KEY_ID: undefined }, /RAZORPAY_KEY_ID must be set/],
    ['payments weak webhook secret', { RAZORPAY_WEBHOOK_SECRET: 'sandbox-secret' }, /RAZORPAY_WEBHOOK_SECRET/],
    ['notify gateway without secret', { NOTIFY_GATEWAY_URL: 'https://notify.example.com', NOTIFY_WEBHOOK_SECRET: undefined }, /NOTIFY_WEBHOOK_SECRET/],
    ['masking provider without secret', { MASKING_PROVIDER_URL: 'https://mask.example.com', MASKING_WEBHOOK_SECRET: undefined }, /MASKING_WEBHOOK_SECRET/],
    ['SMS provider noop in prod', { SMS_PROVIDER: 'noop' }, /SMS_PROVIDER must be/],
    ['MSG91 without template', { SMS_PROVIDER: 'msg91', MSG91_OTP_TEMPLATE_ID: undefined }, /MSG91_/],
    ['MSG91 without the delivery-code template (NOTIFY-1a, D-5)', { MSG91_TEMPLATE_ID_PARCEL_DELIVERY: undefined }, /MSG91_TEMPLATE_ID_PARCEL_DELIVERY/],
    ['MSG91 with a placeholder delivery-code template (NOTIFY-1a, D-5)', { MSG91_TEMPLATE_ID_PARCEL_DELIVERY: 'placeholder-register-on-dlt' }, /MSG91_TEMPLATE_ID_PARCEL_DELIVERY/],
    // PC-56 NOTIFY-1b (E-9): the DLR secret, and SES in production — IRSA only, a configuration set, the SNS topic, no endpoint override
    ['MSG91 without a DLR webhook secret (NOTIFY-1b)', { MSG91_DLR_WEBHOOK_SECRET: undefined }, /MSG91_DLR_WEBHOOK_SECRET/],
    ['MSG91 with a weak DLR webhook secret (NOTIFY-1b)', { MSG91_DLR_WEBHOOK_SECRET: 'short' }, /MSG91_DLR_WEBHOOK_SECRET/],
    ['SES without a from address (NOTIFY-1b)', { EMAIL_PROVIDER: 'ses', SES_CONFIGURATION_SET: 'kv-notify', SES_EVENTS_TOPIC_ARN: 'arn:aws:sns:ap-south-1:000000000000:kv-ses' }, /SES_FROM_ADDRESS/],
    ['SES without a configuration set (NOTIFY-1b)', { EMAIL_PROVIDER: 'ses', SES_FROM_ADDRESS: 'notify@mail.example.invalid', SES_EVENTS_TOPIC_ARN: 'arn:aws:sns:ap-south-1:000000000000:kv-ses' }, /SES_CONFIGURATION_SET/],
    ['SES without the SNS events topic (NOTIFY-1b)', { EMAIL_PROVIDER: 'ses', SES_FROM_ADDRESS: 'notify@mail.example.invalid', SES_CONFIGURATION_SET: 'kv-notify' }, /SES_EVENTS_TOPIC_ARN/],
    ['SES with static keys (NOTIFY-1b — IRSA only)', { EMAIL_PROVIDER: 'ses', SES_FROM_ADDRESS: 'notify@mail.example.invalid', SES_CONFIGURATION_SET: 'kv-notify', SES_EVENTS_TOPIC_ARN: 'arn:aws:sns:ap-south-1:000000000000:kv-ses', SES_ACCESS_KEY_ID: 'AKIAEXAMPLE', SES_SECRET_ACCESS_KEY: 'example-secret' }, /SES_ACCESS_KEY_ID|static/i],
    ['SES with an endpoint override (NOTIFY-1b)', { EMAIL_PROVIDER: 'ses', SES_FROM_ADDRESS: 'notify@mail.example.invalid', SES_CONFIGURATION_SET: 'kv-notify', SES_EVENTS_TOPIC_ARN: 'arn:aws:sns:ap-south-1:000000000000:kv-ses', SES_ENDPOINT: 'http://127.0.0.1:4566' }, /SES_ENDPOINT/],
    // PC-56 NOTIFY-1c (founder D-11): with SES on, the one-click unsubscribe must work — a strong key distinct from every auth secret, https origins
    ['SES without the unsubscribe key (NOTIFY-1c)', { EMAIL_PROVIDER: 'ses', SES_FROM_ADDRESS: 'notify@mail.example.invalid', SES_CONFIGURATION_SET: 'kv-notify', SES_EVENTS_TOPIC_ARN: 'arn:aws:sns:ap-south-1:000000000000:kv-ses', NOTIFY_PUBLIC_API_URL: 'https://api.example.invalid', NOTIFY_WEB_BASE_URL: 'https://shop.example.invalid' }, /NOTIFY_UNSUBSCRIBE_SECRET/],
    ['SES with a weak unsubscribe key (NOTIFY-1c)', { EMAIL_PROVIDER: 'ses', SES_FROM_ADDRESS: 'notify@mail.example.invalid', SES_CONFIGURATION_SET: 'kv-notify', SES_EVENTS_TOPIC_ARN: 'arn:aws:sns:ap-south-1:000000000000:kv-ses', NOTIFY_UNSUBSCRIBE_SECRET: 'dev-secret', NOTIFY_PUBLIC_API_URL: 'https://api.example.invalid', NOTIFY_WEB_BASE_URL: 'https://shop.example.invalid' }, /NOTIFY_UNSUBSCRIBE_SECRET/],
    ['SES with the unsubscribe key = an auth secret (NOTIFY-1c)', { EMAIL_PROVIDER: 'ses', SES_FROM_ADDRESS: 'notify@mail.example.invalid', SES_CONFIGURATION_SET: 'kv-notify', SES_EVENTS_TOPIC_ARN: 'arn:aws:sns:ap-south-1:000000000000:kv-ses', NOTIFY_UNSUBSCRIBE_SECRET: SECURE_RAW.JWT_ACCESS_SECRET, NOTIFY_PUBLIC_API_URL: 'https://api.example.invalid', NOTIFY_WEB_BASE_URL: 'https://shop.example.invalid' }, /NOTIFY_UNSUBSCRIBE_SECRET must differ from every auth secret/],
    ['SES with an http API origin for List-Unsubscribe (NOTIFY-1c)', { EMAIL_PROVIDER: 'ses', SES_FROM_ADDRESS: 'notify@mail.example.invalid', SES_CONFIGURATION_SET: 'kv-notify', SES_EVENTS_TOPIC_ARN: 'arn:aws:sns:ap-south-1:000000000000:kv-ses', NOTIFY_UNSUBSCRIBE_SECRET: 'Un5ub-Link-Key-9x7Qw3Er8Ty2Ui6Op0As4Df1Gh', NOTIFY_PUBLIC_API_URL: 'http://api.example.invalid', NOTIFY_WEB_BASE_URL: 'https://shop.example.invalid' }, /NOTIFY_PUBLIC_API_URL/],
    ['SES without the storefront origin (NOTIFY-1c)', { EMAIL_PROVIDER: 'ses', SES_FROM_ADDRESS: 'notify@mail.example.invalid', SES_CONFIGURATION_SET: 'kv-notify', SES_EVENTS_TOPIC_ARN: 'arn:aws:sns:ap-south-1:000000000000:kv-ses', NOTIFY_UNSUBSCRIBE_SECRET: 'Un5ub-Link-Key-9x7Qw3Er8Ty2Ui6Op0As4Df1Gh', NOTIFY_PUBLIC_API_URL: 'https://api.example.invalid', NOTIFY_WEB_BASE_URL: '' }, /NOTIFY_WEB_BASE_URL/],
    ['Twilio without creds', { SMS_PROVIDER: 'twilio', TWILIO_ACCOUNT_SID: undefined }, /TWILIO_/],
    ['eKYC sandbox in prod (fixed-OTP backdoor)', { EKYC_PROVIDER_KIND: 'sandbox' }, /EKYC_PROVIDER_KIND must be a real provider/],
    ['eKYC real provider without url/key', { EKYC_PROVIDER_KIND: 'karza', EKYC_PROVIDER_URL: undefined, EKYC_PROVIDER_API_KEY: undefined }, /EKYC_PROVIDER_URL \+ strong EKYC_PROVIDER_API_KEY/],
    // PC-56 KYC-1a (E-1): the generic `http` adapter is gone, and a vendor kind with no adapter in this build is refused by name
    ['eKYC generic http adapter (KYC-1a)', { EKYC_PROVIDER_KIND: 'http', EKYC_PROVIDER_URL: 'https://ekyc.provider.example.invalid', EKYC_PROVIDER_API_KEY: 'ekyc-live-strong-api-key-0123456789' }, /has no vendor adapter in this build/],
    // PC-56 KYC-1b (E-2, founder D-12): karza / digio are now REGISTERED BY NAME (their adapters await the contract and refuse
    // EKYC_NOT_OFFERED — see the positive case below); an unregistered vendor kind and the dev/test fake are still refused at boot.
    ['eKYC vendor kind not registered (KYC-1b)', { EKYC_PROVIDER_KIND: 'signzy', EKYC_PROVIDER_URL: 'https://ekyc.provider.example.invalid', EKYC_PROVIDER_API_KEY: 'ekyc-live-strong-api-key-0123456789' }, /'signzy' has no vendor adapter/],
    ['eKYC the made-up FAKE vendor in prod (KYC-1b)', { EKYC_PROVIDER_KIND: 'fake', EKYC_PROVIDER_URL: 'https://ekyc.provider.example.invalid', EKYC_PROVIDER_API_KEY: 'ekyc-live-strong-api-key-0123456789' }, /EKYC_PROVIDER_KIND=fake/],
    ['eKYC digio without url/key (KYC-1b)', { EKYC_PROVIDER_KIND: 'digio' }, /EKYC_PROVIDER_URL \+ strong EKYC_PROVIDER_API_KEY/],
    ['RazorpayX without the source account (KYC-1b E-6)', { RAZORPAYX_ACCOUNT_NUMBER: undefined }, /RAZORPAYX_ACCOUNT_NUMBER/],
    ['RazorpayX webhook secret weak (KYC-1b E-6)', { RAZORPAYX_WEBHOOK_SECRET: 'short' }, /RAZORPAYX_WEBHOOK_SECRET/],
    ['media-scan secret missing (AV webhook unverifiable)', { MEDIA_SCAN_SECRET: undefined }, /MEDIA_SCAN_SECRET/],
    ['media-scan secret weak/dev', { MEDIA_SCAN_SECRET: 'dev-secret' }, /MEDIA_SCAN_SECRET/],
    ['payments default = sandbox (fake money rail)', { PAYMENTS_DEFAULT_PROVIDER: 'sandbox' }, /PAYMENTS_DEFAULT_PROVIDER must not be "sandbox"/],
    ['relay DB not kv_relay (falls back to kv_app DATABASE_URL)', { RELAY_DATABASE_URL: undefined }, /must connect as kv_relay/],
    ['relay DB on localhost', { RELAY_DATABASE_URL: 'postgresql://kv_relay:Str0ng-Relay-Passw0rd-7z@localhost:5432/krishalaya' }, /RELAY_DATABASE_URL must not point at localhost/],
    ['relay DB weak password', { RELAY_DATABASE_URL: 'postgresql://kv_relay:dev@db.rds.amazonaws.com:5432/krishalaya' }, /RELAY_DATABASE_URL must use a strong/],
    ['relay DB sslmode=disable', { RELAY_DATABASE_URL: 'postgresql://kv_relay:Str0ng-Relay-Passw0rd-7z@db.rds.amazonaws.com:5432/krishalaya?sslmode=disable' }, /RELAY_DATABASE_URL must require TLS/],
    // P0-9-follow-on: scheduled-jobs runner shares the kv_relay-BYPASSRLS requirement (falls back to
    // RELAY_DATABASE_URL, then DATABASE_URL, when JOBS_DATABASE_URL is unset).
    ['jobs DB explicitly set but not kv_relay', { JOBS_DATABASE_URL: 'postgresql://kv_app:Str0ng-Jobs-Passw0rd-7z@db.rds.amazonaws.com:5432/krishalaya' }, /JOBS_DATABASE_URL must connect as kv_relay/],
    ['jobs DB on localhost', { JOBS_DATABASE_URL: 'postgresql://kv_relay:Str0ng-Jobs-Passw0rd-7z@localhost:5432/krishalaya' }, /JOBS_DATABASE_URL must not point at localhost/],
    ['jobs DB weak password', { JOBS_DATABASE_URL: 'postgresql://kv_relay:dev@db.rds.amazonaws.com:5432/krishalaya' }, /JOBS_DATABASE_URL must use a strong/],
    ['jobs DB sslmode=disable', { JOBS_DATABASE_URL: 'postgresql://kv_relay:Str0ng-Jobs-Passw0rd-7z@db.rds.amazonaws.com:5432/krishalaya?sslmode=disable' }, /JOBS_DATABASE_URL must require TLS/],
    ['WEB_ORIGINS unset (CORS allowlist required in prod)', { WEB_ORIGINS: undefined }, /WEB_ORIGINS must be set/],
    ['WEB_ORIGINS blank/whitespace-only', { WEB_ORIGINS: '  ,  ,' }, /WEB_ORIGINS must be set/],
  ])('flags %s', (_label, overrides, pattern) => {
    const problems = AppConfig.collectProductionProblems(envWith(overrides));
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join('; ')).toMatch(pattern as RegExp);
  });

  // PC-56 KYC-1b (E-2): a registered vendor kind whose adapter awaits the contract boots (with its URL + key) — the routes refuse by name.
  it('karza / digio with URL + strong key boot (KYC-1b: awaiting contract, bound to the EKYC_NOT_OFFERED refusal)', () => {
    for (const kind of ['karza', 'digio']) {
      expect(AppConfig.collectProductionProblems(envWith({ EKYC_PROVIDER_KIND: kind, EKYC_PROVIDER_URL: 'https://ekyc.provider.example.invalid', EKYC_PROVIDER_API_KEY: 'ekyc-live-strong-api-key-0123456789' }))).toEqual([]);
    }
  });

  // PC-56 NOTIFY-1a: the delivery-code template rule is an MSG91 rule — a Twilio deployment sends free text and needs no DLT id.
  it('the delivery-code template rule applies to MSG91 only', () => {
    const problems = AppConfig.collectProductionProblems(envWith({ SMS_PROVIDER: 'twilio', TWILIO_ACCOUNT_SID: 'AC0000', TWILIO_AUTH_TOKEN: 'tok-0000', TWILIO_FROM: 'MG0000', MSG91_TEMPLATE_ID_PARCEL_DELIVERY: undefined }));
    expect(problems.join('; ')).not.toMatch(/MSG91_TEMPLATE_ID_PARCEL_DELIVERY/);
  });

  it('JOBS_ENABLED=false skips the jobs kv_relay check even with a kv_app JOBS_DATABASE_URL', () => {
    const problems = AppConfig.collectProductionProblems(envWith({ JOBS_ENABLED: 'false', JOBS_DATABASE_URL: 'postgresql://kv_app:Str0ng-Db-Passw0rd-9x@db.rds.amazonaws.com:5432/krishalaya' }));
    expect(problems.join('; ')).not.toMatch(/JOBS_DATABASE_URL/);
  });

  it('JOBS_DATABASE_URL unset falls back to the already-valid RELAY_DATABASE_URL (no extra problems)', () => {
    expect(AppConfig.collectProductionProblems(envWith({}))).toEqual([]); // SECURE_RAW has no JOBS_DATABASE_URL
  });

  it('does NOT run the prod gate outside production', () => {
    // a deliberately weak env is fine in development — the gate only fires in production
    expect(() => new AppConfig({ NODE_ENV: 'development', DATABASE_URL: 'postgresql://kv_app:dev@localhost:5432/k', JWT_ACCESS_SECRET: 'dev-secret-change-me-16x' })).not.toThrow();
  });
});

// PC-56 NOTIFY-1c (founder D-11) · a correctly configured SES env reports no unsubscribe problem (the rules above refuse only what is wrong).
describe('NOTIFY-1c · unsubscribe configuration in production', () => {
  it('a strong distinct key and https origins pass', () => {
    const problems = AppConfig.collectProductionProblems(envWith({ EMAIL_PROVIDER: 'ses', SES_FROM_ADDRESS: 'notify@mail.example.invalid', SES_CONFIGURATION_SET: 'kv-notify', SES_EVENTS_TOPIC_ARN: 'arn:aws:sns:ap-south-1:000000000000:kv-ses', NOTIFY_UNSUBSCRIBE_SECRET: 'Un5ub-Link-Key-9x7Qw3Er8Ty2Ui6Op0As4Df1Gh', NOTIFY_PUBLIC_API_URL: 'https://api.example.invalid', NOTIFY_WEB_BASE_URL: 'https://shop.example.invalid' }));
    expect(problems.filter((p) => /NOTIFY_(UNSUBSCRIBE_SECRET|PUBLIC_API_URL|WEB_BASE_URL)/.test(p))).toEqual([]);
  });
});
