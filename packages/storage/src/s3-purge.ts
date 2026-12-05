// packages/storage/src/s3-purge.ts · PC-56 KYC-1c (D-17) — the ONE delete path for object storage.
//
// WHY IT EXISTS. DPDP erasure soft-deletes media rows and queues their objects (media_assets.storage_purge_requested_at,
// 0245). Until now nothing deleted the bytes. This function does, for exactly one key, and it does it properly:
//
//   * The media bucket is VERSIONED (infra/terraform/modules/s3-cdn). A plain `DELETE key` on a versioned bucket only
//     writes a delete marker — the bytes stay, recoverable, for the noncurrent-version lifetime. "Erased" must mean
//     gone, so we LIST the key's versions (ListObjectVersions, prefix = key, exact-key filter) and DELETE each
//     `versionId` (delete markers included). On an unversioned bucket S3 reports one version with id "null", and
//     `DELETE ?versionId=null` removes it — same code path.
//   * Idempotent: a key with no versions is `already_absent`, which is SUCCESS. A 404 on a version delete is success.
//   * Bounded: every request has a timeout; 5xx / 429 / network / timeout are retried a few times with exponential
//     backoff inside one call. Anything else (403, unexpected status) fails fast with a typed code. Cross-tick
//     backoff (minutes, hours) is the caller's job — the worker persists attempts and the next try time.
//
// It stays dependency-free like the presigner: requests are presigned URLs (SigV4 query auth) sent with global fetch.
// Credentials come from a caller-supplied function (IRSA in production — see apps/worker/src/storage) and are never
// logged, never placed in an error message. Keys are never placed in an error message either: a key can carry a
// person's id, and errors end up in logs.
//
// NOTE on core/resilience: that circuit-breaker lives inside apps/api and cannot be imported by apps/worker (where the
// purge job runs). The guarantees it would give here — timeout, bounded retry with backoff, typed failure — are
// implemented below; the breaker's "stop calling a dependency that is down" is provided by the worker's per-row
// backoff and the tick-level abort (the job stops the tick after consecutive failures).
import { presignS3Url } from './sigv4-presigner';

export interface S3Credentials { accessKeyId: string; secretAccessKey: string; sessionToken?: string }

export interface S3PurgeTarget {
  region: string;
  bucket: string;
  endpoint?: string | null;
  forcePathStyle?: boolean;
  /** Resolved per call so rotating (IRSA/STS) credentials are always fresh. */
  credentials: () => Promise<S3Credentials>;
  timeoutMs?: number;          // per request; default 10 000
  retries?: number;            // extra tries for retryable failures; default 2
  backoffMs?: number;          // first backoff; doubles; default 200
  fetchImpl?: typeof fetch;    // tests
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

export interface S3PurgeResult { outcome: 'deleted' | 'already_absent'; versionsDeleted: number }

export type S3PurgeErrorCode =
  | 's3_timeout' | 's3_network' | 's3_throttled' | 's3_server_error'
  | 's3_access_denied' | 's3_unexpected_status' | 's3_bad_listing' | 's3_credentials_unavailable';

export class S3PurgeError extends Error {
  constructor(readonly code: S3PurgeErrorCode, readonly status?: number) {
    super(`s3 purge failed: ${code}${status ? ` (HTTP ${status})` : ''}`);
    this.name = 'S3PurgeError';
  }
  get retryable(): boolean {
    return ['s3_timeout', 's3_network', 's3_throttled', 's3_server_error', 's3_credentials_unavailable'].includes(this.code);
  }
}

const MAX_PAGES = 50;   // 50 × 1000 versions of ONE key is already absurd; stop rather than loop forever

const xmlDecode = (s: string) => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_m, d) => String.fromCharCode(Number(d)))
  .replace(/&#x([0-9a-fA-F]+);/g, (_m, h) => String.fromCharCode(parseInt(h, 16)))
  .replace(/&amp;/g, '&');
const tag = (xml: string, name: string): string | null => {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? xmlDecode(m[1]) : null;
};

/** Parse one ListObjectVersions page: every Version and DeleteMarker, plus the pagination markers. */
export function parseVersionListing(xml: string): {
  entries: { key: string; versionId: string }[]; truncated: boolean; nextKeyMarker: string | null; nextVersionIdMarker: string | null;
} {
  if (!/<ListVersionsResult[\s>]/.test(xml)) throw new S3PurgeError('s3_bad_listing');
  const entries: { key: string; versionId: string }[] = [];
  const re = /<(Version|DeleteMarker)>([\s\S]*?)<\/\1>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const key = tag(m[2], 'Key'); const versionId = tag(m[2], 'VersionId');
    if (key === null || versionId === null) throw new S3PurgeError('s3_bad_listing');
    entries.push({ key, versionId });
  }
  return {
    entries,
    truncated: tag(xml, 'IsTruncated') === 'true',
    nextKeyMarker: tag(xml, 'NextKeyMarker'),
    nextVersionIdMarker: tag(xml, 'NextVersionIdMarker'),
  };
}

