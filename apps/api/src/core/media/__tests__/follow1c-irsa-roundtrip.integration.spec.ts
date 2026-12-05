// core/media/__tests__/follow1c-irsa-roundtrip.integration.spec.ts · PC-56 FOLLOW-1c (D-1..D-3, closes survey F-4).
// The api's REAL ObjectStore (real ResilienceService, real packages/storage signer + credential source) against the
// KYC-1c S3 stub on 127.0.0.1, configured — as S3 is for a pod on IRSA — to accept ONLY temporary credentials with their
// session token. The chain is injected (no AWS call): it answers what AssumeRoleWithWebIdentity would, a temporary key,
// secret and token, generated at run time (public repository).
//   presign PUT → client PUT → presign GET → client GET returns the same bytes; the server-side putObject/getObject
//   path too; a URL with its token stripped or swapped is refused; a static-key URL (no token) is refused; the expiry
//   never exceeds the credentials' remaining lifetime. Needs no database.
import { randomBytes } from 'node:crypto';
import { s3CredentialSource } from '@krishalaya/storage';
import { startS3Stub, S3Stub, S3StubCredentials } from '../../../../test/helpers/kyc1c-stubs';
import { ObjectStore } from '../s3-presign.service';
import { ResilienceService } from '../../resilience/resilience.service';
import type { AppConfig } from '../../config/app-config';

const hex = (n: number) => randomBytes(n).toString('hex');
const metrics = { inc: () => undefined, observe: () => undefined, gauge: () => undefined, set: () => undefined } as never;

describe('FOLLOW-1c · presign → PUT → GET on IRSA (temporary credentials + session token) against the 127.0.0.1 S3 stub', () => {
  let s3: S3Stub;
  let temp: S3StubCredentials & { sessionToken: string };
  let lifetimeSec: number;
  let store: ObjectStore;
  const cfg = (url: string) => ({
    isProd: false,
    media: { region: 'ap-south-1', bucket: 'kv-itest-media', endpoint: url, forcePathStyle: true, presignExpirySec: 900, staticCredentials: null },
  }) as unknown as AppConfig;

  beforeAll(async () => {
    temp = { accessKeyId: `SYNTEMP${hex(8).toUpperCase()}`, secretAccessKey: hex(20), sessionToken: hex(64) };
    s3 = await startS3Stub('kv-itest-media', { credentials: temp });
    lifetimeSec = 3600;
    const provider = async () => ({ ...temp, expiration: new Date(Date.now() + lifetimeSec * 1000) });
    store = new ObjectStore(cfg(s3.url), new ResilienceService(metrics), s3CredentialSource({ production: true, provider }));
  });
  afterAll(async () => { await s3?.close(); });

  it('a client PUTs through the presigned upload URL and GETs the same bytes through the presigned download URL', async () => {
    const key = `t/${hex(4)}/document/${hex(8)}.pdf`;
    const bytes = randomBytes(2048);
    const putUrl = await store.presignUpload(key);
    expect(new URL(putUrl).searchParams.get('X-Amz-Security-Token')).toBe(temp.sessionToken);
    const put = await fetch(putUrl, { method: 'PUT', body: bytes });
    expect(put.status).toBe(200);
    const getUrl = await store.presignDownload(key, 300);
    const got = await fetch(getUrl);
    expect(got.status).toBe(200);
    expect(Buffer.from(await got.arrayBuffer()).equals(bytes)).toBe(true);
    expect(s3.calls.filter((c) => c.key === key).map((c) => [c.method, c.refused ?? null])).toEqual([['PUT', null], ['GET', null]]);
  });

  it('the server-side putObject / getObject path (invoice PDFs, branding, csv-import, exports) round-trips too', async () => {
    const key = `t/${hex(4)}/branding/${hex(8)}.png`;
    const bytes = randomBytes(512);
    await store.putObject(key, bytes, 'image/png');
    await expect(store.getObject(key)).resolves.toEqual(bytes);
  });

  it('S3 refuses the same URL with the token stripped, or swapped, or signed with a static key and no token', async () => {
    const key = `t/${hex(4)}/document/${hex(8)}.pdf`;
    await store.putObject(key, randomBytes(64), 'application/pdf');
    const good = new URL(await store.presignDownload(key));
    const stripped = new URL(good); stripped.searchParams.delete('X-Amz-Security-Token');
    expect((await fetch(stripped)).status).toBe(403);
    const swapped = new URL(good); swapped.searchParams.set('X-Amz-Security-Token', hex(64));
    expect((await fetch(swapped)).status).toBe(403);
    // the pre-FOLLOW-1c shape: the same key id and secret, no token (what a static-key signer would produce)
    const staticStore = new ObjectStore(cfg(s3.url), new ResilienceService(metrics),
      s3CredentialSource({ static: { accessKeyId: temp.accessKeyId, secretAccessKey: temp.secretAccessKey } }));
    expect((await fetch(await staticStore.presignDownload(key))).status).toBe(403);
    expect((await fetch(good)).status).toBe(200);
    expect(s3.calls.filter((c) => c.key === key && c.refused).map((c) => c.refused)).toEqual(['InvalidToken', 'InvalidToken', 'InvalidToken']);
  });

  it('a URL never claims more life than the credentials have left', async () => {
    lifetimeSec = 200;   // the next resolution (a fresh source) sees credentials with 200 s left
    const provider = async () => ({ ...temp, expiration: new Date(Date.now() + lifetimeSec * 1000) });
    const shortLived = new ObjectStore(cfg(s3.url), new ResilienceService(metrics), s3CredentialSource({ production: true, provider, refreshBeforeSec: 60 }));
    const key = `t/${hex(4)}/document/${hex(8)}.pdf`;
    const putUrl = await shortLived.presignUpload(key, 900);
    const exp = Number(new URL(putUrl).searchParams.get('X-Amz-Expires'));
    expect(exp).toBeGreaterThan(0);
    expect(exp).toBeLessThanOrEqual(200);
    expect((await fetch(putUrl, { method: 'PUT', body: randomBytes(16) })).status).toBe(200);
  });
});
