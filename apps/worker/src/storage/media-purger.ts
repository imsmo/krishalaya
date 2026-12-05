// apps/worker/src/storage/media-purger.ts · PC-56 KYC-1c (D-17). Builds the one function the purge job calls to delete
// an object: packages/storage `purgeS3Object` bound to the media bucket and to a credential source.
//
// CREDENTIALS. PC-56 FOLLOW-1c moved the source into packages/storage (`s3CredentialSource`), so the worker, the api
// and admin-api sign with the same code. Production: the AWS default credential chain, which inside EKS resolves the
// pod's IRSA web-identity token (AWS_ROLE_ARN + AWS_WEB_IDENTITY_TOKEN_FILE injected by the service account) to
// short-lived STS credentials, memoised and refreshed before expiry. No static key exists — WorkerConfig refuses one in
// production. Local dev / tests: the static pair from S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY (MinIO, or the 127.0.0.1
// stub the integration test runs).
import { purgeS3Object, s3CredentialSource } from '@krishalaya/storage';
import type { MediaStorageConfig } from '../config';
import type { MediaPurger } from '../jobs/index';

export function makeMediaPurger(cfg: MediaStorageConfig): MediaPurger {
  const credentials = s3CredentialSource({ static: cfg.staticCredentials });
  return (key: string) => purgeS3Object({
    region: cfg.region, bucket: cfg.bucket, endpoint: cfg.endpoint, forcePathStyle: cfg.forcePathStyle, credentials,
  }, key);
}
