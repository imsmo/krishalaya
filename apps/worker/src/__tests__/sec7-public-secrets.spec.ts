// src/__tests__/sec7-public-secrets.spec.ts
// PC-56 SEC-7 · production refuses any secret (or connection-URL password) that was committed to this PUBLIC
// repository. The values below ARE in its history (apps/api/src/core/config/__tests__/app-config.security.spec.ts).
import { randomBytes } from 'crypto';
import { WorkerConfig } from '../config';

// PC-56 FOLLOW-3 G-3 (LINT-1 F3): the published secret is fed (as a connection-URL password the worker reads) and the sentence is asserted.
const PUBLISHED = 'Zx9Qw7Vb3Nm2Kp5Lr8Td1Gh4Js6Fd0Ay2Bc7Xe';
const PUBLISHED_DB_PASSWORD = 'Str0ng-Db-Passw0rd-9x';
const fresh = () => randomBytes(32).toString('hex');
const SEC7 = /uses a value that was committed to the public repository/;
const errorOf = (fn: () => unknown): string => { try { fn(); return ''; } catch (e) { return (e as Error).message; } };

describe('worker · SEC-7', () => {
  const kek = randomBytes(32).toString('base64');
  it('refuses a published database password', () => {
    expect(errorOf(() => new WorkerConfig({ NODE_ENV: 'production', WEBHOOK_SIGNING_KEK: kek,
      DATABASE_URL: `postgresql://kv_relay:${PUBLISHED_DB_PASSWORD}@db.example.com:5432/krishalaya?sslmode=require` })))
      .toMatch(/DATABASE_URL uses a value that was committed/);
    expect(errorOf(() => new WorkerConfig({ NODE_ENV: 'production', WEBHOOK_SIGNING_KEK: kek,
      DATABASE_URL: `postgresql://kv_relay:${PUBLISHED_DB_PASSWORD}@db.example.com:5432/krishalaya?sslmode=require` })))
      .toMatch(new RegExp(`DATABASE_URL ${SEC7.source}`));
  });
  it('refuses a published secret as the REDIS_URL password, by name', () => {
    const msg = errorOf(() => new WorkerConfig({ NODE_ENV: 'production', WEBHOOK_SIGNING_KEK: kek,
      DATABASE_URL: `postgresql://kv_relay:${fresh()}@db.example.com:5432/krishalaya?sslmode=require`,
      REDIS_URL: `rediss://default:${PUBLISHED}@redis.example.com:6379` }));
    expect(msg).toMatch(new RegExp(`REDIS_URL ${SEC7.source}`));
    expect(msg).not.toMatch(/DATABASE_URL uses a value/);
  });
  it('accepts a fresh password', () => {
    expect(errorOf(() => new WorkerConfig({ NODE_ENV: 'production', WEBHOOK_SIGNING_KEK: kek,
      DATABASE_URL: `postgresql://kv_relay:${fresh()}@db.example.com:5432/krishalaya?sslmode=require` }))).not.toMatch(SEC7);
  });
});
