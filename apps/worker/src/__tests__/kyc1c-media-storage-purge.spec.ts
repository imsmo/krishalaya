// apps/worker/src/__tests__/kyc1c-media-storage-purge.spec.ts · PC-56 KYC-1c (D-17).
// The purge job against an in-memory model of media_assets + media_storage_purge_evidence that evaluates the job's own
// predicates (the SQL text is asserted, the rows are simulated). Pins:
//   • a queued, soft-deleted row → every object deleted → one evidence row per object (key HASH, never the key) → purged;
//   • a missing object is success (`already_absent`), not a failure;
//   • an S3 error leaves the row queued with attempts+1, a typed error and a backoff — and no evidence;
//   • a LIVE row (not deleted, or not queued) is never handed to the purger — even if the SELECT were to return it;
//   • flag OFF ⇒ nothing deleted, said by name; no storage configured ⇒ refused by name;
//   • three consecutive failures abort the tick; a re-run is a no-op.
// Live proof against Postgres + a stub S3 on 127.0.0.1 is apps/api/src/modules/identity/__tests__/kyc1c-erased-gone.integration.spec.ts.
import { createHash, randomBytes } from 'node:crypto';
import { S3PurgeError } from '@krishalaya/storage';
import { JOBS } from '../registry';
import {
  mediaStoragePurgeJob, runMediaStoragePurge, purgeBackoffSeconds, MEDIA_PURGE_ABORT_AFTER, MEDIA_PURGE_FLAG,
} from '../jobs/media-storage-purge.job';
import { WorkerConfig } from '../config';

type Media = {
  id: string; s3_key: string; thumb_s3_key: string | null; deleted_at: Date | null;
  storage_purge_requested_at: Date | null; storage_purge_reason: string | null; storage_purged_at: Date | null;
  storage_purge_attempts: number; storage_purge_next_at: Date | null; storage_purge_last_error: string | null;
};
type Evidence = { media_asset_id: string; object_role: string; key_sha256: string; purge_reason: string; outcome: string; versions_deleted: number };
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

function media(id: string, over: Partial<Media> = {}): Media {
  return {
    id, s3_key: `t1/u-${id}/${id}.jpg`, thumb_s3_key: null, deleted_at: new Date(), storage_purge_requested_at: new Date(),
    storage_purge_reason: 'dsr_erasure', storage_purged_at: null, storage_purge_attempts: 0, storage_purge_next_at: null,
    storage_purge_last_error: null, ...over,
  };
}

