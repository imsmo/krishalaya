// core/media/__tests__/follow1c-object-store-irsa.spec.ts · PC-56 FOLLOW-1c (D-1..D-3, closes survey F-4).
// The api's ObjectStore signs with IRSA (STS) credentials in production: the presign carries the session token, is
// capped at the credentials' remaining lifetime, and boot is refused by name when the chain resolves to nothing.
// No network: the chain is injected. Keys/secrets/tokens are generated at run time (public repository).
import { randomBytes } from 'node:crypto';
import { s3CredentialSource, type S3CredentialProvider } from '@krishalaya/storage';
import { ObjectStore } from '../s3-presign.service';
import type { AppConfig } from '../../config/app-config';
import type { ResilienceService } from '../../resilience/resilience.service';

const hex = (n: number) => randomBytes(n).toString('hex');
const media = { region: 'ap-south-1', bucket: 'kv-media-synthetic', endpoint: null, forcePathStyle: false, presignExpirySec: 900, staticCredentials: null };
const cfg = (isProd: boolean, over: Partial<typeof media> = {}) => ({ isProd, media: { ...media, ...over } }) as unknown as AppConfig;
const resilience = { run: (_n: string, fn: () => unknown) => fn() } as unknown as ResilienceService;

function sts(lifetimeSec: number) {
  return { accessKeyId: `SYN${hex(8).toUpperCase()}`, secretAccessKey: hex(20), sessionToken: hex(48), expiration: new Date(Date.now() + lifetimeSec * 1000) };
}

describe('ObjectStore on IRSA (FOLLOW-1c)', () => {
  it('production presign: signed with the STS key and carrying X-Amz-Security-Token', async () => {
    const c = sts(3600);
    const store = new ObjectStore(cfg(true), resilience, s3CredentialSource({ production: true, provider: async () => c }));
    for (const url of [await store.presignUpload('t/x/document/a.pdf'), await store.presignDownload('t/x/document/a.pdf', 300)]) {
      const q = new URL(url).searchParams;
      expect(q.get('X-Amz-Security-Token')).toBe(c.sessionToken);
      expect(q.get('X-Amz-Credential')?.startsWith(`${c.accessKeyId}/`)).toBe(true);
    }
  });

  it('the URL never claims to outlive the credentials', async () => {
    const c = sts(200);
    const store = new ObjectStore(cfg(true), resilience, s3CredentialSource({ production: true, provider: async () => c, refreshBeforeSec: 60 }));
    const exp = Number(new URL(await store.presignDownload('k', 600)).searchParams.get('X-Amz-Expires'));
    expect(exp).toBeGreaterThan(0);
    expect(exp).toBeLessThanOrEqual(200);
    expect(Number(new URL(await store.presignDownload('k', 60)).searchParams.get('X-Amz-Expires'))).toBe(60);
  });

  it('BOOT: production refuses an empty chain by name (S3_CREDENTIALS_UNAVAILABLE)', async () => {
    const empty: S3CredentialProvider = async () => ({ accessKeyId: '', secretAccessKey: '' });
    const store = new ObjectStore(cfg(true), resilience, s3CredentialSource({ production: true, provider: empty }));
    await expect(store.onModuleInit()).rejects.toThrow(/^FATAL: S3_CREDENTIALS_UNAVAILABLE/);
    const throwing: S3CredentialProvider = async () => { throw new Error('Could not load credentials from any providers'); };
    const store2 = new ObjectStore(cfg(true), resilience, s3CredentialSource({ production: true, provider: throwing }));
    await expect(store2.onModuleInit()).rejects.toThrow(/S3_CREDENTIALS_UNAVAILABLE/);
  });

  it('BOOT: production with a working chain boots; outside production the check does not run (no chain call)', async () => {
    await expect(new ObjectStore(cfg(true), resilience, s3CredentialSource({ production: true, provider: async () => sts(3600) })).onModuleInit()).resolves.toBeUndefined();
    const provider = jest.fn(async () => ({}));
    await expect(new ObjectStore(cfg(false), resilience, s3CredentialSource({ provider })).onModuleInit()).resolves.toBeUndefined();
    expect(provider).not.toHaveBeenCalled();
  });

  it('a presign whose credentials cannot be resolved is a 503 InfraError by code, never a URL signed with an empty key', async () => {
    const store = new ObjectStore(cfg(true), resilience, s3CredentialSource({ production: true, provider: async () => ({}) }));
    await expect(store.presignDownload('k')).rejects.toMatchObject({ code: 'S3_CREDENTIALS_UNAVAILABLE', httpStatus: 503 });
  });

  it('dev/test: the static pair, no token', async () => {
    const pair = { accessKeyId: `SYN${hex(8).toUpperCase()}`, secretAccessKey: hex(20) };
    const store = new ObjectStore(cfg(false, { staticCredentials: pair } as never), resilience);
    const q = new URL(await store.presignDownload('k')).searchParams;
    expect(q.get('X-Amz-Credential')?.startsWith(`${pair.accessKeyId}/`)).toBe(true);
    expect(q.has('X-Amz-Security-Token')).toBe(false);
  });

  it('a production ObjectStore built from config with a static key refuses to construct (second lock behind AppConfig)', () => {
    expect(() => new ObjectStore(cfg(true, { staticCredentials: { accessKeyId: `SYN${hex(8)}`, secretAccessKey: hex(20) } } as never), resilience))
      .toThrow(/S3_STATIC_KEYS_FORBIDDEN/);
  });
});
