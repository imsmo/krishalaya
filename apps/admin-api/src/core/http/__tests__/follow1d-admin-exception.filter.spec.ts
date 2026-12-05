// apps/admin-api/src/core/http/__tests__/follow1d-admin-exception.filter.spec.ts · PC-56 FOLLOW-1d (D-1, F-6).
// The god-mode realm's global filter: a database refusal is a TYPED status with a code and a plain message — never SQL, a constraint
// name or a row value — and every other error is Nest's own answer (a typed HttpException keeps its body; an unknown error is a 500
// with no detail). And the illegal model transition is a 409, not a plain Error.
import { ArgumentsHost, HttpStatus, NotFoundException } from '@nestjs/common';
import { AdminExceptionFilter, mapDatabaseError } from '../admin-exception.filter';
import { IllegalModelTransitionError } from '../../../modules/ai-models-ops/domain/ai-model.state';

/** A node-postgres error as the driver builds it (message + SQLSTATE + server fields). */
const pgError = (code: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error('new row for relation "ai_models" violates check constraint "ck_ai_model_canary_percent"'), {
    code, severity: 'ERROR', constraint: 'ck_ai_model_canary_percent', table: 'ai_models', detail: 'Failing row contains (secret-ish values).', ...extra,
  });

function host() {
  const res: any = { statusCode: 0, body: undefined as unknown };
  res.status = jest.fn((n: number) => { res.statusCode = n; return res; });
  res.json = jest.fn((b: unknown) => { res.body = b; return res; });
  const req = { method: 'POST', originalUrl: '/v1/ai/models/x/transitions/approve' };
  const h = { getType: () => 'http', switchToHttp: () => ({ getResponse: () => res, getRequest: () => req }), getArgs: () => [req, res], getArgByIndex: (i: number) => [req, res][i] } as unknown as ArgumentsHost;
  return { h, res };
}

describe('mapDatabaseError (pure)', () => {
  it('23514 check_violation → 409 DB_CHECK_REFUSED', () => {
    expect(mapDatabaseError(pgError('23514'))).toEqual({ status: HttpStatus.CONFLICT, body: { code: 'DB_CHECK_REFUSED', message: expect.any(String) } });
  });
  it('23505 unique_violation → 409 DB_DUPLICATE', () => {
    expect(mapDatabaseError(pgError('23505'))).toEqual({ status: HttpStatus.CONFLICT, body: { code: 'DB_DUPLICATE', message: expect.any(String) } });
  });
  it('42501 insufficient_privilege → 403 DB_PRIVILEGE_REFUSED', () => {
    expect(mapDatabaseError(pgError('42501'))).toEqual({ status: HttpStatus.FORBIDDEN, body: { code: 'DB_PRIVILEGE_REFUSED', message: expect.any(String) } });
  });
  it('any other SQLSTATE, a plain Error, or a look-alike without a server severity → null (falls through to Nest)', () => {
    expect(mapDatabaseError(pgError('40001'))).toBeNull();
    expect(mapDatabaseError(pgError('23503'))).toBeNull();
    expect(mapDatabaseError(new Error('boom'))).toBeNull();
    expect(mapDatabaseError({ code: '23514' })).toBeNull();
    expect(mapDatabaseError(null)).toBeNull();
  });
  it('the body never carries SQL, the constraint, the table, the detail or the driver message', () => {
    for (const code of ['23514', '23505', '42501']) {
      const s = JSON.stringify(mapDatabaseError(pgError(code))!.body);
      for (const leak of ['ck_ai_model', 'ai_models', 'violates', 'Failing row', 'secret', 'relation', code]) expect(s).not.toContain(leak);
      expect(Object.keys(mapDatabaseError(pgError(code))!.body).sort()).toEqual(['code', 'message']);
    }
  });
});

describe('AdminExceptionFilter', () => {
  it('answers a mapped database refusal itself, with exactly the typed body', () => {
    const { h, res } = host();
    new AdminExceptionFilter().catch(pgError('23514'), h);
    expect(res.statusCode).toBe(409);
    expect(res.body).toEqual({ code: 'DB_CHECK_REFUSED', message: expect.any(String) });
  });
  it('a typed HttpException keeps its own status and body (Nest base filter)', () => {
    const { h, res } = host();
    const f = new AdminExceptionFilter();
    const base = jest.spyOn(Object.getPrototypeOf(AdminExceptionFilter.prototype), 'catch').mockImplementation(() => undefined);
    const err = new NotFoundException({ code: 'AI_MODEL_NOT_FOUND', message: 'x' });
    f.catch(err, h);
    expect(base).toHaveBeenCalledWith(err, h);
    expect(res.status).not.toHaveBeenCalled();
    base.mockRestore();
  });
  it('an unknown error is handed to Nest, which answers 500 with its fixed body (no message, no detail)', () => {
    const { h } = host();
    const f = new AdminExceptionFilter();
    const reply = jest.fn();
    (f as any).applicationRef = { reply, isHeadersSent: () => false, end: jest.fn() };
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const err = Object.assign(new Error('SELECT secret FROM ledger'), { code: 'XX000', severity: 'ERROR' });
    f.catch(err, h);
    quiet.mockRestore();
    expect(reply).toHaveBeenCalledTimes(1);
    const [, body, status] = reply.mock.calls[0];
    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain('secret');
    expect(body).toEqual({ statusCode: 500, message: 'Internal server error' });
  });
});

describe('IllegalModelTransitionError (D-1)', () => {
  it('is a typed 409 with a stable code and the two states', () => {
    const e = new IllegalModelTransitionError('retired', 'canary');
    expect(e.getStatus()).toBe(409);
    expect(e.getResponse()).toEqual({ code: 'AI_MODEL_ILLEGAL_TRANSITION', message: 'Cannot move model retired→canary', from: 'retired', to: 'canary' });
    expect(e.code).toBe('AI_MODEL_ILLEGAL_TRANSITION');
    expect(e).toBeInstanceOf(IllegalModelTransitionError);
  });
});
