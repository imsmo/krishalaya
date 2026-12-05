// apps/worker/src/storage/media-purger.ts · PC-56 KYC-1c (D-17). Builds the one function the purge job calls to delete
// an object: packages/storage `purgeS3Object` bound to the media bucket and to a credential source.
//
// CREDENTIALS. Production: the AWS default credential chain, which inside EKS resolves the pod's IRSA web-identity
// token (AWS_ROLE_ARN + AWS_WEB_IDENTITY_TOKEN_FILE injected by the service account) to short-lived STS credentials,
// refreshed before expiry. No static key exists — WorkerConfig refuses one in production. Local dev / tests: the static
// pair from S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY (MinIO, or the 127.0.0.1 stub the integration test runs).
import { purgeS3Object, type S3Credentials } from '@krishalaya/storage';
import type { MediaStorageConfig } from '../config';
import type { MediaPurger } from '../jobs/index';

export function makeMediaPurger(cfg: MediaStorageConfig): MediaPurger {
  let credentials: () => Promise<S3Credentials>;
  if (cfg.staticCredentials) {
    const c = cfg.staticCredentials;
    credentials = async () => c;
  } else {
    // loaded only when the chain is actually used (production) — keeps unit tests and dev free of it
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { defaultProvider } = require('@aws-sdk/credential-provider-node') as typeof import('@aws-sdk/credential-provider-node');
    const chain = defaultProvider();   // memoised; refreshes STS credentials before they expire
    credentials = async () => {
      const c = await chain();
      return { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, sessionToken: c.sessionToken };
    };
  }
  return (key: string) => purgeS3Object({
    region: cfg.region, bucket: cfg.bucket, endpoint: cfg.endpoint, forcePathStyle: cfg.forcePathStyle, credentials,
  }, key);
}
