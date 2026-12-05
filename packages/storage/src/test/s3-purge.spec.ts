// packages/storage/src/test/s3-purge.spec.ts · PC-56 KYC-1c (D-17). The delete path: every version of exactly one
// key, missing = success, retry only what is retryable, never a key or a credential in an error.
import { presignS3Url } from '../sigv4-presigner';
import { purgeS3Object, parseVersionListing, S3PurgeError, type S3PurgeTarget } from '../s3-purge';

const listing = (entries: { tag?: 'Version' | 'DeleteMarker'; key: string; v: string }[], truncated = false, next?: [string, string]) =>
  `<?xml version="1.0"?><ListVersionsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>b</Name>`
  + `<IsTruncated>${truncated}</IsTruncated>`
  + (next ? `<NextKeyMarker>${next[0]}</NextKeyMarker><NextVersionIdMarker>${next[1]}</NextVersionIdMarker>` : '')
  + entries.map((e) => `<${e.tag ?? 'Version'}><Key>${e.key}</Key><VersionId>${e.v}</VersionId></${e.tag ?? 'Version'}>`).join('')
  + `</ListVersionsResult>`;

type Call = { method: string; url: URL };
function stub(responder: (c: Call) => { status: number; body?: string } | Error) {
  const calls: Call[] = [];
  const fetchImpl = (async (u: string, init: { method: string }) => {
    const c = { method: init.method, url: new URL(u) };
    calls.push(c);
    const r = responder(c);
    if (r instanceof Error) throw r;
    return { status: r.status, text: async () => r.body ?? '' } as Response;
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}
const target = (fetchImpl: typeof fetch, extra: Partial<S3PurgeTarget> = {}): S3PurgeTarget => ({
  region: 'ap-south-1', bucket: 'kv-media', endpoint: 'http://127.0.0.1:9', forcePathStyle: true,
  credentials: async () => ({ accessKeyId: 'AKIDSYNTHETIC', secretAccessKey: 'synthetic-secret' }),
  fetchImpl, sleep: async () => undefined, ...extra,
});

describe('presignS3Url — DELETE and signed sub-resources (KYC-1c)', () => {
  const base = { region: 'ap-south-1', bucket: 'kv-media', accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 's', expiresSec: 60,
    now: new Date('2026-08-06T12:00:00.000Z') } as const;
  it('signs DELETE differently from GET', () => {
    expect(presignS3Url({ ...base, method: 'DELETE', key: 'k' })).not.toBe(presignS3Url({ ...base, method: 'GET', key: 'k' }));
  });
  it('includes query parameters in the signature (a versionId cannot be swapped after signing)', () => {
    const a = new URL(presignS3Url({ ...base, method: 'DELETE', key: 'k', query: { versionId: 'v1' } }));
    const b = new URL(presignS3Url({ ...base, method: 'DELETE', key: 'k', query: { versionId: 'v2' } }));
    expect(a.searchParams.get('versionId')).toBe('v1');
    expect(a.searchParams.get('X-Amz-Signature')).not.toBe(b.searchParams.get('X-Amz-Signature'));
  });
  it('without query the URL is byte-identical to before (existing signed URLs unchanged)', () => {
    expect(presignS3Url({ ...base, method: 'GET', key: 'k', query: {} })).toBe(presignS3Url({ ...base, method: 'GET', key: 'k' }));
  });
  it('refuses a query that would override a signing parameter', () => {
    expect(() => presignS3Url({ ...base, method: 'GET', key: 'k', query: { 'X-Amz-Expires': '999999' } })).toThrow();
  });
});

describe('parseVersionListing', () => {
  it('reads versions AND delete markers, decoding XML entities', () => {
    const p = parseVersionListing(listing([{ key: 'a&amp;b.jpg', v: 'v1' }, { tag: 'DeleteMarker', key: 'a&amp;b.jpg', v: 'dm' }]));
    expect(p.entries).toEqual([{ key: 'a&b.jpg', versionId: 'v1' }, { key: 'a&b.jpg', versionId: 'dm' }]);
    expect(p.truncated).toBe(false);
  });
  it('refuses something that is not a listing', () => {
    expect(() => parseVersionListing('<Error><Code>AccessDenied</Code></Error>')).toThrow(S3PurgeError);
  });
});

describe('purgeS3Object', () => {
  it('deletes every version (and delete marker) of exactly the key — never a neighbour that shares the prefix', async () => {
    const { calls, fetchImpl } = stub((c) => c.method === 'GET'
      ? { status: 200, body: listing([{ key: 't/u/a.jpg', v: 'v1' }, { key: 't/u/a.jpg', v: 'v0' },
          { tag: 'DeleteMarker', key: 't/u/a.jpg', v: 'dm' }, { key: 't/u/a.jpg.thumb', v: 'x1' }]) }
      : { status: 204 });
    const r = await purgeS3Object(target(fetchImpl), 't/u/a.jpg');
    expect(r).toEqual({ outcome: 'deleted', versionsDeleted: 3 });
    const dels = calls.filter((c) => c.method === 'DELETE');
    expect(dels.map((c) => c.url.pathname)).toEqual(['/kv-media/t/u/a.jpg', '/kv-media/t/u/a.jpg', '/kv-media/t/u/a.jpg']);
    expect(dels.map((c) => c.url.searchParams.get('versionId'))).toEqual(['v1', 'v0', 'dm']);
    const list = calls.find((c) => c.method === 'GET')!;
    expect(list.url.pathname).toBe('/kv-media/');
    expect(list.url.searchParams.get('prefix')).toBe('t/u/a.jpg');
    expect(list.url.searchParams.has('versions')).toBe(true);
  });

  it('a missing object is SUCCESS (already_absent) and sends no DELETE', async () => {
    const { calls, fetchImpl } = stub(() => ({ status: 200, body: listing([]) }));
    expect(await purgeS3Object(target(fetchImpl), 'gone.jpg')).toEqual({ outcome: 'already_absent', versionsDeleted: 0 });
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);
  });

  it('a 404 on a version delete counts as absent, not as failure', async () => {
    const { fetchImpl } = stub((c) => c.method === 'GET' ? { status: 200, body: listing([{ key: 'k', v: 'v1' }]) } : { status: 404 });
    expect(await purgeS3Object(target(fetchImpl), 'k')).toEqual({ outcome: 'already_absent', versionsDeleted: 0 });
  });

  it('retries a 5xx with backoff, then succeeds', async () => {
    let n = 0; const waits: number[] = [];
    const { fetchImpl } = stub((c) => {
      if (c.method === 'GET') return { status: 200, body: listing([{ key: 'k', v: 'v1' }]) };
      return ++n < 3 ? { status: 500 } : { status: 204 };
    });
    const r = await purgeS3Object(target(fetchImpl, { sleep: async (ms) => { waits.push(ms); } }), 'k');
    expect(r.outcome).toBe('deleted');
    expect(waits).toEqual([200, 400]);
  });

  it('gives up after the bounded retries with a typed, retryable error that names neither key nor credential', async () => {
    const { calls, fetchImpl } = stub(() => new TypeError('fetch failed'));
    const err = await purgeS3Object(target(fetchImpl), 'tenant/person-123/scan.jpg').catch((e) => e);
    expect(err).toBeInstanceOf(S3PurgeError);
    expect(err.code).toBe('s3_network');
    expect(err.retryable).toBe(true);
    expect(calls).toHaveLength(3);
    expect(String(err.message)).not.toMatch(/person-123|AKID|synthetic-secret/);
  });

  it('403 fails fast and is not retryable', async () => {
    const { calls, fetchImpl } = stub(() => ({ status: 403, body: '<Error/>' }));
    const err = await purgeS3Object(target(fetchImpl), 'k').catch((e) => e);
    expect(err.code).toBe('s3_access_denied');
    expect(err.retryable).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it('follows pagination while the listing is still on our key', async () => {
    const { calls, fetchImpl } = stub((c) => {
      if (c.method === 'DELETE') return { status: 204 };
      return c.url.searchParams.get('version-id-marker') === 'v1'
        ? { status: 200, body: listing([{ key: 'k', v: 'v0' }]) }
        : { status: 200, body: listing([{ key: 'k', v: 'v1' }], true, ['k', 'v1']) };
    });
    expect(await purgeS3Object(target(fetchImpl), 'k')).toEqual({ outcome: 'deleted', versionsDeleted: 2 });
    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(2);
  });

  it('a timeout is a typed retryable failure', async () => {
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    const { fetchImpl } = stub(() => abort);
    const err = await purgeS3Object(target(fetchImpl, { retries: 0 }), 'k').catch((e) => e);
    expect(err.code).toBe('s3_timeout');
  });
});