function world(rows: Media[], opts: { flagOn?: boolean; selectIgnoresPredicate?: boolean } = {}) {
  const evidence: Evidence[] = [];
  const sqls: string[] = [];
  const eligible = (m: Media) => !!m.storage_purge_requested_at && !!m.deleted_at && !m.storage_purged_at;
  const client = {
    query: jest.fn(async (sql: string, p: unknown[] = []) => {
      const s = norm(sql); sqls.push(s);
      if (s.startsWith('SELECT (is_enabled')) {
        expect(p).toEqual([MEDIA_PURGE_FLAG]);
        return { rows: opts.flagOn === undefined || opts.flagOn ? [{ on: true }] : [{ on: false }], rowCount: 1 };
      }
      if (s.startsWith('SELECT count(*)::text AS pending')) {
        const q = rows.filter((m) => m.storage_purge_requested_at && !m.storage_purged_at);
        return { rows: [{ pending: String(q.length), stuck: String(q.filter((m) => m.storage_purge_attempts >= (p[0] as number)).length) }], rowCount: 1 };
      }
      if (s.startsWith('SELECT id, s3_key, thumb_s3_key')) {
        expect(s).toContain('storage_purge_requested_at IS NOT NULL AND deleted_at IS NOT NULL AND storage_purged_at IS NULL');
        const now = Date.now();
        const due = rows.filter((m) => (opts.selectIgnoresPredicate || eligible(m))
          && (!m.storage_purge_next_at || m.storage_purge_next_at.getTime() <= now));
        return { rows: due.map((m) => ({ ...m })), rowCount: due.length };
      }
      if (s.startsWith('SELECT object_role FROM media_storage_purge_evidence')) {
        const r = evidence.filter((e) => e.media_asset_id === p[0]).map((e) => ({ object_role: e.object_role }));
        return { rows: r, rowCount: r.length };
      }
      if (s.startsWith('INSERT INTO media_storage_purge_evidence')) {
        const [media_asset_id, object_role, key_sha256, purge_reason, outcome, versions_deleted] = p as [string, string, string, string, string, number];
        if (!evidence.some((e) => e.media_asset_id === media_asset_id && e.object_role === object_role)) {
          evidence.push({ media_asset_id, object_role, key_sha256, purge_reason, outcome, versions_deleted });
        }
        return { rows: [], rowCount: 1 };
      }
      if (s.startsWith('UPDATE media_assets SET storage_purged_at = now()')) {
        expect(s).toContain('storage_purge_requested_at IS NOT NULL AND deleted_at IS NOT NULL AND storage_purged_at IS NULL');
        const m = rows.find((x) => x.id === p[0] && eligible(x));
        if (m) { m.storage_purged_at = new Date(); m.storage_purge_last_error = null; m.storage_purge_next_at = null; }
        return { rows: [], rowCount: m ? 1 : 0 };
      }
      if (s.startsWith('UPDATE media_assets SET storage_purge_attempts = $2')) {
        const m = rows.find((x) => x.id === p[0] && eligible(x));
        if (m) {
          m.storage_purge_attempts = p[1] as number; m.storage_purge_last_error = p[2] as string;
          m.storage_purge_next_at = new Date(Date.now() + (p[3] as number) * 1000);
        }
        return { rows: [], rowCount: m ? 1 : 0 };
      }
      throw new Error(`unexpected SQL: ${s.slice(0, 80)}`);
    }),
  };
  const g = new Map<string, number>();
  const metrics = { setGauge: (n: string, v: number) => g.set(n, v), inc: jest.fn(), observe: jest.fn() };
  return { client, metrics, evidence, sqls, g };
}

