// src/__tests__/sec7-public-secrets.spec.ts
// PC-56 SEC-7 · production refuses any secret (or connection-URL password) that was committed to this PUBLIC
// repository. The values below ARE in its history (apps/api/src/core/config/__tests__/app-config.security.spec.ts).
import { randomBytes } from 'crypto';
import { loadConfig } from '../config';

const PUBLISHED = 'Zx9Qw7Vb3Nm2Kp5Lr8Td1Gh4Js6Fd0Ay2Bc7Xe';
// PC-56 FOLLOW-3 G-3 (LINT-1 F3): the published database password and the refusal's own sentence are asserted, not only declared.
const PUBLISHED_DB_PASSWORD = 'Str0ng-Db-Passw0rd-9x';
const SEC7 = /uses a value that was committed to the public repository/;
const fresh = () => randomBytes(32).toString('hex');
const errorOf = (fn: () => unknown): string => { try { fn(); return ''; } catch (e) { return (e as Error).message; } };

describe('realtime-gateway · SEC-7', () => {
  const base = { NODE_ENV: 'production', REDIS_URL: 'rediss://redis.example.com:6379' };
  it('refuses a published JWT_ACCESS_SECRET', () => {
    const msg = errorOf(() => loadConfig({ ...base, JWT_ACCESS_SECRET: PUBLISHED }));
    expect(msg).toMatch(/JWT_ACCESS_SECRET uses a value that was committed/);
    expect(msg).toMatch(new RegExp(`JWT_ACCESS_SECRET ${SEC7.source}`));
  });
  it('refuses a published password inside a connection URL (REDIS_URL), by name', () => {
    const msg = errorOf(() => loadConfig({ ...base, JWT_ACCESS_SECRET: fresh(),
      REDIS_URL: `rediss://default:${PUBLISHED_DB_PASSWORD}@redis.example.com:6379` }));
    expect(msg).toMatch(new RegExp(`REDIS_URL ${SEC7.source}`));
    expect(msg).not.toMatch(/JWT_ACCESS_SECRET/);
  });
  it('boots with a fresh secret', () => {
    expect(() => loadConfig({ ...base, JWT_ACCESS_SECRET: fresh() })).not.toThrow();
    expect(errorOf(() => loadConfig({ ...base, JWT_ACCESS_SECRET: fresh(),
      REDIS_URL: `rediss://default:${fresh()}@redis.example.com:6379` }))).not.toMatch(SEC7);
  });
});
