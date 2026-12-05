// apps/worker/src/jobs/media-storage-purge.job.ts · PC-56 KYC-1c (D-17) — ERASED MEDIA IS ACTUALLY GONE.
//
// Before this job, DPDP erasure (0245) soft-deleted a person's media rows and QUEUED their objects
// (media_assets.storage_purge_requested_at) — and nothing ever deleted the bytes. This job does:
//
//   * WHAT IT TOUCHES: only rows that are soft-deleted AND queued (`deleted_at IS NOT NULL AND
//     storage_purge_requested_at IS NOT NULL`, CHECK ck_media_purge_only_deleted makes the second imply the first) and
//     not yet purged. Today the queue is filled by the erasure executor (reason `dsr_erasure`: the person's photos, KYC
//     scans, documents) and by 0256 (reason `kyc_aadhaar_image`: Aadhaar card images stored before 0254 refused them).
//     A live object is never a candidate — the predicate is repeated on every UPDATE as a second lock.
//   * HOW: each object (the original `s3_key`, and the `thumb_s3_key` thumbnail when one exists) is deleted through
//     packages/storage `purgeS3Object`: every VERSION of exactly that key (the bucket is versioned), missing = success.
//   * EVIDENCE: one row per object in `media_storage_purge_evidence` (0256; INSERT-only for kv_relay, UPDATE/DELETE/
//     TRUNCATE refused by trigger): the SHA-256 of the key — never the key, never content — the outcome
//     (`deleted` | `already_absent`), how many versions went, and when. Then `storage_purged_at` is set.
//   * RETRIES: a failed object leaves the row queued with attempts+1, a typed `storage_purge_last_error`
//     (`s3_timeout`, `s3_access_denied`, …) and `storage_purge_next_at` backed off exponentially (5 min → 24 h). Three
//     consecutive failures abort the tick (the dependency is down; stop hammering it). Rows past STUCK_ATTEMPTS raise
//     `kv_media_purge_stuck` → ops/alerts/privacy-alerts.yml → ops/runbooks/media-purge-failing.md.
//   * KILL SWITCH: flag `media_storage_purge` (0256, default OFF, platform-wide: ON only when enabled at 100 % with no
//     targeting rules). OFF ⇒ nothing is deleted, the queue is left intact, and the job SAYS SO BY NAME
//     (`switched_off: media_storage_purge`, gauge kv_media_purge_switched_off=1) instead of looking healthy.
//   * No S3 configured (no S3_MEDIA_BUCKET) ⇒ refused by name (`storage_not_configured`), nothing marked purged.
//
// Idempotent: a re-run finds nothing due; an interrupted row resumes object by object (evidence is UNIQUE per
// (media, object role), and an object with evidence is not deleted again).
import { createHash } from 'node:crypto';
import { S3PurgeError } from '@krishalaya/storage';
import { Job, JobCtx, MediaPurger } from './index';

export const MEDIA_PURGE_FLAG = 'media_storage_purge';
export const MEDIA_PURGE_BATCH = 100;
export const MEDIA_PURGE_STUCK_ATTEMPTS = 5;
export const MEDIA_PURGE_ABORT_AFTER = 3;          // consecutive failures in one tick

/** Backoff before the next try after `attempts` failures: 5 min, 10, 20, … capped at 24 h. */
export function purgeBackoffSeconds(attempts: number): number {
  return Math.min(300 * 2 ** Math.max(0, attempts - 1), 86_400);
}

export type MediaPurgeReport =
  | { status: 'switched_off'; reason: 'media_storage_purge_off'; pending: number }
  | { status: 'refused'; reason: 'storage_not_configured'; pending: number }
  | { status: 'ran'; purged: number; failed: number; aborted: boolean; pending: number };

interface DueRow { id: string; s3_key: string; thumb_s3_key: string | null; storage_purge_reason: string; storage_purge_attempts: number }

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

async function flagOn(client: JobCtx['client']): Promise<boolean> {
  const r = await client.query<{ on: boolean }>(
    `SELECT (is_enabled AND rollout_pct >= 100 AND rules = '{}'::jsonb) AS on
       FROM feature_flags WHERE key = $1 AND deleted_at IS NULL`, [MEDIA_PURGE_FLAG]);
  return r.rows[0]?.on === true;
}

async function gauges(ctx: JobCtx): Promise<number> {
  const r = await ctx.client.query<{ pending: string; stuck: string }>(
    `SELECT count(*)::text AS pending,
            count(*) FILTER (WHERE storage_purge_attempts >= $1)::text AS stuck
       FROM media_assets
      WHERE storage_purge_requested_at IS NOT NULL AND storage_purged_at IS NULL`, [MEDIA_PURGE_STUCK_ATTEMPTS]);
  const pending = Number(r.rows[0]?.pending ?? 0);
  ctx.metrics.setGauge('kv_media_purge_pending', pending);
  ctx.metrics.setGauge('kv_media_purge_stuck', Number(r.rows[0]?.stuck ?? 0));
  return pending;
}