describe('KYC-1c · media-storage-purge', () => {
  it('is registered, every 5 minutes', () => {
    expect(JOBS.map((j) => j.name)).toContain('media-storage-purge');
    expect(mediaStoragePurgeJob.intervalSec).toBe(300);
  });

  it('pending → deleted: every object of a queued row, one evidence row each (hash, never the key), then purged', async () => {
    const rows = [media('a', { thumb_s3_key: 't1/u-a/a.thumb.jpg' }), media('b', { storage_purge_reason: 'kyc_aadhaar_image' })];
    const w = world(rows);
    const purged: string[] = [];
    const purger = jest.fn(async (k: string) => { purged.push(k); return { outcome: 'deleted' as const, versionsDeleted: 2 }; });
    const r = await runMediaStoragePurge({ client: w.client as never, metrics: w.metrics as never, mediaPurger: purger });
    expect(r).toEqual({ status: 'ran', purged: 2, failed: 0, aborted: false, pending: 0 });
    expect(purged).toEqual(['t1/u-a/a.jpg', 't1/u-a/a.thumb.jpg', 't1/u-b/b.jpg']);
    expect(w.evidence).toEqual([
      { media_asset_id: 'a', object_role: 'original', key_sha256: sha('t1/u-a/a.jpg'), purge_reason: 'dsr_erasure', outcome: 'deleted', versions_deleted: 2 },
      { media_asset_id: 'a', object_role: 'thumbnail', key_sha256: sha('t1/u-a/a.thumb.jpg'), purge_reason: 'dsr_erasure', outcome: 'deleted', versions_deleted: 2 },
      { media_asset_id: 'b', object_role: 'original', key_sha256: sha('t1/u-b/b.jpg'), purge_reason: 'kyc_aadhaar_image', outcome: 'deleted', versions_deleted: 2 },
    ]);
    expect(JSON.stringify(w.evidence)).not.toContain('t1/u-');           // the key itself is never recorded
    expect(rows.every((m) => m.storage_purged_at)).toBe(true);
    expect(w.g.get('kv_media_purge_switched_off')).toBe(0);
    expect(w.g.get('kv_media_purge_pending')).toBe(0);
  });

  it('a missing object is success: already_absent evidence, row purged', async () => {
    const rows = [media('a')];
    const w = world(rows);
    const r = await runMediaStoragePurge({ client: w.client as never, metrics: w.metrics as never,
      mediaPurger: async () => ({ outcome: 'already_absent', versionsDeleted: 0 }) });
    expect(r).toMatchObject({ status: 'ran', purged: 1, failed: 0 });
    expect(w.evidence[0]).toMatchObject({ outcome: 'already_absent', versions_deleted: 0 });
    expect(rows[0].storage_purged_at).not.toBeNull();
  });

  it('an S3 error → retry later: attempts+1, typed error, backoff, NO evidence, still queued', async () => {
    const rows = [media('a')];
    const w = world(rows);
    const r = await runMediaStoragePurge({ client: w.client as never, metrics: w.metrics as never,
      mediaPurger: async () => { throw new S3PurgeError('s3_server_error', 500); } });
    expect(r).toMatchObject({ status: 'ran', purged: 0, failed: 1, pending: 1 });
    expect(w.evidence).toHaveLength(0);
    expect(rows[0]).toMatchObject({ storage_purged_at: null, storage_purge_attempts: 1, storage_purge_last_error: 's3_server_error' });
    expect(rows[0].storage_purge_next_at!.getTime()).toBeGreaterThan(Date.now() + 290_000);
    // backed off: the next tick does not retry it yet
    const again = jest.fn();
    await runMediaStoragePurge({ client: w.client as never, metrics: w.metrics as never, mediaPurger: again });
    expect(again).not.toHaveBeenCalled();
  });

  it('backoff doubles from 5 minutes and caps at 24 hours', () => {
    expect([1, 2, 3, 4].map(purgeBackoffSeconds)).toEqual([300, 600, 1200, 2400]);
    expect(purgeBackoffSeconds(30)).toBe(86_400);
  });

  it('never touches a non-erased object — even if the candidate SELECT misbehaved, the row guard holds', async () => {
    const live = media('live', { deleted_at: null, storage_purge_requested_at: null, storage_purge_reason: null });
    const deletedNotQueued = media('soft', { storage_purge_requested_at: null, storage_purge_reason: null });
    const queued = media('q');
    // honest SELECT
    const w = world([live, deletedNotQueued, queued]);
    const seen: string[] = [];
    await runMediaStoragePurge({ client: w.client as never, metrics: w.metrics as never,
      mediaPurger: async (k) => { seen.push(k); return { outcome: 'deleted', versionsDeleted: 1 }; } });
    expect(seen).toEqual([queued.s3_key]);
    expect(live.storage_purged_at).toBeNull();
    expect(deletedNotQueued.storage_purged_at).toBeNull();
    expect(w.evidence.map((e) => e.media_asset_id)).toEqual(['q']);
  });

  it('flag OFF → nothing deleted, nothing marked, said by name', async () => {
    const rows = [media('a')];
    const w = world(rows, { flagOn: false });
    const purger = jest.fn();
    const r = await runMediaStoragePurge({ client: w.client as never, metrics: w.metrics as never, mediaPurger: purger });
    expect(r).toEqual({ status: 'switched_off', reason: 'media_storage_purge_off', pending: 1 });
    expect(purger).not.toHaveBeenCalled();
    expect(rows[0].storage_purged_at).toBeNull();
    expect(w.g.get('kv_media_purge_switched_off')).toBe(1);
    expect(w.sqls.some((s) => /^(INSERT|UPDATE)/.test(s))).toBe(false);
  });

  it('no storage configured → refused by name, nothing marked purged', async () => {
    const rows = [media('a')];
    const w = world(rows);
    const r = await runMediaStoragePurge({ client: w.client as never, metrics: w.metrics as never });
    expect(r).toEqual({ status: 'refused', reason: 'storage_not_configured', pending: 1 });
    expect(rows[0].storage_purged_at).toBeNull();
    expect(w.g.get('kv_media_purge_storage_not_configured')).toBe(1);
  });

  it(`aborts the tick after ${MEDIA_PURGE_ABORT_AFTER} consecutive failures (the dependency is down)`, async () => {
    const rows = ['a', 'b', 'c', 'd', 'e'].map((id) => media(id));
    const w = world(rows);
    const purger = jest.fn(async () => { throw new S3PurgeError('s3_network'); });
    const r = await runMediaStoragePurge({ client: w.client as never, metrics: w.metrics as never, mediaPurger: purger });
    expect(r).toMatchObject({ status: 'ran', failed: MEDIA_PURGE_ABORT_AFTER, aborted: true });
    expect(purger).toHaveBeenCalledTimes(MEDIA_PURGE_ABORT_AFTER);
  });

  it('a resumed row does not delete an object that already has evidence; a second run is a no-op', async () => {
    const rows = [media('a', { thumb_s3_key: 't1/u-a/a.thumb.jpg' })];
    const w = world(rows);
    let n = 0;
    const flaky = async (k: string) => { if (++n === 2) throw new S3PurgeError('s3_timeout'); return { outcome: 'deleted' as const, versionsDeleted: 1, k }; };
    await runMediaStoragePurge({ client: w.client as never, metrics: w.metrics as never, mediaPurger: flaky });
    expect(w.evidence.map((e) => e.object_role)).toEqual(['original']);
    rows[0].storage_purge_next_at = null;                       // backoff elapsed
    const seen: string[] = [];
    await runMediaStoragePurge({ client: w.client as never, metrics: w.metrics as never,
      mediaPurger: async (k) => { seen.push(k); return { outcome: 'deleted', versionsDeleted: 1 }; } });
    expect(seen).toEqual(['t1/u-a/a.thumb.jpg']);
    expect(rows[0].storage_purged_at).not.toBeNull();
    const third = jest.fn();
    const r = await runMediaStoragePurge({ client: w.client as never, metrics: w.metrics as never, mediaPurger: third });
    expect(third).not.toHaveBeenCalled();
    expect(r).toMatchObject({ purged: 0, failed: 0, pending: 0 });
  });
});

