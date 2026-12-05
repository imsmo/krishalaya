// test/helpers/kyc1c-stubs.ts · PC-56 KYC-1c · STUB VENDORS ON 127.0.0.1 (no real network, ever).
//
//  • startS3Stub() — a VERSIONED S3 bucket, path-style, speaking exactly the two calls the purge path makes:
//      GET    /<bucket>/?versions&prefix=<key>        → ListVersionsResult XML (Version + DeleteMarker entries)
//      DELETE /<bucket>/<key>?versionId=<id>          → 204 (a missing version → 204 too, as S3 does)
//    Every request is recorded (method, key, versionId) so a test can prove WHICH objects were deleted. The signature is not
//    verified (this is not AWS); the request must carry X-Amz-Signature (it was presigned).
//    PC-56 FOLLOW-1c adds, for the IRSA round trip:
//      PUT    /<bucket>/<key>                          → 200 (stores the body as a new version)
//      GET    /<bucket>/<key>                          → 200 with the latest version's body; 404 NoSuchKey
//    and an optional `credentials` option. When given, EVERY request is checked as S3 checks a presigned URL made with
//    temporary credentials: the key id must be the configured one, the X-Amz-Security-Token must be present and equal
//    to the configured session token (S3: a temporary key without its token is refused), the URL must not have expired
//    (X-Amz-Date + X-Amz-Expires), and the signature must re-compute over the query as received. The re-computation uses
//    packages/storage's own presigner (so it proves the URL is self-consistent and the token is INSIDE the signed query
//    — a stripped or swapped token fails — not that the signer matches AWS byte-for-byte; the AWS worked examples in
//    packages/storage's presigner spec do that). Refusals answer 403 with an S3-shaped <Error><Code>.
//  • startRazorpayXFundAccountsStub() — PATCH /v1/fund_accounts/:id with body {"active": false}, as the brief records it from the public
//    docs: a known id answers the fund account entity with active:false; an unknown id answers 400 "… is not a valid id".
// Every key, id and name here is synthetic.
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { presignS3Url } from '@krishalaya/storage';

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => { let s = ''; req.on('data', (c) => (s += c)); req.on('end', () => resolve(s)); });
}
async function listen(server: Server): Promise<string> {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export interface S3Call { method: string; key: string; versionId: string | null; signed: boolean; refused?: string }
export interface S3StubCredentials { accessKeyId: string; secretAccessKey: string; sessionToken?: string }
export interface S3Stub {
  url: string; bucket: string; calls: S3Call[];
  /** key → its versions (oldest first); a DELETE of a version removes it */
  objects: Map<string, string[]>;
  put(key: string, versions?: number): void;
  /** FOLLOW-1c: the stored bytes of a version (PUT through a presigned URL). */
  bodies: Map<string, Buffer>;
  close(): Promise<void>;
}

/** FOLLOW-1c: why a presigned request would be refused by S3 under `creds`, or null when it would be accepted. */
function presignRefusal(method: string, u: URL, bucket: string, key: string, baseUrl: string, creds: S3StubCredentials): string | null {
  const q = u.searchParams;
  const cred = q.get('X-Amz-Credential') ?? '';
  const [keyId, date, region] = cred.split('/');
  if (keyId !== creds.accessKeyId) return 'InvalidAccessKeyId';
  const token = q.get('X-Amz-Security-Token');
  if ((creds.sessionToken ?? null) !== token) return 'InvalidToken';
  const amz = q.get('X-Amz-Date') ?? '';
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(amz);
  if (!m || date !== amz.slice(0, 8)) return 'AuthorizationQueryParametersError';
  const signedAt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
  const expiresSec = Number(q.get('X-Amz-Expires'));
  if (!Number.isInteger(expiresSec) || expiresSec < 1 || expiresSec > 604800) return 'AuthorizationQueryParametersError';
  if (Date.now() > signedAt.getTime() + expiresSec * 1000) return 'AccessDenied (Request has expired)';
  const extra: Record<string, string> = {};
  for (const [k, v] of q.entries()) if (!k.startsWith('X-Amz-')) extra[k] = v;
  const expected = presignS3Url({
    method: method as 'PUT' | 'GET' | 'DELETE', region, bucket, key, accessKeyId: creds.accessKeyId, secretAccessKey: creds.secretAccessKey,
    sessionToken: token ?? undefined, endpoint: baseUrl, forcePathStyle: true, expiresSec, now: signedAt, query: extra,
  });
  if (new URL(expected).searchParams.get('X-Amz-Signature') !== q.get('X-Amz-Signature')) return 'SignatureDoesNotMatch';
  return null;
}

export async function startS3Stub(bucket = 'kv-itest-media', opts: { credentials?: S3StubCredentials } = {}): Promise<S3Stub> {
  const objects = new Map<string, string[]>();
  const bodies = new Map<string, Buffer>();
  const calls: S3Call[] = [];
  let seq = 0;
  let baseUrl = '';
  const server = createServer(async (req, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    await new Promise<void>((resolve) => { req.on('data', (c: Buffer) => chunks.push(c)); req.on('end', () => resolve()); });
    const raw = Buffer.concat(chunks);
    const u = new URL(req.url ?? '/', 'http://stub');
    const signed = u.searchParams.has('X-Amz-Signature');
    const path = decodeURIComponent(u.pathname);
    if (!path.startsWith(`/${bucket}/`)) { res.writeHead(404); res.end('<Error><Code>NoSuchBucket</Code></Error>'); return; }
    const key = path.slice(bucket.length + 2);
    if (opts.credentials) {
      const refused = signed ? presignRefusal(req.method ?? '', u, bucket, key, baseUrl, opts.credentials) : 'AccessDenied (not signed)';
      if (refused) {
        calls.push({ method: req.method ?? '', key, versionId: null, signed, refused });
        res.writeHead(403, { 'content-type': 'application/xml' });
        res.end(`<Error><Code>${refused.split(' ')[0]}</Code></Error>`);
        return;
      }
    }
    if (req.method === 'PUT' && key) {
      const v = `v${++seq}`;
      objects.set(key, [...(objects.get(key) ?? []), v]);
      bodies.set(v, raw);
      calls.push({ method: 'PUT', key, versionId: v, signed });
      res.writeHead(200, { etag: `"${v}"`, 'x-amz-version-id': v }); res.end();
      return;
    }
    if (req.method === 'GET' && key && !u.searchParams.has('versions')) {
      const vs = objects.get(key) ?? [];
      const latest = vs[vs.length - 1];
      calls.push({ method: 'GET', key, versionId: latest ?? null, signed });
      if (!latest) { res.writeHead(404, { 'content-type': 'application/xml' }); res.end('<Error><Code>NoSuchKey</Code></Error>'); return; }
      const body = bodies.get(latest) ?? Buffer.alloc(0);
      res.writeHead(200, { 'content-length': String(body.length), 'x-amz-version-id': latest }); res.end(body);
      return;
    }
    if (req.method === 'GET' && key === '' && u.searchParams.has('versions')) {
      calls.push({ method: 'LIST', key: u.searchParams.get('prefix') ?? '', versionId: null, signed });
      const prefix = u.searchParams.get('prefix') ?? '';
      const entries = [...objects.entries()].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b))
        .flatMap(([k, vs]) => [...vs].reverse().map((v) => `<Version><Key>${xmlEsc(k)}</Key><VersionId>${v}</VersionId></Version>`));
      res.writeHead(200, { 'content-type': 'application/xml' });
      res.end(`<?xml version="1.0" encoding="UTF-8"?><ListVersionsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>${bucket}</Name>`
        + `<Prefix>${xmlEsc(prefix)}</Prefix><IsTruncated>false</IsTruncated>${entries.join('')}</ListVersionsResult>`);
      return;
    }
    if (req.method === 'DELETE' && key) {
      const versionId = u.searchParams.get('versionId');
      calls.push({ method: 'DELETE', key, versionId, signed });
      const vs = objects.get(key) ?? [];
      const left = vs.filter((v) => v !== versionId);
      if (left.length) objects.set(key, left); else objects.delete(key);
      res.writeHead(204); res.end();
      return;
    }
    res.writeHead(400); res.end('<Error><Code>NotImplementedByStub</Code></Error>');
  });
  const url = await listen(server);
  baseUrl = url;
  return {
    url, bucket, calls, objects, bodies,
    put(key: string, versions = 1) { objects.set(key, Array.from({ length: versions }, () => `v${++seq}`)); },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

export interface RzpCall { method: string; path: string; auth: string | undefined; body: any }
export interface RazorpayXFundAccountsStub { url: string; calls: RzpCall[]; known: Set<string>; close(): Promise<void> }

export async function startRazorpayXFundAccountsStub(): Promise<RazorpayXFundAccountsStub> {
  const calls: RzpCall[] = []; const known = new Set<string>();
  const server = createServer(async (req, res) => {
    const raw = await readBody(req);
    let body: any = null; try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
    calls.push({ method: req.method ?? '', path: req.url ?? '', auth: req.headers.authorization, body });
    const m = /^\/v1\/fund_accounts\/([^/?]+)$/.exec(req.url ?? '');
    res.setHeader('content-type', 'application/json');
    if (req.method === 'PATCH' && m) {
      const id = decodeURIComponent(m[1]);
      if (!known.has(id)) { res.writeHead(400); res.end(JSON.stringify({ error: { code: 'BAD_REQUEST_ERROR', description: `${id} is not a valid id` } })); return; }
      if (!body || body.active !== false) { res.writeHead(400); res.end(JSON.stringify({ error: { code: 'BAD_REQUEST_ERROR', description: 'active is required' } })); return; }
      res.writeHead(200); res.end(JSON.stringify({ id, entity: 'fund_account', account_type: 'bank_account', active: false })); return;
    }
    res.writeHead(404); res.end(JSON.stringify({ error: { code: 'BAD_REQUEST_ERROR', description: 'The requested URL was not found on the server.' } }));
  });
  const url = await listen(server);
  return { url, calls, known, close: () => new Promise<void>((r) => server.close(() => r())) };
}
