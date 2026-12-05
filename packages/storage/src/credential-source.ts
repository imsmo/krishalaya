// packages/storage/src/credential-source.ts · PC-56 FOLLOW-1c (D-1, D-2). The ONE place a service gets the credentials it
// signs S3 requests with — api, admin-api and the worker all build theirs here.
//
// WHY. Until this wave only the worker could sign in production: the api and admin-api signed every URL with the static
// S3 key pair, which production forbids (IRSA only), so in production they signed with an EMPTY key and S3 refused
// every upload, download, invoice PDF and KYC image. A credential source that two apps copy is two places to fix; so it
// lives in the package that already owns signing.
//
// THE RULES IT ENFORCES
//  • Production never uses a static key: `s3CredentialSource({ production: true, static })` with a key set throws
//    `S3_STATIC_KEYS_FORBIDDEN` (each app's config refuses the same keys first — this is the second lock on the door).
//  • Otherwise: static keys when both halves are set (local dev, MinIO, the 127.0.0.1 test stub); else the AWS default
//    credential chain, which inside EKS resolves the pod's IRSA web-identity token to short-lived STS credentials.
//  • Chain credentials are memoised and refreshed `refreshBeforeSec` (default 15 min) BEFORE they expire, so a URL
//    signed now normally has at least that long to live. A refresh forces the chain past its own memo.
//  • Nothing resolved (no key, a throw, already expired) ⇒ `S3_CREDENTIALS_UNAVAILABLE`. The message never carries a key.
//  • `presignS3UrlWithSource` puts the session token in the signature (`X-Amz-Security-Token`) and caps the URL's
//    lifetime at the credential's remaining lifetime — a URL that claims 15 minutes on credentials that die in 4 would
//    be a lie that S3 enforces anyway.
//
// The chain package is loaded lazily, only when a chain source is built, so dev and unit tests never touch it; tests
// inject `provider` and make no network call.
import { presignS3Url, type PresignInput } from './sigv4-presigner';
import type { S3Credentials } from './s3-purge';

export interface S3SessionCredentials extends S3Credentials {
  /** When the credentials stop working (STS/IRSA); absent for static keys. */
  expiration?: Date;
}

/** The shape of `defaultProvider()` from `@aws-sdk/credential-provider-node` — injectable for tests. */
export type S3CredentialProvider = (opts?: { forceRefresh?: boolean }) => Promise<{
  accessKeyId?: string; secretAccessKey?: string; sessionToken?: string; expiration?: Date;
}>;

export type S3CredentialSourceErrorCode = 'S3_CREDENTIALS_UNAVAILABLE' | 'S3_STATIC_KEYS_FORBIDDEN';

export class S3CredentialSourceError extends Error {
  constructor(readonly code: S3CredentialSourceErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.name = 'S3CredentialSourceError';
  }
}

export interface S3CredentialSourceOptions {
  /** The static pair (dev/test). Used only when BOTH halves are non-empty; forbidden in production. */
  static?: { accessKeyId: string; secretAccessKey: string } | null;
  /** NODE_ENV === 'production' of the calling app. */
  production?: boolean;
  /** Injected chain (tests). Default: `defaultProvider()` from `@aws-sdk/credential-provider-node`. */
  provider?: S3CredentialProvider;
  /** Refresh chain credentials this long before they expire. Default 900 s. */
  refreshBeforeSec?: number;
  /** Clock (tests). */
  now?: () => number;
}

export interface S3CredentialSource {
  (): Promise<S3SessionCredentials>;
  readonly kind: 'static' | 'chain';
}

export const DEFAULT_REFRESH_BEFORE_SEC = 900;