/** One tick. Exported (and returning a report) so the tests — unit and the api integration — can read what it did. */
export async function runMediaStoragePurge(ctx: JobCtx): Promise<MediaPurgeReport> {
  const { client, metrics } = ctx;
  if (!(await flagOn(client))) {
    metrics.setGauge('kv_media_purge_switched_off', 1);
    return { status: 'switched_off', reason: 'media_storage_purge_off', pending: await gauges(ctx) };
  }
  metrics.setGauge('kv_media_purge_switched_off', 0);
  const purger: MediaPurger | undefined = ctx.mediaPurger;
  if (!purger) {
    metrics.setGauge('kv_media_purge_storage_not_configured', 1);
    return { status: 'refused', reason: 'storage_not_configured', pending: await gauges(ctx) };
  }
  metrics.setGauge('kv_media_purge_storage_not_configured', 0);

  const due = await client.query<DueRow>(
    `SELECT id, s3_key, thumb_s3_key, storage_purge_reason, storage_purge_attempts
       FROM media_assets
      WHERE storage_purge_requested_at IS NOT NULL AND deleted_at IS NOT NULL AND storage_purged_at IS NULL
        AND (storage_purge_next_at IS NULL OR storage_purge_next_at <= now())
      ORDER BY storage_purge_next_at NULLS FIRST, storage_purge_requested_at, id
      LIMIT ${MEDIA_PURGE_BATCH}`);

  let purged = 0; let failed = 0; let consecutive = 0; let aborted = false;
  for (const row of due.rows) {
    if (consecutive >= MEDIA_PURGE_ABORT_AFTER) { aborted = true; break; }
    try {
      await purgeRow(client, purger, row);
      purged++; consecutive = 0;
      metrics.inc('kv_media_purge_objects_total', { reason: row.storage_purge_reason });
    } catch (e) {
      failed++; consecutive++;
      const code = e instanceof S3PurgeError ? e.code : 'internal_error';
      const attempts = row.storage_purge_attempts + 1;
      await client.query(
        `UPDATE media_assets
            SET storage_purge_attempts = $2, storage_purge_last_error = $3,
                storage_purge_next_at = now() + make_interval(secs => $4)
          WHERE id = $1 AND storage_purge_requested_at IS NOT NULL AND deleted_at IS NOT NULL AND storage_purged_at IS NULL`,
        [row.id, attempts, code, purgeBackoffSeconds(attempts)]);
      metrics.inc('kv_media_purge_failures_total', { code });
    }
  }
  if (aborted) metrics.inc('kv_media_purge_ticks_aborted_total');
  return { status: 'ran', purged, failed, aborted, pending: await gauges(ctx) };
}

async function purgeRow(client: JobCtx['client'], purger: MediaPurger, row: DueRow): Promise<void> {
  const objects: { role: 'original' | 'thumbnail'; key: string }[] = [{ role: 'original', key: row.s3_key }];
  if (row.thumb_s3_key && row.thumb_s3_key !== row.s3_key) objects.push({ role: 'thumbnail', key: row.thumb_s3_key });
  const done = await client.query<{ object_role: string }>(
    `SELECT object_role FROM media_storage_purge_evidence WHERE media_asset_id = $1`, [row.id]);
  const already = new Set(done.rows.map((r) => r.object_role));
  for (const o of objects) {
    if (already.has(o.role)) continue;                 // resumed row: this object is already gone and evidenced
    const res = await purger(o.key);                   // throws S3PurgeError on failure — nothing recorded
    await client.query(
      `INSERT INTO media_storage_purge_evidence
         (media_asset_id, object_role, key_sha256, purge_reason, outcome, versions_deleted, deleted_at)
       VALUES ($1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (media_asset_id, object_role) DO NOTHING`,
      [row.id, o.role, sha256(o.key), row.storage_purge_reason, res.outcome, res.versionsDeleted]);
  }
  await client.query(
    `UPDATE media_assets
        SET storage_purged_at = now(), storage_purge_last_error = NULL, storage_purge_next_at = NULL
      WHERE id = $1 AND storage_purge_requested_at IS NOT NULL AND deleted_at IS NOT NULL AND storage_purged_at IS NULL`,
    [row.id]);
}

export const mediaStoragePurgeJob: Job = {
  name: 'media-storage-purge',
  intervalSec: 300,
  async run(ctx: JobCtx) { await runMediaStoragePurge(ctx); },
};
