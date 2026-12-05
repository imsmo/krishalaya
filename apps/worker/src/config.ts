// apps/worker/src/config.ts · the ONLY place process.env is read in the worker. Fail-closed (§4): in production
// the scheduler refuses to start without a kv_relay DB URL or with a dev/default password. The worker runs the
// outbox relay + cross-tenant sweeps, so it connects as the BYPASSRLS `kv_relay` role (migration 0018) — NEVER kv_app.
// PC-56 TENANT-13a (F-10): WEBHOOK_SIGNING_KEK is resolved HERE, once — production without it refuses to start (the old job quietly
// set a "delivery disabled" gauge and returned, so a worker that could not sign looked healthy). Outside production the documented
// development key (core/secrets envelope, identical in the API) stands in.
import { resolveKek } from './jobs/webhook/secret-envelope';
import { publicSecretProblems } from './known-public-secrets.generated';

/** The raw environment as strings (process.env, or a test's object) — for the published-secret check. */
function stringEnv(raw: Record<string, unknown>): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(raw)) out[k] = typeof v === 'string' ? v : undefined;
  return out;
}
export interface WorkerEnv {
  NODE_ENV: 'development' | 'test' | 'staging' | 'production';
  DATABASE_URL: string;        // kv_relay
  REDIS_URL: string;
  METRICS_PORT: number;
  TICK_INTERVAL_MS: number;
  STATEMENT_TIMEOUT_MS: number;
}

/** PC-56 KYC-1c (D-17): where erased media is deleted from. `staticCredentials` exist for local MinIO / the test stub
 *  ONLY — production refuses them (and a custom endpoint) at boot: the worker's S3 identity is its IRSA role. */
export interface MediaStorageConfig {
  bucket: string;
  region: string;
  endpoint: string | null;
  forcePathStyle: boolean;
  staticCredentials: { accessKeyId: string; secretAccessKey: string } | null;
}

export class WorkerConfig {
  readonly env: WorkerEnv;
  /** The 32-byte KEK that opens webhook signing secrets (never logged). */
  readonly webhookKek: Buffer;
  /** PC-56 KYC-1c: null ⇒ no S3_MEDIA_BUCKET — the purge job then refuses by name (`storage_not_configured`), it never
   *  pretends to have deleted anything. */
  readonly mediaStorage: MediaStorageConfig | null;
  constructor(raw: Record<string, unknown> = process.env) {
    this.env = {
      NODE_ENV: (String(raw.NODE_ENV ?? 'development') as WorkerEnv['NODE_ENV']),
      DATABASE_URL: String(raw.DATABASE_URL ?? ''),
      REDIS_URL: String(raw.REDIS_URL ?? ''),
      METRICS_PORT: Number(raw.METRICS_PORT ?? 9090),
      TICK_INTERVAL_MS: Number(raw.WORKER_TICK_INTERVAL_MS ?? 15000),
      STATEMENT_TIMEOUT_MS: Number(raw.WORKER_STATEMENT_TIMEOUT_MS ?? 120000),
    };
    const bucket = String(raw.S3_MEDIA_BUCKET ?? '').trim();
    const keyId = String(raw.S3_ACCESS_KEY_ID ?? ''); const secret = String(raw.S3_SECRET_ACCESS_KEY ?? '');
    this.mediaStorage = bucket ? {
      bucket,
      region: String(raw.AWS_REGION ?? 'ap-south-1'),
      endpoint: raw.S3_ENDPOINT ? String(raw.S3_ENDPOINT) : null,
      forcePathStyle: String(raw.S3_FORCE_PATH_STYLE ?? '') === 'true',
      staticCredentials: keyId && secret ? { accessKeyId: keyId, secretAccessKey: secret } : null,
    } : null;
    this.assertProductionSecurity(raw);
    try { this.webhookKek = resolveKek(raw.WEBHOOK_SIGNING_KEK as string | undefined, this.isProd); }
    catch (e) { throw new Error(`FATAL: insecure worker config -> ${(e as Error).message}`); }
  }
  get isProd() { return this.env.NODE_ENV === 'production'; }
  private assertProductionSecurity(raw: Record<string, unknown>): void {
    if (this.env.NODE_ENV !== 'production') return;
    const problems: string[] = [];
    const url = this.env.DATABASE_URL;
    if (!url) problems.push('DATABASE_URL must be set (kv_relay role)');
    else {
      if (/@(localhost|127\.0\.0\.1|::1)[:/]/.test(url)) problems.push('DATABASE_URL must not point at localhost in production');
      if (/:(postgres|password|dev|changeme|admin|secret)@/i.test(url)) problems.push('DATABASE_URL must use a strong, non-default password');
      if (/sslmode=disable/i.test(url)) problems.push('DATABASE_URL must require TLS (sslmode=require)');
      if (!/kv_relay/.test(url)) problems.push('worker must connect as kv_relay (the BYPASSRLS relay role), not kv_app');
    }
    // PC-56 KYC-1c (D-17): the worker deletes erased media with its IRSA role — a static key in production would be a
    // long-lived credential able to delete object versions, and a custom endpoint would send deletes somewhere else.
    if (raw.S3_ACCESS_KEY_ID || raw.S3_SECRET_ACCESS_KEY) problems.push('S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY must not be set in production (S3 uses the pod IRSA role)');
    if (raw.S3_ENDPOINT) problems.push('S3_ENDPOINT must not be set in production (AWS S3 only)');
    // PC-56 SEC-7: any secret whose value was ever committed to this PUBLIC repository (dev passwords, examples).
    problems.push(...publicSecretProblems(stringEnv(raw)));
    if (problems.length) throw new Error(`FATAL: insecure worker config -> ${problems.join('; ')}`);
  }
}
