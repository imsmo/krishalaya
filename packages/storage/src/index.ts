// packages/storage/src/index.ts · object-storage primitives shared across services.
// Deliberately tiny: one presigner and one delete path (PC-56 KYC-1c), no client, no config. Anything that needs credentials or a bucket name belongs in
// the calling app, so this package can never become a place where storage policy hides.
export { presignS3Url, type PresignInput } from './sigv4-presigner';
export {
  purgeS3Object, S3PurgeError,
  type S3PurgeTarget, type S3Credentials, type S3PurgeResult, type S3PurgeErrorCode,
} from './s3-purge';
