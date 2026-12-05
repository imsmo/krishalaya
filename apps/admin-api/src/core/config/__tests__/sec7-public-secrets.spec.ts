// src/core/config/__tests__/sec7-public-secrets.spec.ts
// PC-56 SEC-7 · production refuses any secret (or connection-URL password) that was committed to this PUBLIC
// repository. The values below ARE in its history (apps/api/src/core/config/__tests__/app-config.security.spec.ts).
import { randomBytes } from 'crypto';
import { AdminConfig } from '../admin-config';

const PUBLISHED = 'Zx9Qw7Vb3Nm2Kp5Lr8Td1Gh4Js6Fd0Ay2Bc7Xe';
const PUBLISHED_DB_PASSWORD = 'Str0ng-Db-Passw0rd-9x';
const fresh = () => randomBytes(32).toString('hex');
// PC-56 FOLLOW-3 G-3 (LINT-1 F3): the refusal's own sentence, asserted — not only the variable name in front of it.
const SEC7 = /uses a value that was committed to the public repository/;
const errorOf = (fn: () => unknown): string => { try { fn(); return ''; } catch (e) { return (e as Error).message; } };

describe('admin-api · SEC-7', () => {
  // PC-56 ADMIN-AUTH-1: production now also requires the operator sign-in (OIDC + WebAuthn + bindings) to be configured.
  const base = { NODE_ENV: 'production', ADMIN_IP_ALLOWLIST: '203.0.113.7', ADMIN_REQUIRE_HARDWARE_KEY: 'true', ADMIN_OPERATOR_REGISTRY_ENABLED: 'true',
    ADMIN_OIDC_CLIENT_ID: 'client.apps.googleusercontent.com', ADMIN_OIDC_CLIENT_SECRET: fresh(),
    ADMIN_OIDC_REDIRECT_URI: 'https://admin-api.example.com/v1/auth/sso/callback', ADMIN_OIDC_ALLOWED_DOMAINS: 'example.com',
    ADMIN_CONSOLE_URL: 'https://admin.example.com', ADMIN_WEBAUTHN_RP_ID: 'example.com', ADMIN_WEBAUTHN_ORIGIN: 'https://admin.example.com',
    ADMIN_OPERATOR_BINDINGS: JSON.stringify([{ email: 'founder@example.com', roles: ['super_admin'] }]) };
  it('refuses a published ADMIN_JWT_SECRET and a published database password, by name', () => {
    const msg = errorOf(() => new AdminConfig({ ...base, ADMIN_JWT_SECRET: PUBLISHED,
      DATABASE_ADMIN_URL: `postgresql://kv_admin:${PUBLISHED_DB_PASSWORD}@db.example.com:5432/krishalaya` }));
    expect(msg).toMatch(/ADMIN_JWT_SECRET uses a value that was committed/);
    expect(msg).toMatch(/DATABASE_ADMIN_URL uses a value that was committed/);
    expect(msg).toMatch(SEC7);
    // one refusal per published value, each naming its variable and carrying the whole sentence
    expect(msg.match(new RegExp(SEC7.source, 'g'))).toHaveLength(2);
    expect(msg).toMatch(new RegExp(`ADMIN_JWT_SECRET ${SEC7.source} — generate a new one`));
    expect(msg).toMatch(new RegExp(`DATABASE_ADMIN_URL ${SEC7.source} — generate a new one`));
  });
  it('refuses the published database password ALONE (the URL check does not lean on the JWT check)', () => {
    const msg = errorOf(() => new AdminConfig({ ...base, ADMIN_JWT_SECRET: fresh(),
      DATABASE_ADMIN_URL: `postgresql://kv_admin:${PUBLISHED_DB_PASSWORD}@db.example.com:5432/krishalaya` }));
    expect(msg).toMatch(new RegExp(`DATABASE_ADMIN_URL ${SEC7.source}`));
    expect(msg).not.toMatch(/ADMIN_JWT_SECRET uses a value/);
  });
  it('boots with freshly generated secrets', () => {
    expect(() => new AdminConfig({ ...base, ADMIN_JWT_SECRET: fresh(),
      DATABASE_ADMIN_URL: `postgresql://kv_admin:${fresh()}@db.example.com:5432/krishalaya` })).not.toThrow();
    expect(errorOf(() => new AdminConfig({ ...base, ADMIN_JWT_SECRET: fresh(),
      DATABASE_ADMIN_URL: `postgresql://kv_admin:${fresh()}@db.example.com:5432/krishalaya` }))).not.toMatch(SEC7);
  });
  it('is not applied outside production', () => {
    expect(() => new AdminConfig({ NODE_ENV: 'development', ADMIN_JWT_SECRET: PUBLISHED })).not.toThrow();
  });
});
