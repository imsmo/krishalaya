# DPDP compliance dossier (P0-7)

Maps India's DPDP obligations to the built machinery, with the exact endpoints/jobs/tables, so the
data-protection sign-off is a verification — not a discovery. Endpoints are versioned under `/v1`.

> **Honest gap (flagged):** the request-handling + cooling-off + retention **logic is built** (in `apps/api`), but
> the `apps/worker` **runtime host that runs them on a schedule is a scaffold** (every file a stub). So the async
> completion steps (export-file generation, erasure after cooling-off, retention purge) won't fire until the
> **worker-runtime** build lands. Tracked as P0-9 in the backlog. Synchronous request intake + audit work today.

---

## 1. Consent (purpose-based, append-only)
- **Capture/read:** `GET /v1/consents`, `POST /v1/consents` (`consents.controller` → `consent.service`).
- **Store:** append-only consent records (`consents`, migration 0003) — never overwritten; withdrawal is a new row.
- **Purposes:** seeded in `db/seeds/core/0006_consent_purposes.sql`.
- **Audit:** every grant/withdraw writes `audit_log` in the same tx.

## 2. Data-subject requests — access / portability / erasure (DPDP §11–12)
- **Export (access/portability):** `POST /v1/privacy/export-requests` → queues a `data_export_jobs` row
  (`job_kind='user_dpdp_export'`); the export bundle is produced by the worker, downloadable via a TTL'd media link.
- **Deletion/erasure:** `POST /v1/privacy/deletion-requests` → opens a `data_subject_requests` row
  (`request_type='erasure'`) with a **90-day cooling-off** (`cooling_ends_at`).
- **Status:** `GET /v1/privacy/requests` (subject-scoped; token-resolved, no IDOR).
- **Cooling-off → erasure:** `dpdp-erasure-cooling.job` advances `open` erasure requests whose `cooling_ends_at`
  has elapsed to `in_progress` for the erasure pipeline. *(Runs on the worker — see gap above.)*
- **Admin oversight / approvals:** admin-api `compliance-ops` (migration 0034) governs DSR + breach workflows.

## 3. PII minimisation & masking (DPDP §8)
- **Typed numbers:** an Aadhaar/PAN/bank number typed into the platform is never stored raw — only a vault ref + the
  last 4, masked in every response (identity/kyc/payouts code; module unit suites; `app-config.security`). Since
  PC-56 KYC-1a (0254) an Aadhaar mask shows the **last four digits only** (`XXXXXXXX1234`); a mask that shows more
  (e.g. `1234XXXX5678`) is refused by the API and by the database.
- **Document images (corrected 2026-12-05, PC-56 KYC-1a; storage purge built in PC-56 KYC-1c, 0256).** Until 0254 a member or
  the desk could upload an **Aadhaar card image** as a KYC document; that image carries the full number. 0254 refuses any NEW
  Aadhaar image (API `AADHAAR_IMAGE_REFUSED` + a database trigger). KYC-1c (0256) soft-deletes the images ALREADY stored and queues
  them for storage deletion (reason `kyc_aadhaar_image`; the count is printed when 0256 runs).
- **Erased files are deleted from storage — WHILE THE KILL SWITCH IS ON.** DPDP erasure soft-deletes a person's media rows and
  queues their objects (`media_assets.storage_purge_requested_at`). The worker job **`media-storage-purge`** (every 5 min) deletes
  **every version** of each queued object and its thumbnail (the media bucket is versioned; deleting only the current version would
  leave the bytes), through the one delete path in `packages/storage`, with the worker's **IRSA** role (a worker-only IAM policy
  holds `s3:ListBucketVersions` + `s3:DeleteObjectVersion`; production refuses static S3 keys). Evidence: one row per object in
  `media_storage_purge_evidence` — the SHA-256 of the key (never the key, never content), outcome `deleted` / `already_absent`,
  versions deleted, when; UPDATE/DELETE/TRUNCATE refused by trigger. Failures retry with backoff (5 min → 24 h) and page after five
  (`ops/alerts/privacy-alerts.yml`, runbook `ops/runbooks/media-purge-failing.md`).
  **The flag `media_storage_purge` is OFF by default.** While it is OFF, an erasure is **INCOMPLETE for files**: they are
  soft-deleted and never presigned again, but the objects still exist — and the job says so by name every tick
  (`switched_off`, gauge `kv_media_purge_switched_off`). The privacy notice must not promise file deletion until it is ON.
- **The payout provider forgets an erased person (KYC-1c, D-18).** The erasure queues each RazorpayX fund account of the person
  (`payout_provider_erasures`) before our vault reference is destroyed; the api job `payout-provider-forget` deactivates each with
  the documented call (`PATCH /v1/fund_accounts/:id {"active": false}`; an unknown id reads `already_gone`). The RazorpayX
  **contact is NOT deactivated** — RazorpayX documents no such call — and that is recorded as a refusal by name
  (`dsr_erasure_actions` class `razorpayx_contacts`, action `refused`, `contact_deactivation_undocumented`).
- **Open (not built in KYC-1c, founder D-9):** duplicate-identity detection across organisations (the same PAN/Aadhaar mask held by
  two people) and a **retention schedule for KYC records** (how long a verified document and its scan are kept after the
  relationship ends) are NOT built. Both are lawyer/founder items; until they exist a KYC scan is kept until the person's erasure.
- PII / OTP / tokens are **never logged** (proven for SMS by `sms-provider.spec.ts`; structured logs carry
  `request_id` only).

## 4. Retention (DPDP storage-limitation)
- **Policy table:** `data_retention_policies` (migration 0015) — per-table `active_months` / `archive_months` /
  `legal_basis` / `action` (archive|anonymise|delete|keep_forever). Examples: GST 7yr, RBI 10yr, DPDP minimisation.
- **Enforcement job:** `retention-enforcer` purges/anonymises per policy. **(Currently a worker stub — flagged.)**
- **Partition archival:** time-partitioned tables roll to S3 parquet via the archive-partitions job.

## 5. Breach notification (DPDP §8(6))
- `data_breaches` (migration 0034) + admin-api `compliance-ops` breach state machine. Runbook:
  `ops/runbooks/tenant-leak-suspected.md` (detection → contain → notify Data Protection Board + affected users).

## 6. Live verification (run against a real account)
`db/prod/dpdp-verify.sh` exercises the subject-facing flow end-to-end:
request an export → confirm a `data_export_jobs` row → request deletion → confirm an erasure DSR with a
cooling-off date → read status. (Async completion is worker-dependent — the script notes this.)

## Sign-off checklist (record date + signer)
- [ ] Consent capture + withdrawal verified (append-only).
- [ ] Export + deletion requests accepted; DSR rows + cooling-off correct.
- [ ] No raw Aadhaar/PAN/bank in any response or log (sampled).
- [ ] Retention policies seeded with legal bases; **enforcement job running** (needs worker-runtime).
- [ ] Breach runbook rehearsed; DPB notification path identified.
- [ ] Data-protection officer / legal sign-off recorded here.
