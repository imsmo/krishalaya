// test/helpers/kyc1c-stubs.ts · PC-56 KYC-1c · STUB VENDORS ON 127.0.0.1 (no real network, ever).
//
//  • startS3Stub() — a VERSIONED S3 bucket, path-style, speaking exactly the two calls the purge path makes:
//      GET    /<bucket>/?versions&prefix=<key>        → ListVersionsResult XML (Version + DeleteMarker entries)
//      DELETE /<bucket>/<key>?versionId=<id>          → 204 (a missing version → 204 too, as S3 does)
//    Every request is recorded (method, key, versionId) so a test can prove WHICH objects were deleted. The signature is not
//    verified (this is not AWS); the request must carry X-Amz-Signature (it was presigned).
//  • startRazorpayXFundAccountsStub() — PATCH /v1/fund_accounts/:id with body {"active": false}, as the brief records it from the public
//    docs: a known id answers the fund account entity with active:false; an unknown id answers 400 "… is not a valid id".
// Every key, id and name here is synthetic.
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => { let s = ''; req.on('data', (c) => (s += c)); req.on('end', () => resolve(s)); });
}
async function listen(server: Server): Promise<string> {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export interface S3Call { method: string; key: string; versionId: string | null; signed: boolean }
export interface S3Stub {
  url: string; bucket: string; calls: S3Call[];
  /** key → its versions (oldest first); a DELETE of a version removes it */
  objects: Map<string, string[]>;
  put(key: string, versions?: number): void;
  close(): Promise<void>;
}

export async function startS3Stub(bucket = 'kv-itest-media'): Promise<S3Stub> {
  const objects = new Map<string, string[]>();
  const calls: S3Call[] = [];
  let seq = 0;
  const server = createServer(async (req, res: ServerResponse) => {
    await readBody(req);
    const u = new URL(req.url ?? '/', 'http://stub');
    const signed = u.searchParams.has('X-Amz-Signature');
    const path = decodeURIComponent(u.pathname);
    if (!path.startsWith(`/${bucket}/`)) { res.writeHead(404); res.end('<Error><Code>NoSuchBucket</Code></Error>'); return; }
    const key = path.slice(bucket.length + 2);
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
  return {
    url, bucket, calls, objects,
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