export function s3CredentialSource(opts: S3CredentialSourceOptions = {}): S3CredentialSource {
  const keyId = opts.static?.accessKeyId ?? '';
  const secret = opts.static?.secretAccessKey ?? '';
  if (opts.production && (keyId || secret)) {
    throw new S3CredentialSourceError('S3_STATIC_KEYS_FORBIDDEN', 'static S3 keys are not allowed in production (the pod IRSA role signs)');
  }
  if (keyId && secret) {
    const c: S3SessionCredentials = { accessKeyId: keyId, secretAccessKey: secret };
    return Object.assign(async () => ({ ...c }), { kind: 'static' as const });
  }

  const now = opts.now ?? Date.now;
  const refreshMs = (opts.refreshBeforeSec ?? DEFAULT_REFRESH_BEFORE_SEC) * 1000;
  let chain: S3CredentialProvider | undefined = opts.provider;
  const loadChain = (): S3CredentialProvider => {
    if (!chain) {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { defaultProvider } = require('@aws-sdk/credential-provider-node') as typeof import('@aws-sdk/credential-provider-node');
      chain = defaultProvider() as S3CredentialProvider;
    }
    return chain;
  };
  const fresh = (c: S3SessionCredentials) => !c.expiration || c.expiration.getTime() - now() > refreshMs;

  let cached: S3SessionCredentials | null = null;
  let inflight: Promise<S3SessionCredentials> | null = null;
  const resolve = async (forceRefresh: boolean): Promise<S3SessionCredentials> => {
    let raw: Awaited<ReturnType<S3CredentialProvider>>;
    try { raw = await loadChain()(forceRefresh ? { forceRefresh: true } : undefined); }
    catch (e) { throw new S3CredentialSourceError('S3_CREDENTIALS_UNAVAILABLE', `the credential chain resolved to nothing (${(e as Error)?.name ?? 'Error'})`); }
    if (!raw || !raw.accessKeyId || !raw.secretAccessKey) {
      throw new S3CredentialSourceError('S3_CREDENTIALS_UNAVAILABLE', 'the credential chain returned no key');
    }
    const c: S3SessionCredentials = { accessKeyId: raw.accessKeyId, secretAccessKey: raw.secretAccessKey };
    if (raw.sessionToken) c.sessionToken = raw.sessionToken;
    if (raw.expiration) c.expiration = new Date(raw.expiration);
    if (c.expiration && c.expiration.getTime() <= now()) {
      throw new S3CredentialSourceError('S3_CREDENTIALS_UNAVAILABLE', 'the credential chain returned expired credentials');
    }
    return c;
  };
  const source = async (): Promise<S3SessionCredentials> => {
    if (cached && fresh(cached)) return cached;
    if (!inflight) {
      const forceRefresh = cached !== null;   // the chain memoises too; once ours is stale, go past its memo
      const previous = cached;
      inflight = resolve(forceRefresh)
        .then((c) => { cached = c; return c; })
        // an early refresh that fails is not an outage: keep signing with the old credentials while they still live
        .catch((e) => {
          if (previous?.expiration && previous.expiration.getTime() > now()) return previous;
          throw e;
        })
        .finally(() => { inflight = null; });
    }
    return inflight;
  };
  return Object.assign(source, { kind: 'chain' as const });
}

/** The lifetime a URL may claim: the requested one, capped at what the credentials have left (≥ 1 s). */
export function capPresignExpiry(requestedSec: number, creds: S3SessionCredentials, nowMs: number = Date.now()): number {
  if (!creds.expiration) return requestedSec;
  const remaining = Math.floor((creds.expiration.getTime() - nowMs) / 1000);
  if (remaining < 1) throw new S3CredentialSourceError('S3_CREDENTIALS_UNAVAILABLE', 'the credentials have expired');
  return Math.min(requestedSec, remaining);
}

export type PresignWithSourceInput = Omit<PresignInput, 'accessKeyId' | 'secretAccessKey' | 'sessionToken'>;

/** Presign with credentials from a source: the session token is signed in, and the expiry is capped by the
 *  credentials' remaining lifetime. Returns the URL and the expiry it actually carries. */
export async function presignS3UrlWithSource(
  source: () => Promise<S3SessionCredentials>, input: PresignWithSourceInput,
): Promise<{ url: string; expiresSec: number }> {
  const creds = await source();
  const nowDate = input.now ?? new Date();
  const expiresSec = capPresignExpiry(input.expiresSec, creds, nowDate.getTime());
  const url = presignS3Url({
    ...input, now: nowDate, expiresSec,
    accessKeyId: creds.accessKeyId, secretAccessKey: creds.secretAccessKey, sessionToken: creds.sessionToken,
  });
  return { url, expiresSec };
}
