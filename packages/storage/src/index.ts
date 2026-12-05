// packages/storage/src/index.ts · object-storage primitives shared across services.
// Deliberately small: one presigner, one delete path (PC-56 KYC-1c) and one credential source (PC-56 FOLLOW-1c), no
// client and no config. Bucket names and env reading belong in the calling app, so this package can never become a
// place where storage policy hides — except the two rules that must exist once: no static key in production, and a
// signed URL never outlives its credentials.
export { presignS3Url, type PresignInput } from './sigv4-presigner';
export {
  purgeS3Object, S3PurgeError,
  type S3PurgeTarget, type S3Credentials, type S3PurgeResult, type S3PurgeErrorCode,
} from './s3-purge';
export {
  s3CredentialSource, presignS3UrlWithSource, capPresignExpiry, S3CredentialSourceError, DEFAULT_REFRESH_BEFORE_SEC,
  type S3CredentialSource, type S3CredentialSourceOptions, type S3CredentialProvider, type S3SessionCredentials,
  type S3CredentialSourceErrorCode, type PresignWithSourceInput,
} from './credential-source';