async function send(t: S3PurgeTarget, method: 'GET' | 'DELETE', key: string, query: Record<string, string>): Promise<{ status: number; body: string }> {
  const f = t.fetchImpl ?? fetch;
  const sleep = t.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const retries = t.retries ?? 2;
  let wait = t.backoffMs ?? 200;
  let last: S3PurgeError | null = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) { await sleep(wait); wait *= 2; }
    let creds: S3Credentials;
    try { creds = await t.credentials(); } catch { last = new S3PurgeError('s3_credentials_unavailable'); continue; }
    const url = presignS3Url({
      method, region: t.region, bucket: t.bucket, key, query,
      accessKeyId: creds.accessKeyId, secretAccessKey: creds.secretAccessKey, sessionToken: creds.sessionToken,
      endpoint: t.endpoint ?? null, forcePathStyle: t.forcePathStyle, expiresSec: 60, now: t.now?.(),
    });
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), t.timeoutMs ?? 10_000);
    try {
      const res = await f(url, { method, signal: ac.signal });
      const body = await res.text();
      if (res.status === 429 || (res.status === 503 && /SlowDown/.test(body))) { last = new S3PurgeError('s3_throttled', res.status); continue; }
      if (res.status >= 500) { last = new S3PurgeError('s3_server_error', res.status); continue; }
      return { status: res.status, body };
    } catch (e) {
      last = new S3PurgeError((e as Error)?.name === 'AbortError' ? 's3_timeout' : 's3_network');
    } finally {
      clearTimeout(timer);
    }
  }
  throw last ?? new S3PurgeError('s3_network');
}

/**
 * Delete EVERY version of exactly `key` (and its delete markers). Missing object ⇒ `already_absent` (success).
 * Throws S3PurgeError (typed, key-free) on failure; `.retryable` says whether a later tick should try again.
 */
export async function purgeS3Object(t: S3PurgeTarget, key: string): Promise<S3PurgeResult> {
  if (!key) throw new Error('purgeS3Object: empty key');
  // 1. Collect the versions of exactly this key. The bucket root is the request path ('' key ⇒ "/").
  const versions: { versionId: string }[] = [];
  let keyMarker: string | null = null; let versionMarker: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const q: Record<string, string> = { versions: '', prefix: key };
    if (keyMarker) q['key-marker'] = keyMarker;
    if (versionMarker) q['version-id-marker'] = versionMarker;
    const r = await send(t, 'GET', '', q);
    if (r.status === 403) throw new S3PurgeError('s3_access_denied', 403);
    if (r.status !== 200) throw new S3PurgeError('s3_unexpected_status', r.status);
    const parsed = parseVersionListing(r.body);
    // prefix matching is a prefix: 'a/b.jpg' also lists 'a/b.jpg.bak'. Only the exact key is ours to delete.
    for (const e of parsed.entries) if (e.key === key) versions.push({ versionId: e.versionId });
    if (!parsed.truncated) break;
    keyMarker = parsed.nextKeyMarker; versionMarker = parsed.nextVersionIdMarker;
    // once the listing has moved past our key there is nothing more of it to find
    if (keyMarker !== null && keyMarker !== key) break;
    if (page === MAX_PAGES - 1) throw new S3PurgeError('s3_bad_listing');
  }
  if (versions.length === 0) return { outcome: 'already_absent', versionsDeleted: 0 };

  // 2. Delete each version. 204 (or 200) = deleted; 404 = someone beat us to it = fine.
  let deleted = 0;
  for (const v of versions) {
    const r = await send(t, 'DELETE', key, { versionId: v.versionId });
    if (r.status === 204 || r.status === 200) { deleted++; continue; }
    if (r.status === 404) continue;
    if (r.status === 403) throw new S3PurgeError('s3_access_denied', 403);
    throw new S3PurgeError('s3_unexpected_status', r.status);
  }
  return deleted > 0 ? { outcome: 'deleted', versionsDeleted: deleted } : { outcome: 'already_absent', versionsDeleted: 0 };
}