describe('KYC-1c · worker S3 config (IRSA only in production)', () => {
  const prodBase = {
    NODE_ENV: 'production', // generated per run: a literal password here would itself be a committed (public) value, refused by SEC-7
    DATABASE_URL: `postgresql://kv_relay:${randomBytes(16).toString('hex')}@db.internal:5432/k?sslmode=require`,
    WEBHOOK_SIGNING_KEK: Buffer.alloc(32, 7).toString('base64'), S3_MEDIA_BUCKET: 'kv-media-prod',
  };
  it('production refuses a static S3 key or a custom endpoint', () => {
    expect(() => new WorkerConfig({ ...prodBase, S3_ACCESS_KEY_ID: 'AKIDSYNTH', S3_SECRET_ACCESS_KEY: 'x' })).toThrow(/IRSA/);
    expect(() => new WorkerConfig({ ...prodBase, S3_ENDPOINT: 'http://127.0.0.1:9000' })).toThrow(/S3_ENDPOINT/);
  });
  it('production with a bucket and no keys boots with IRSA (no static credentials)', () => {
    const c = new WorkerConfig(prodBase);
    expect(c.mediaStorage).toEqual({ bucket: 'kv-media-prod', region: 'ap-south-1', endpoint: null, forcePathStyle: false, staticCredentials: null });
  });
  it('no bucket ⇒ mediaStorage null (the job refuses by name)', () => {
    expect(new WorkerConfig({ NODE_ENV: 'test' }).mediaStorage).toBeNull();
  });
});
