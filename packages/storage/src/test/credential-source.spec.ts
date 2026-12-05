// packages/storage/src/test/credential-source.spec.ts · PC-56 FOLLOW-1c (D-1, D-2). No network: the chain is injected.
// Every key, secret and token below is generated at run time (the repository is public).
import { randomBytes } from 'node:crypto';
import {
  s3CredentialSource, presignS3UrlWithSource, capPresignExpiry, S3CredentialSourceError, presignS3Url,
  type S3CredentialProvider,
} from '../index';

const hex = (n: number) => randomBytes(n).toString('hex');
const keyId = () => `SYN${hex(8).toUpperCase()}`;
const T0 = Date.UTC(2026, 11, 5, 6, 0, 0);

function chainOf(...answers: Array<Awaited<ReturnType<S3CredentialProvider>> | Error>) {
  const calls: Array<{ forceRefresh?: boolean } | undefined> = [];
  const provider: S3CredentialProvider = async (opts) => {
    calls.push(opts);
    const a = answers[Math.min(calls.length - 1, answers.length - 1)];
    if (a instanceof Error) throw a;
    return a;
  };
  return { provider, calls };
}

describe('s3CredentialSource · which credentials', () => {
  it('dev/test: the static pair, no token, no expiry; the chain is never consulted', async () => {
    const pair = { accessKeyId: keyId(), secretAccessKey: hex(20) };
    const { provider, calls } = chainOf(new Error('must not be called'));
    const src = s3CredentialSource({ static: pair, production: false, provider });
    expect(src.kind).toBe('static');
    await expect(src()).resolves.toEqual(pair);
    expect(calls).toHaveLength(0);
  });

  it('production: the chain (IRSA → STS), with its session token and expiry', async () => {
    const sts = { accessKeyId: keyId(), secretAccessKey: hex(20), sessionToken: hex(40), expiration: new Date(T0 + 3600_000) };
    const { provider, calls } = chainOf(sts);
    const src = s3CredentialSource({ production: true, provider, now: () => T0 });
    expect(src.kind).toBe('chain');
    await expect(src()).resolves.toEqual(sts);
    expect(calls).toHaveLength(1);
  });

  it('production REFUSES a static key — either half — by name', () => {
    for (const st of [{ accessKeyId: keyId(), secretAccessKey: hex(20) }, { accessKeyId: keyId(), secretAccessKey: '' }, { accessKeyId: '', secretAccessKey: hex(20) }]) {
      let err: unknown;
      try { s3CredentialSource({ static: st, production: true, provider: async () => ({}) }); } catch (e) { err = e; }
      expect(err).toBeInstanceOf(S3CredentialSourceError);
      expect((err as S3CredentialSourceError).code).toBe('S3_STATIC_KEYS_FORBIDDEN');
      expect((err as Error).message).not.toContain(st.accessKeyId || st.secretAccessKey);
    }
  });

  it('half a static pair outside production falls through to the chain (never signs with an empty secret)', () => {
    expect(s3CredentialSource({ static: { accessKeyId: keyId(), secretAccessKey: '' }, provider: async () => ({}) }).kind).toBe('chain');
  });

  it('building a default chain source does not load or call the chain until first use', () => {
    expect(s3CredentialSource({ production: true }).kind).toBe('chain');
  });

  it('an empty chain, a throwing chain and an expired answer are all S3_CREDENTIALS_UNAVAILABLE, with no key in the message', async () => {
    const secret = hex(20);
    for (const answer of [{}, { accessKeyId: keyId(), secretAccessKey: '' }, new Error('Could not load credentials from any providers'),
      { accessKeyId: keyId(), secretAccessKey: secret, sessionToken: hex(30), expiration: new Date(T0 - 1) }]) {
      const src = s3CredentialSource({ production: true, provider: chainOf(answer as never).provider, now: () => T0 });
      const err = await src().then(() => null, (e) => e);
      expect(err).toBeInstanceOf(S3CredentialSourceError);
      expect(err.code).toBe('S3_CREDENTIALS_UNAVAILABLE');
      expect(err.message).not.toContain(secret);
    }
  });
});

