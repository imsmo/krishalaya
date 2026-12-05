// apps/admin-api/src/modules/ai-models-ops/__tests__/follow1d-ai-models-http.integration.spec.ts · PC-56 FOLLOW-1d (D-1, F-6).
// OVER HTTP, against a live Postgres, with the REAL controller, the REAL guards (a signed admin JWT, FIDO2 + step-up claims, the owner
// permission catalogue) and the global filter registered exactly as AdminCoreModule registers it (APP_FILTER):
//   • `POST /v1/ai/models/:id/promote` is gone → 404, and the model did not move;
//   • the governed path works: maker proposes → the maker cannot approve their own (409) → a second operator approves → canary 10%;
//     then retire the same way;
//   • an illegal move (retired → canary) is a TYPED 409 `AI_MODEL_ILLEGAL_TRANSITION`, not a 500;
//   • a real Postgres 23514 reaching the filter is a typed 409 `DB_CHECK_REFUSED` with no SQL / constraint / row detail (a test-only
//     route issues the bare status write that the removed promote() used to make).
// The operator registry is switched off for this harness (ADMIN_OPERATOR_REGISTRY_ENABLED=false) — the guard then authorises from the
// token alone, which is the behaviour under test here; the registry has its own specs (admin9-*).
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { Controller, Global, INestApplication, Module, Param, Post, VersioningType } from '@nestjs/common';
import { APP_FILTER, NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { AdminConfig } from '../../../core/config/admin-config';
import { AdminPool } from '../../../core/database/admin-pool';
import { AdminAuditWriter } from '../../../core/audit/admin-audit.writer';
import { OperatorRegistryRepository } from '../../../core/auth/operator-registry.repository';
import { AdminAuthGuard } from '../../../core/auth/admin-auth.guard';
import { HardwareKeyGuard } from '../../../core/auth/hardware-key.guard';
import { StepUpReauthGuard } from '../../../core/auth/step-up-reauth.guard';
import { OwnerPermissionsGuard } from '../../../core/rbac/owner-roles';
import { AdminExceptionFilter } from '../../../core/http/admin-exception.filter';
import { AiModelsOpsModule } from '../ai-models-ops.module';

const APP_URL = process.env.DATABASE_ADMIN_URL ?? process.env.DATABASE_URL;
const run = APP_URL ? describe : describe.skip;

// A throwaway HS256 key minted per run (never a literal: the repo is public and its history is fingerprinted).
const k = randomBytes(32).toString('hex');
const config = new AdminConfig({
  NODE_ENV: 'test', DATABASE_ADMIN_URL: APP_URL, ADMIN_JWT_SECRET: k,
  ADMIN_JWT_ISSUER: 'krishalaya-admin', ADMIN_JWT_AUDIENCE: 'krishalaya-admin-api',
  ADMIN_REQUIRE_HARDWARE_KEY: 'true', ADMIN_OPERATOR_REGISTRY_ENABLED: 'false',
});

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(sub: string): string {
  const now = Math.floor(Date.now() / 1000);
  const h = b64({ alg: 'HS256', typ: 'JWT' });
  const p = b64({ sub, roles: ['platform_ai_ops'], amr: ['pwd', 'hwk'], auth_time: now, sid: randomUUID(), iss: 'krishalaya-admin', aud: 'krishalaya-admin-api', exp: now + 600 });
  return `${h}.${p}.${createHmac('sha256', k).update(`${h}.${p}`).digest('base64url')}`;
}

/** TEST-ONLY: the bare status write the removed promote() made, so a REAL 23514 travels through the real filter. */
@Controller({ path: 'itest-follow1d', version: '1' })
class BareStatusWriteController {
  constructor(private readonly pool: AdminPool) {}
  @Post(':id/bare-canary')
  async bare(@Param('id') id: string) { await this.pool.query(`UPDATE ai_models SET status='canary' WHERE id=$1`, [id]); return { data: 'unreachable' }; }
}

@Global()
@Module({
  controllers: [BareStatusWriteController],
  providers: [
    { provide: AdminConfig, useValue: config },
    AdminPool, AdminAuditWriter, OperatorRegistryRepository, AdminAuthGuard, HardwareKeyGuard, StepUpReauthGuard, OwnerPermissionsGuard,
    { provide: APP_FILTER, useClass: AdminExceptionFilter },   // exactly as AdminCoreModule registers it
  ],
  exports: [AdminConfig, AdminPool, AdminAuditWriter, OperatorRegistryRepository, AdminAuthGuard, HardwareKeyGuard, StepUpReauthGuard, OwnerPermissionsGuard],
})
class HarnessCoreModule {}

@Module({ imports: [HarnessCoreModule, AiModelsOpsModule] })
class HarnessRootModule {}

run('ai-models-ops over HTTP (FOLLOW-1d D-1: promote gone, governed transitions, typed 409s)', () => {
  let app: INestApplication; let base = ''; let inspect: Pool;
  const maker = randomUUID(); const checker = randomUUID();
  const code = `itest_f1d_${randomUUID().slice(0, 8)}`;
  let modelId = '';

  async function call(method: string, path: string, who: string, body?: unknown) {
    const r = await fetch(`${base}/v1/${path}`, {
      method, headers: { authorization: `Bearer ${token(who)}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json: any = null; try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    return { status: r.status, body: json, text };
  }
  const statusOf = async () => (await inspect.query(`SELECT status, canary_percent FROM ai_models WHERE id=$1`, [modelId])).rows[0];

  beforeAll(async () => {
    inspect = new Pool({ connectionString: APP_URL });
    app = await NestFactory.create(HarnessRootModule, { logger: process.env.ITEST_NEST_LOG ? ['error', 'warn'] : false });
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    await app.listen(0, '127.0.0.1');
    const addr = app.getHttpServer().address();
    base = `http://127.0.0.1:${addr.port}`;
    const reg = await call('POST', 'ai/models', maker, { code, version: 'v1', provider: 'inhouse', confidenceThreshold: 0.8 });
    expect(reg.status).toBe(201);
    modelId = reg.body.data.id;
  }, 30000);
  afterAll(async () => {
    if (inspect) {
      await inspect.query(`DELETE FROM ai_models WHERE code=$1`, [code]).catch(() => undefined);
      await inspect.end();
    }
    await app?.close();
  });

  it('POST /v1/ai/models/:id/promote no longer exists → 404, and the model did not move', async () => {
    for (const to of ['retired', 'canary', 'production']) {
      const r = await call('POST', `ai/models/${modelId}/promote`, maker, { to, reason: 'single operator, no checker' });
      expect(r.status).toBe(404);
    }
    expect((await statusOf()).status).toBe('shadow');
    const n = await inspect.query(`SELECT count(*)::int AS c FROM audit_log WHERE entity_id=$1 AND action IN ('ai.model.promoted','ai.model.retired')`, [modelId]);
    expect(n.rows[0].c).toBe(0);
  });

  it('the governed path: propose canary 10% → the maker cannot approve their own (409) → a second operator approves', async () => {
    const p = await call('POST', `ai/models/${modelId}/transitions`, maker, { to: 'canary', reason: 'shadow metrics held for two full weeks', canaryPercent: 10 });
    expect(p.status).toBe(201);
    const self = await call('POST', `ai/models/${modelId}/transitions/approve`, maker, {});
    expect(self.status).toBe(409);
    expect(self.body.code).toBe('SECOND_PERSON_REQUIRED');
    expect((await statusOf()).status).toBe('shadow');
    const ok = await call('POST', `ai/models/${modelId}/transitions/approve`, checker, {});
    expect(ok.status).toBe(201);
    expect(ok.body.data).toMatchObject({ modelId, status: 'canary' });
    expect(await statusOf()).toMatchObject({ status: 'canary', canary_percent: 10 });
  });

  it('retire goes the same governed way (the removed route used to do it alone)', async () => {
    expect((await call('POST', `ai/models/${modelId}/transitions`, maker, { to: 'retired', reason: 'superseded by the v2 grading model' })).status).toBe(201);
    expect((await call('POST', `ai/models/${modelId}/transitions/approve`, checker, {})).status).toBe(201);
    expect((await statusOf()).status).toBe('retired');
    const a = await inspect.query(`SELECT count(*)::int AS c FROM audit_log WHERE entity_id=$1 AND action='ai.model.retired'`, [modelId]);
    expect(a.rows[0].c).toBe(1);
  });

  it('an illegal move (retired → canary) is a TYPED 409 AI_MODEL_ILLEGAL_TRANSITION — no longer a 500', async () => {
    const r = await call('POST', `ai/models/${modelId}/transitions`, maker, { to: 'canary', reason: 'bring the retired model back in', canaryPercent: 10 });
    expect(r.status).toBe(409);
    expect(r.body).toEqual({ code: 'AI_MODEL_ILLEGAL_TRANSITION', message: 'Cannot move model retired→canary', from: 'retired', to: 'canary' });
    expect((await statusOf()).status).toBe('retired');
  });

  it('a real Postgres 23514 through the global filter is a typed 409 with no SQL, constraint or row detail', async () => {
    const fresh = await call('POST', 'ai/models', maker, { code, version: 'v2', provider: 'inhouse', confidenceThreshold: 0.8 });
    expect(fresh.status).toBe(201);
    const r = await call('POST', `itest-follow1d/${fresh.body.data.id}/bare-canary`, maker, {});
    expect(r.status).toBe(409);
    expect(r.body).toEqual({ code: 'DB_CHECK_REFUSED', message: expect.any(String) });
    for (const leak of ['ck_ai_model', 'ai_models', 'violates', 'UPDATE', 'Failing row']) expect(r.text).not.toContain(leak);
    expect((await inspect.query(`SELECT status FROM ai_models WHERE id=$1`, [fresh.body.data.id])).rows[0].status).toBe('shadow');
  });

  it('an unknown route stays Nest\'s 404, and a typed 404 keeps its own body', async () => {
    const r = await call('GET', `ai/models/${randomUUID()}`, maker);
    expect(r.status).toBe(404);
    expect(r.body.code).toBe('AI_MODEL_NOT_FOUND');
  });
});
