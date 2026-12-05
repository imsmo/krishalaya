// apps/worker/src/jobs/index.ts · a Job = a pg-native operational task. ctx gives a client (already under the
// job's advisory lock + statement timeout) + the metrics registry. Jobs are idempotent + bounded (LIMIT/cap).
import { PoolClient } from 'pg';
import { WorkerMetrics } from '../metrics';
import type { S3PurgeResult } from '@krishalaya/storage';

// PC-56 TENANT-13a: `secrets` carries key material a job needs, resolved ONCE at boot by WorkerConfig (which refuses to start in
// production without it) — never read from process.env inside a job, never a silent "disabled".
export interface JobSecrets { webhookKek: Buffer }
// PC-56 KYC-1c (D-17): `mediaPurger` deletes every version of ONE storage key (packages/storage purgeS3Object, built at
// boot from WorkerConfig.mediaStorage + the IRSA credential chain). Absent ⇒ storage not configured; the purge job says so.
export type MediaPurger = (key: string) => Promise<S3PurgeResult>;
export interface JobCtx { client: PoolClient; metrics: WorkerMetrics; secrets?: JobSecrets; mediaPurger?: MediaPurger }
export interface Job { name: string; intervalSec: number; run(ctx: JobCtx): Promise<void> }