describe('s3CredentialSource · memoised, refreshed BEFORE expiry', () => {
  it('reuses fresh credentials; past the refresh margin it forces the chain past its own memo', async () => {
    let now = T0;
    const first = { accessKeyId: keyId(), secretAccessKey: hex(20), sessionToken: hex(30), expiration: new Date(T0 + 3600_000) };
    const second = { accessKeyId: keyId(), secretAccessKey: hex(20), sessionToken: hex(30), expiration: new Date(T0 + 7200_000) };
    const { provider, calls } = chainOf(first, second);
    const src = s3CredentialSource({ production: true, provider, now: () => now, refreshBeforeSec: 900 });
    expect((await src()).sessionToken).toBe(first.sessionToken);
    now = T0 + 2700_000 - 1;                           // 15 min + 1 ms before expiry: still fresh
    expect((await src()).sessionToken).toBe(first.sessionToken);
    expect(calls).toHaveLength(1);
    now = T0 + 2700_000;                               // exactly 15 min before expiry: refresh
    expect((await src()).sessionToken).toBe(second.sessionToken);
    expect(calls).toEqual([undefined, { forceRefresh: true }]);
  });

  it('concurrent callers share ONE chain call', async () => {
    const { provider, calls } = chainOf({ accessKeyId: keyId(), secretAccessKey: hex(20), sessionToken: hex(30), expiration: new Date(T0 + 3600_000) });
    const src = s3CredentialSource({ production: true, provider, now: () => T0 });
    await Promise.all([src(), src(), src()]);
    expect(calls).toHaveLength(1);
  });

  it('a failed early refresh keeps signing with the old credentials while they live; once they are dead it fails', async () => {
    let now = T0;
    const first = { accessKeyId: keyId(), secretAccessKey: hex(20), sessionToken: hex(30), expiration: new Date(T0 + 3600_000) };
    const src = s3CredentialSource({ production: true, provider: chainOf(first, new Error('sts down')).provider, now: () => now });
    await src();
    now = T0 + 3000_000;
    expect((await src()).sessionToken).toBe(first.sessionToken);
    now = T0 + 3600_000;
    await expect(src()).rejects.toMatchObject({ code: 'S3_CREDENTIALS_UNAVAILABLE' });
  });
});

describe('presignS3UrlWithSource · the token is signed in; the expiry never outlives the credentials', () => {
  const base = { method: 'GET' as const, region: 'ap-south-1', bucket: 'kv-media', key: 't1/x.pdf', now: new Date(T0) };

  it('a session token rides in X-Amz-Security-Token, inside the signed query', async () => {
    const sts = { accessKeyId: keyId(), secretAccessKey: hex(20), sessionToken: hex(40), expiration: new Date(T0 + 3600_000) };
    const { url, expiresSec } = await presignS3UrlWithSource(s3CredentialSource({ production: true, provider: async () => sts, now: () => T0 }), { ...base, expiresSec: 300 });
    const q = new URL(url).searchParams;
    expect(q.get('X-Amz-Security-Token')).toBe(sts.sessionToken);
    expect(q.get('X-Amz-Credential')).toMatch(new RegExp(`^${sts.accessKeyId}/`));
    expect(expiresSec).toBe(300);
    // the same request signed WITHOUT the token gives a different signature: the token is part of what was signed
    const without = presignS3Url({ ...base, expiresSec: 300, accessKeyId: sts.accessKeyId, secretAccessKey: sts.secretAccessKey });
    expect(new URL(without).searchParams.get('X-Amz-Signature')).not.toBe(q.get('X-Amz-Signature'));
    const withTok = presignS3Url({ ...base, expiresSec: 300, accessKeyId: sts.accessKeyId, secretAccessKey: sts.secretAccessKey, sessionToken: sts.sessionToken });
    expect(url).toBe(withTok);
  });

  it('static credentials carry no token', async () => {
    const { url } = await presignS3UrlWithSource(s3CredentialSource({ static: { accessKeyId: keyId(), secretAccessKey: hex(20) } }), { ...base, expiresSec: 300 });
    expect(new URL(url).searchParams.has('X-Amz-Security-Token')).toBe(false);
  });

  it('the expiry is capped at the credentials\' remaining lifetime', async () => {
    const sts = { accessKeyId: keyId(), secretAccessKey: hex(20), sessionToken: hex(40), expiration: new Date(T0 + 240_500) };
    const src = s3CredentialSource({ production: true, provider: async () => sts, now: () => T0, refreshBeforeSec: 60 });
    const { url, expiresSec } = await presignS3UrlWithSource(src, { ...base, expiresSec: 900 });
    expect(expiresSec).toBe(240);
    expect(new URL(url).searchParams.get('X-Amz-Expires')).toBe('240');
    const shorter = await presignS3UrlWithSource(src, { ...base, expiresSec: 120 });
    expect(shorter.expiresSec).toBe(120);
  });

  it('capPresignExpiry: no expiry ⇒ unchanged; dead credentials ⇒ refused', () => {
    expect(capPresignExpiry(900, { accessKeyId: 'a', secretAccessKey: 'b' }, T0)).toBe(900);
    expect(() => capPresignExpiry(900, { accessKeyId: 'a', secretAccessKey: 'b', expiration: new Date(T0 + 500) }, T0)).toThrow(/S3_CREDENTIALS_UNAVAILABLE/);
  });
});
