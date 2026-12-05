# Runbook: an erasure's tail is not finishing — erased files still in storage, or a RazorpayX fund account still active

**Page source:** `MediaPurgeRepeatedlyFailing`, `MediaPurgeStorageNotConfigured` (page); `MediaPurgeSwitchedOffWithQueue`,
`PayoutProviderForgetFailing` (ticket) — ops/alerts/privacy-alerts.yml. PC-56 KYC-1c (D-17, D-18).

DPDP erasure (migration 0245's executor) erases the person's rows at once. Two things run AFTER it:

| Tail | Who | Queue | Evidence |
|---|---|---|---|
| Delete the erased files (photos, KYC scans, documents; and the Aadhaar card images stored before 0254 refused them) — **every version**, the bucket is versioned | apps/worker job `media-storage-purge` (every 5 min), kill switch flag `media_storage_purge` (default OFF) | `media_assets` rows with `storage_purge_requested_at` set and `storage_purged_at` NULL | `media_storage_purge_evidence`: one row per object — the SHA-256 of the key, outcome (`deleted` / `already_absent`), versions deleted, when. Never the key, never content. |
| Deactivate the person's RazorpayX fund account(s) (`PATCH /v1/fund_accounts/:id {"active": false}`) | apps/api scheduled job `payout-provider-forget` (every 5 min) | `payout_provider_erasures` rows with status `pending` | the same table (`deactivated` / `already_gone` / `provider_refused`) and, once every row of a request is final, `dsr_erasure_actions` classes `razorpayx_fund_accounts` and `razorpayx_contacts` |

**The RazorpayX CONTACT is not deactivated** — RazorpayX documents no contact-deactivation call, so we refuse by name
(`contact_deactivation_undocumented`, recorded in `dsr_erasure_actions` as `refused`). Do not "fix" this by calling an
undocumented endpoint. If the person's contact must go, raise it with RazorpayX support by the fund account's hash.

**Never** delete media rows or evidence rows by hand (evidence is protected by trigger: UPDATE/DELETE/TRUNCATE refused).
**Never** give the api role version-delete rights; only the worker's IRSA role holds `s3:DeleteObjectVersion`.

## First moves

1. **Which error?** `SELECT storage_purge_last_error, count(*) FROM media_assets WHERE storage_purge_requested_at IS NOT NULL
   AND storage_purged_at IS NULL GROUP BY 1;`
   * `s3_access_denied` — the worker role lacks `s3:ListBucketVersions` / `s3:DeleteObjectVersion` on the media bucket
     (infra/terraform/modules/irsa `media_purge` policy), or the KMS key policy. Fix the policy; the rows retry by themselves.
   * `s3_credentials_unavailable` — the pod has no IRSA token (service account annotation `eks.amazonaws.com/role-arn`).
   * `s3_timeout` / `s3_network` / `s3_server_error` / `s3_throttled` — S3 or the network. Rows back off 5 min → 24 h; they
     drain when S3 does.
   * `s3_unexpected_status` / `s3_bad_listing` — escalate to engineering with the media id (not the key).
2. **Storage not configured** — `S3_MEDIA_BUCKET` is missing from the worker env secret (`krishalaya-<env>/worker/env`).
   Never add `S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY` or `S3_ENDPOINT` in production — the worker refuses to boot with them.
3. **Switched off with a queue** — someone turned `media_storage_purge` OFF (or never ON). While OFF, erasure is
   INCOMPLETE for files and the privacy notice must not promise deletion. Turning it ON is a founder decision (LAUNCH-FLAGS.md).
4. **Retry now** (after fixing the cause): `UPDATE media_assets SET storage_purge_next_at = NULL WHERE storage_purge_requested_at
   IS NOT NULL AND storage_purged_at IS NULL;` — the next tick picks them up. The job is idempotent: an object already gone
   is recorded `already_absent`.
5. **Fund account deactivation failing** — `SELECT status, last_error, count(*) FROM payout_provider_erasures GROUP BY 1,2;`
   `http_401`/`http_403` ⇒ the RazorpayX key in the api env is wrong or lacks payouts scope. `provider_refused` is final:
   RazorpayX answered 4xx with something other than "is not a valid id" — contact RazorpayX support with the
   `fund_account_ref_sha256` and the request id; the erasure evidence already says `refused`.
