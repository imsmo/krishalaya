// src/__tests__/follow19-payout-recon.spec.ts · PC-56 FOLLOW-19 R-1 / R-2 — PAYOUT RECONCILIATION (unit; no database, NO NETWORK).
//
//   (1) the flag `payout_reconciliation` is seeded OFF in seed core/0009 (platform-wide shape), and no migration carries it;
//   (2) the decision table (`reconActionFor`): every provider answer, and nothing else settles;
//   (3) reading the provider: an entity / a collection → found / not_found / unknown (more than one match is unknown, never a guess);
//   (4) the RazorpayX adapter: GET only (`/v1/payouts/{id}` or `?account_number=…&reference_id=…`), its own breaker, money: true, never
//       throws — every failure is unknown (global fetch is stubbed: nothing leaves this process);
//   (5) the sandbox: deterministic, test-controllable, unknown by default;
//   (6) the clock reads its flag FIRST (OFF → no connection, no query, no provider call);
//   (7) the service: lock → grace → read → the table → the webhook's own settle path; never createPayout;
//   (8) the constants (grace 30 min, escalate 24 h) and the SQL that uses them; reconciliation is the only status reader, and createPayout's
//       one caller is unchanged;
//   (9) the clock is in SCHEDULED_JOB_REGISTRY at the cadence table's interval.
import 'reflect-metadata';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { SCHEDULED_JOB_REGISTRY, ScheduledJobRegistry } from '../core/jobs/scheduled-job.registry';
import { CLOCK_CADENCE_MS } from '../core/jobs/clock-cadence';
import { PROVIDER_PAYOUT_STATUSES, type PayoutStatusResult } from '../modules/payments/gateway/payout-gateway.port';
import { RazorpayXGateway, RAZORPAYX_STATUS_DEP } from '../modules/payments/gateway/razorpayx.gateway';
import { SandboxPayoutGateway } from '../modules/payments/gateway/sandbox-payout.gateway';
import {
  PAYOUT_RECON_BATCH, PAYOUT_RECON_ESCALATE_HOURS, PAYOUT_RECON_GRACE_MINUTES, PAYOUT_RECON_UNRESOLVED_EVENT,
  payoutStatusFromEntity, payoutStatusFromList, reconActionFor, pastGrace, shouldEscalate,
} from '../modules/payments/domain/payout-recon';
import { PayoutReconciliationJob, PAYOUT_RECONCILIATION_FLAG, PAYOUT_RECONCILIATION_JOB } from '../modules/payments/jobs/payout-reconciliation.job';
import { PayoutReconciliationService } from '../modules/payments/services/payout-reconciliation.service';
import { Payout } from '../modules/payments/domain/payout.entity';

const REPO = resolve(__dirname, '../../../..');
const read = (rel: string) => readFileSync(resolve(REPO, rel), 'utf8');
const fresh = () => randomBytes(24).toString('hex');
const REF = 'payout:00000000-0000-7000-8000-000000000019';
const GW = 'pout_f19_test';

describe('PC-56 FOLLOW-19 · (1) the flag is seeded OFF', () => {
  it('payout_reconciliation: OFF (is_enabled false, rollout 100, no rules) in seed core/0009 — exactly one row; only migration 0276 (FOLLOW-20 P-3) names it', () => {
    const rows = read('db/seeds/core/0009_feature_flags.sql').split('\n').filter((l) => l.trimStart().startsWith(`('${PAYOUT_RECONCILIATION_FLAG}',`));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatch(/,\s*false\s*,\s*100\s*,\s*'\{\}'\s*\)\s*,\s*$/);
    const migs = readdirSync(resolve(REPO, 'db/migrations')).filter((f) => read(`db/migrations/${f}`).includes(`'${PAYOUT_RECONCILIATION_FLAG}'`));
    expect(migs).toEqual(['0276_follow20_payout_recon_flag_row.sql']);   // PC-56 FOLLOW-20 P-3 (F19-6): the same row, OFF
    expect(PAYOUT_RECONCILIATION_FLAG).toBe('payout_reconciliation');
  });
});

describe('PC-56 FOLLOW-19 · (2) the decision table', () => {
  const found = (status: (typeof PROVIDER_PAYOUT_STATUSES)[number]): PayoutStatusResult => ({ outcome: 'found', gatewayPayoutId: GW, status });
  it.each([
    ['processed', { kind: 'settle', outcome: 'processed', gatewayPayoutId: GW, providerStatus: 'processed' }],
    ['reversed', { kind: 'settle', outcome: 'reversed', gatewayPayoutId: GW, providerStatus: 'reversed' }],
    ['rejected', { kind: 'settle', outcome: 'failed', gatewayPayoutId: GW, providerStatus: 'rejected' }],
    ['failed', { kind: 'settle', outcome: 'failed', gatewayPayoutId: GW, providerStatus: 'failed' }],
    ['cancelled', { kind: 'settle', outcome: 'failed', gatewayPayoutId: GW, providerStatus: 'cancelled' }],
    ['queued', { kind: 'record_id', gatewayPayoutId: GW, providerStatus: 'queued' }],
    ['pending', { kind: 'record_id', gatewayPayoutId: GW, providerStatus: 'pending' }],
    ['processing', { kind: 'record_id', gatewayPayoutId: GW, providerStatus: 'processing' }],
  ] as const)('found %s → %j', (s, want) => { expect(reconActionFor(found(s))).toEqual(want); });
  it('not_found → not_found (never settle); unknown → unknown (never settle)', () => {
    expect(reconActionFor({ outcome: 'not_found' })).toEqual({ kind: 'not_found' });
    expect(reconActionFor({ outcome: 'unknown', reason: 'http_500' })).toEqual({ kind: 'unknown', reason: 'http_500' });
  });
  it('the eight documented statuses are exactly the brief\'s; a status outside them is unknown', () => {
    expect([...PROVIDER_PAYOUT_STATUSES].sort()).toEqual(['cancelled', 'failed', 'pending', 'processed', 'processing', 'queued', 'rejected', 'reversed']);
    expect(reconActionFor({ outcome: 'found', gatewayPayoutId: GW, status: 'scheduled' as never })).toEqual({ kind: 'unknown', reason: 'status_unmapped' });
  });
});

describe('PC-56 FOLLOW-19 · (3) reading the provider\'s answer', () => {
  const ent = (o: Record<string, unknown> = {}) => ({ id: GW, entity: 'payout', reference_id: REF, status: 'processed', ...o });
  it('an entity: found only with our id, our reference and a documented status', () => {
    expect(payoutStatusFromEntity(ent(), { gatewayPayoutId: GW, referenceId: REF })).toEqual({ outcome: 'found', gatewayPayoutId: GW, status: 'processed' });
    expect(payoutStatusFromEntity(ent({ id: 'pout_other' }), { gatewayPayoutId: GW, referenceId: REF })).toEqual({ outcome: 'unknown', reason: 'id_mismatch' });
    expect(payoutStatusFromEntity(ent({ reference_id: 'payout:other' }), { gatewayPayoutId: GW, referenceId: REF })).toEqual({ outcome: 'unknown', reason: 'reference_mismatch' });
    expect(payoutStatusFromEntity(ent({ reference_id: null }), { referenceId: REF })).toEqual({ outcome: 'unknown', reason: 'reference_mismatch' });
    expect(payoutStatusFromEntity(ent({ status: 'scheduled' }), { referenceId: REF })).toEqual({ outcome: 'unknown', reason: 'status_unmapped' });
    expect(payoutStatusFromEntity(ent({ entity: 'collection' }), { referenceId: REF })).toEqual({ outcome: 'unknown', reason: 'shape' });
    expect(payoutStatusFromEntity(null, { referenceId: REF })).toEqual({ outcome: 'unknown', reason: 'shape' });
    expect(payoutStatusFromEntity({ error: { code: 'BAD_REQUEST_ERROR' } }, { referenceId: REF })).toEqual({ outcome: 'unknown', reason: 'shape' });
  });
  it('a collection: empty → not_found; one item with our reference → found', () => {
    expect(payoutStatusFromList({ entity: 'collection', count: 0, items: [] }, REF)).toEqual({ outcome: 'not_found' });
    expect(payoutStatusFromList({ entity: 'collection', count: 1, items: [ent({ status: 'queued' })] }, REF)).toEqual({ outcome: 'found', gatewayPayoutId: GW, status: 'queued' });
  });
  it('MORE THAN ONE match → unknown (never a guess); one item with another reference → unknown; no items array → unknown', () => {
    expect(payoutStatusFromList({ entity: 'collection', count: 2, items: [ent(), ent({ id: 'pout_2' })] }, REF)).toEqual({ outcome: 'unknown', reason: 'multiple_matches' });
    expect(payoutStatusFromList({ entity: 'collection', count: 2, items: [ent(), ent({ id: 'pout_2', reference_id: 'x' })] }, REF)).toEqual({ outcome: 'unknown', reason: 'multiple_matches' });
    expect(payoutStatusFromList({ entity: 'collection', count: 1, items: [ent({ reference_id: 'payout:someone-else' })] }, REF)).toEqual({ outcome: 'unknown', reason: 'reference_mismatch' });
    expect(payoutStatusFromList({ entity: 'collection' }, REF)).toEqual({ outcome: 'unknown', reason: 'shape' });
    expect(payoutStatusFromList('nope', REF)).toEqual({ outcome: 'unknown', reason: 'shape' });
  });
});

describe('PC-56 FOLLOW-19 · (4) the RazorpayX status pull: GET only, its own breaker, never throws', () => {
  const realFetch = global.fetch;
  let calls: Array<{ url: string; init: any }> = [];
  let runs: Array<{ dep: string; opts: any }> = [];
  const resilience = { run: (dep: string, fn: () => Promise<unknown>, opts: unknown) => { runs.push({ dep, opts }); return fn(); }, configure: () => {} } as any;
  const respond = (r: { ok?: boolean; status: number; json?: () => Promise<unknown> }) => {
    global.fetch = jest.fn(async (url: any, init: any) => { calls.push({ url: String(url), init }); return { ok: r.ok ?? (r.status >= 200 && r.status < 300), ...r } as any; }) as any;
  };
  const gw = () => new RazorpayXGateway({ keyId: 'rzp_test_unit', keySecret: fresh(), accountNumber: '0000000000', baseUrl: 'http://provider.invalid' }, resilience);
  beforeEach(() => { calls = []; runs = []; });
  afterAll(() => { global.fetch = realFetch; });

  it('with a gateway id: GET /v1/payouts/{id}, no body; found', async () => {
    respond({ status: 200, json: async () => ({ id: GW, entity: 'payout', reference_id: REF, status: 'reversed' }) });
    expect(await gw().getPayoutStatus({ gatewayPayoutId: GW, referenceId: REF })).toEqual({ outcome: 'found', gatewayPayoutId: GW, status: 'reversed' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`http://provider.invalid/v1/payouts/${GW}`);
    expect(calls[0].init.method).toBe('GET');
    expect(calls[0].init.body).toBeUndefined();
    expect(Object.keys(calls[0].init.headers)).toEqual(['authorization']);
    expect(runs).toEqual([{ dep: RAZORPAYX_STATUS_DEP, opts: { money: true } }]);
    expect(RAZORPAYX_STATUS_DEP).not.toBe('razorpayx');
  });
  it('without one: GET /v1/payouts?account_number=…&reference_id=<the provider reference>; an empty collection is not_found', async () => {
    respond({ status: 200, json: async () => ({ entity: 'collection', count: 0, items: [] }) });
    expect(await gw().getPayoutStatus({ referenceId: REF })).toEqual({ outcome: 'not_found' });
    const u = new URL(calls[0].url);
    expect([u.pathname, u.searchParams.get('account_number'), u.searchParams.get('reference_id'), calls[0].init.method]).toEqual(['/v1/payouts', '0000000000', REF, 'GET']);
  });
  it('two matches for one reference → unknown', async () => {
    const it2 = { id: GW, entity: 'payout', reference_id: REF, status: 'processed' };
    respond({ status: 200, json: async () => ({ entity: 'collection', count: 2, items: [it2, { ...it2, id: 'pout_dup' }] }) });
    expect(await gw().getPayoutStatus({ referenceId: REF })).toEqual({ outcome: 'unknown', reason: 'multiple_matches' });
  });
  it.each([[400], [401], [403], [404], [429]])('HTTP %s → unknown (never not_found, never a guess)', async (status) => {
    respond({ status, json: async () => ({ error: { code: 'X' } }) });
    expect(await gw().getPayoutStatus({ gatewayPayoutId: GW, referenceId: REF })).toEqual({ outcome: 'unknown', reason: `http_${status}` });
    expect(await gw().getPayoutStatus({ referenceId: REF })).toEqual({ outcome: 'unknown', reason: `http_${status}` });
  });
  it('HTTP 5xx → unknown (it feeds the status breaker, never the send breaker); a parse failure → unknown; a transport throw → unknown', async () => {
    respond({ status: 503, json: async () => ({}) });
    expect(await gw().getPayoutStatus({ referenceId: REF })).toEqual({ outcome: 'unknown', reason: 'http_503' });
    respond({ status: 200, json: async () => { throw new SyntaxError('bad json'); } });
    expect(await gw().getPayoutStatus({ referenceId: REF })).toEqual({ outcome: 'unknown', reason: 'parse' });
    global.fetch = jest.fn(async () => { throw new TypeError('fetch failed'); }) as any;
    expect(await gw().getPayoutStatus({ referenceId: REF })).toEqual({ outcome: 'unknown', reason: 'transport' });
    const open = { run: async () => { throw new Error('circuit open'); }, configure: () => {} } as any;
    expect(await new RazorpayXGateway({ keyId: 'rzp_test_unit', keySecret: fresh(), accountNumber: '0' }, open).getPayoutStatus({ referenceId: REF })).toEqual({ outcome: 'unknown', reason: 'transport' });
  });
  it('the adapter source: the status pull never POSTs and never sends a body', () => {
    const src = read('apps/api/src/modules/payments/gateway/razorpayx.gateway.ts');
    const pull = src.slice(src.indexOf('async getPayoutStatus('));
    expect(pull).toContain("method: 'GET'");
    expect(pull).not.toMatch(/POST|body:\s*JSON/);
  });
});

describe('PC-56 FOLLOW-19 · (5) the sandbox status pull', () => {
  it('unknown by default; each mode deterministic; found keeps our id, or the id createPayout would have returned', async () => {
    expect(await new SandboxPayoutGateway().getPayoutStatus({ referenceId: REF })).toEqual({ outcome: 'unknown', reason: 'sandbox' });
    expect(await new SandboxPayoutGateway('success', 'not_found').getPayoutStatus({ referenceId: REF })).toEqual({ outcome: 'not_found' });
    expect(await new SandboxPayoutGateway('success', 'processed').getPayoutStatus({ referenceId: REF })).toEqual({ outcome: 'found', gatewayPayoutId: `sbx_payout_${REF}`, status: 'processed' });
    expect(await new SandboxPayoutGateway('success', 'failed').getPayoutStatus({ gatewayPayoutId: GW, referenceId: REF })).toEqual({ outcome: 'found', gatewayPayoutId: GW, status: 'failed' });
    const per = new SandboxPayoutGateway('success', (r) => (r.referenceId === REF ? 'reversed' : 'unknown'));
    expect((await per.getPayoutStatus({ referenceId: REF })).outcome).toBe('found');
    expect((await per.getPayoutStatus({ referenceId: 'payout:other' })).outcome).toBe('unknown');
  });
});

describe('PC-56 FOLLOW-19 · (6) the clock reads its flag FIRST', () => {
  const flagsOf = (on: boolean) => ({ isEnabled: jest.fn(async () => on) });
  it('OFF → no connection, no query, no reconcile, no provider call; switchedOff', async () => {
    const pool = { connect: jest.fn() };
    const repo = { findStaleProcessing: jest.fn() };
    const svc = { reconcile: jest.fn() };
    const flags = flagsOf(false);
    const r = await new PayoutReconciliationJob(pool as never, repo as never, svc as never, flags as never).run();
    expect(r.switchedOff).toBe(true);
    expect(r.examined).toBe(0);
    expect(flags.isEnabled).toHaveBeenCalledWith('payout_reconciliation');
    expect(pool.connect).not.toHaveBeenCalled();
    expect(repo.findStaleProcessing).not.toHaveBeenCalled();
    expect(svc.reconcile).not.toHaveBeenCalled();
  });
  it('ON → one kv_relay read (the grace, the batch) in its own tx, then each payout in its own tenant; a failure never stops another', async () => {
    const q: string[] = [];
    const client = { query: jest.fn(async (sql: string) => { q.push(sql); return { rows: [] }; }), release: jest.fn() };
    const pool = { connect: jest.fn(async () => client) };
    const repo = { findStaleProcessing: jest.fn(async () => [{ id: 'p1', tenantId: 't1' }, { id: 'p2', tenantId: 't2' }, { id: 'p3', tenantId: 't1' }]) };
    const svc = { reconcile: jest.fn(async (_t: string, id: string) => {
      if (id === 'p2') throw new Error('PAYOUT_ILLEGAL_TRANSITION');
      return { outcome: id === 'p1' ? 'settled' : 'not_found' };
    }) };
    const r = await new PayoutReconciliationJob(pool as never, repo as never, svc as never, flagsOf(true) as never).run();
    expect(q).toEqual(['BEGIN', 'COMMIT']);
    expect(repo.findStaleProcessing.mock.calls[0].slice(1)).toEqual([PAYOUT_RECON_GRACE_MINUTES, PAYOUT_RECON_BATCH]);
    expect(svc.reconcile.mock.calls).toEqual([['t1', 'p1'], ['t2', 'p2'], ['t1', 'p3']]);
    expect([r.examined, r.counts.settled, r.counts.not_found, r.failed, r.failures]).toEqual([3, 1, 1, 1, [{ payoutId: 'p2', message: 'PAYOUT_ILLEGAL_TRANSITION' }]]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });
});

describe('PC-56 FOLLOW-19 · (7) the service: lock → grace → read → the table → the webhook\'s own settle path', () => {
  const T = 't-f19'; const ID = 'p-f19';
  const payout = (gw: string | null, status: 'processing' | 'success' = 'processing') => Payout.rehydrate({
    id: ID, tenantId: T, userId: 'u', bankAccountId: 'b', purposeId: 'pp', referenceType: null, referenceId: null, amountMinor: 500n,
    currencyCode: 'INR', status, priority: 100, providerCode: 'razorpayx', gatewayPayoutId: gw, idempotencyKey: REF, failureCode: null,
    failureReason: null, ledgerTxnId: null, batchId: null, createdAt: new Date('2026-12-01T00:00:00Z'),
  });
  const build = (o: { p: Payout | null; age: number; res: PayoutStatusResult; escalated?: boolean }) => {
    const tx = { query: jest.fn() };
    const uow = { run: jest.fn(async (_t: string, fn: (tx: unknown) => unknown) => fn(tx)) };
    const gateway = { getPayoutStatus: jest.fn(async () => o.res), createPayout: jest.fn(async () => { throw new Error('createPayout must never be called'); }) };
    const repo = { lockForRecon: jest.fn(async () => (o.p ? { payout: o.p, ageMinutes: o.age } : null)), update: jest.fn(), reconEscalated: jest.fn(async () => !!o.escalated) };
    const settle = { settleProcessing: jest.fn(async (_tx: unknown, _t: string, p: Payout, outcome: string) => {
      if (outcome === 'processed') p.markSuccess(); else { p.markFailed('x', null); p.reverse(); }
    }) };
    const audit = { write: jest.fn() };
    const outbox = { write: jest.fn() };
    const svc = new PayoutReconciliationService(uow as never, gateway as never, repo as never, settle as never, audit as never, outbox as never);
    return { svc, gateway, repo, settle, audit, outbox, uow };
  };
  const PAST = PAYOUT_RECON_GRACE_MINUTES + 5;

  it('found processed, no gateway id → the id is recorded, settled as `processed` via the webhook path, one payout.reconciled audit row', async () => {
    const p = payout(null); const w = build({ p, age: PAST, res: { outcome: 'found', gatewayPayoutId: GW, status: 'processed' } });
    expect(await w.svc.reconcile(T, ID)).toEqual({ outcome: 'settled', status: 'success' });
    expect(w.gateway.getPayoutStatus).toHaveBeenCalledWith({ gatewayPayoutId: undefined, referenceId: ID });   // FOLLOW-20 P-1: payouts.id
    expect(w.settle.settleProcessing).toHaveBeenCalledWith(expect.anything(), T, p, 'processed', null, 'reconciliation');
    expect(p.toProps().gatewayPayoutId).toBe(GW);
    expect(w.audit.write).toHaveBeenCalledTimes(1);
    expect(w.audit.write.mock.calls[0][1]).toMatchObject({ actorUserId: 'system', action: 'payout.reconciled', entityId: ID,
      newValue: { status: 'success', providerStatus: 'processed', gatewayIdRecorded: true, via: 'reconciliation' } });
    expect(w.uow.run).toHaveBeenCalledTimes(1);
  });
  it.each([['reversed', 'reversed', null], ['rejected', 'failed', 'recon_rejected'], ['failed', 'failed', 'recon_failed'], ['cancelled', 'failed', 'recon_cancelled']] as const)(
    'found %s → settled as the webhook\'s `%s` (funds back through its reversal)', async (st, outcome, code) => {
      const p = payout(GW); const w = build({ p, age: PAST, res: { outcome: 'found', gatewayPayoutId: GW, status: st } });
      expect(await w.svc.reconcile(T, ID)).toEqual({ outcome: 'settled', status: 'reversed' });
      expect(w.gateway.getPayoutStatus).toHaveBeenCalledWith({ gatewayPayoutId: GW, referenceId: ID });   // FOLLOW-20 P-1: payouts.id
      expect(w.settle.settleProcessing).toHaveBeenCalledWith(expect.anything(), T, p, outcome, code ?? 'recon_reversed', 'reconciliation');
    });
  it.each([['queued'], ['pending'], ['processing']] as const)('found %s: the missing id is stored, status unchanged; with an id, nothing is written', async (st) => {
    const a = payout(null); const w = build({ p: a, age: PAST, res: { outcome: 'found', gatewayPayoutId: GW, status: st } });
    expect(await w.svc.reconcile(T, ID)).toEqual({ outcome: 'recorded_id', status: 'processing' });
    expect(w.repo.update).toHaveBeenCalledTimes(1);
    expect(a.toProps()).toMatchObject({ status: 'processing', gatewayPayoutId: GW });
    const b = payout(GW); const w2 = build({ p: b, age: PAST, res: { outcome: 'found', gatewayPayoutId: GW, status: st } });
    expect(await w2.svc.reconcile(T, ID)).toEqual({ outcome: 'still_pending', status: 'processing' });
    for (const x of [w, w2]) { expect(x.settle.settleProcessing).not.toHaveBeenCalled(); expect(x.audit.write).not.toHaveBeenCalled(); }
    expect(w2.repo.update).not.toHaveBeenCalled();
  });
  it('not_found before 24 h → counted, NOTHING written (never failed, never re-sent)', async () => {
    const w = build({ p: payout(null), age: PAST, res: { outcome: 'not_found' } });
    expect(await w.svc.reconcile(T, ID)).toEqual({ outcome: 'not_found', status: 'processing' });
    for (const f of [w.settle.settleProcessing, w.repo.update, w.audit.write, w.outbox.write, w.gateway.createPayout, w.repo.reconEscalated]) expect(f).not.toHaveBeenCalled();
  });
  it('not_found at 24 h → ONE escalation (audit + outbox, no amount, no account); already escalated → nothing', async () => {
    const age = PAYOUT_RECON_ESCALATE_HOURS * 60 + 7;
    const w = build({ p: payout(null), age, res: { outcome: 'not_found' } });
    expect(await w.svc.reconcile(T, ID)).toEqual({ outcome: 'escalated', status: 'processing' });
    expect(w.audit.write.mock.calls[0][1]).toMatchObject({ action: 'payout.recon_escalated', actorUserId: 'system', newValue: { reason: 'not_found_at_provider', hoursInProcessing: 24, gatewayIdKnown: false } });
    expect(w.outbox.write.mock.calls[0][1]).toEqual({ tenantId: T, aggregateType: 'payout', aggregateId: ID, eventType: PAYOUT_RECON_UNRESOLVED_EVENT,
      payload: { v: 1, payoutId: ID, reason: 'not_found_at_provider', hoursInProcessing: 24 } });
    expect(JSON.stringify(w.outbox.write.mock.calls[0][1])).not.toMatch(/amount|account|bank/i);
    expect(w.settle.settleProcessing).not.toHaveBeenCalled(); expect(w.repo.update).not.toHaveBeenCalled();
    const again = build({ p: payout(null), age, res: { outcome: 'not_found' }, escalated: true });
    expect(await again.svc.reconcile(T, ID)).toEqual({ outcome: 'not_found', status: 'processing' });
    expect(again.audit.write).not.toHaveBeenCalled(); expect(again.outbox.write).not.toHaveBeenCalled();
  });
  it('unknown → nothing written', async () => {
    const w = build({ p: payout(GW), age: PAST, res: { outcome: 'unknown', reason: 'multiple_matches' } });
    expect(await w.svc.reconcile(T, ID)).toEqual({ outcome: 'unknown', status: 'processing', reason: 'multiple_matches' });
    for (const f of [w.settle.settleProcessing, w.repo.update, w.audit.write, w.outbox.write]) expect(f).not.toHaveBeenCalled();
  });
  it('before the grace, already settled, or gone → skipped: NO provider call, nothing written', async () => {
    for (const o of [{ p: payout(null), age: PAYOUT_RECON_GRACE_MINUTES - 1 }, { p: payout(GW, 'success'), age: PAST }, { p: null, age: PAST }]) {
      const w = build({ ...o, res: { outcome: 'found', gatewayPayoutId: GW, status: 'processed' } });
      expect(await w.svc.reconcile(T, ID)).toEqual({ outcome: 'skipped' });
      for (const f of [w.gateway.getPayoutStatus, w.settle.settleProcessing, w.repo.update, w.audit.write]) expect(f).not.toHaveBeenCalled();
    }
  });
  it('NO answer ever calls createPayout', async () => {
    const answers: PayoutStatusResult[] = [{ outcome: 'not_found' }, { outcome: 'unknown', reason: 'x' },
      ...PROVIDER_PAYOUT_STATUSES.map((status) => ({ outcome: 'found' as const, gatewayPayoutId: GW, status }))];
    for (const res of answers) for (const age of [PAST, 24 * 60 + 1]) {
      const w = build({ p: payout(null), age, res });
      await w.svc.reconcile(T, ID);
      expect(w.gateway.createPayout).not.toHaveBeenCalled();
    }
  });
});

describe('PC-56 FOLLOW-19 · (8) the constants, the SQL, and who may call the provider', () => {
  it('grace 30 min, escalation 24 h, 100 per tick; the edges are inclusive on the DB clock', () => {
    expect([PAYOUT_RECON_GRACE_MINUTES, PAYOUT_RECON_ESCALATE_HOURS, PAYOUT_RECON_BATCH]).toEqual([30, 24, 100]);
    expect([pastGrace(29), pastGrace(30), shouldEscalate(24 * 60 - 1), shouldEscalate(24 * 60)]).toEqual([false, true, false, true]);
  });
  it('the kv_relay candidate read: processing only, past the grace (a parameter), oldest first, bounded — and nothing else', () => {
    const src = read('apps/api/src/modules/payments/repositories/payout.repository.ts');
    expect(src).toContain("`SELECT id::text AS id, tenant_id::text AS tenant_id FROM payouts WHERE status = 'processing' AND updated_at <= now() - make_interval(mins => $1) ORDER BY updated_at ASC, id ASC LIMIT $2`");
  });
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return f === '__tests__' || f === 'node_modules' ? [] : walk(p);
    return /\.ts$/.test(f) && !/\.spec\.ts$/.test(f) ? [p] : [];
  });
  const files = walk(resolve(REPO, 'apps/api/src'));
  const code = (f: string) => readFileSync(f, 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  it('getPayoutStatus is called only by the reconciliation service; createPayout still only by PayoutService.execute', () => {
    const who = (rx: RegExp) => files.flatMap((f) => (code(f).match(rx) ?? []).map(() => f.slice(REPO.length + 1)));
    expect(who(/\.getPayoutStatus\(/g)).toEqual(['apps/api/src/modules/payments/services/payout-reconciliation.service.ts']);
    expect(who(/gateway\.createPayout\(/g)).toEqual(['apps/api/src/modules/payments/services/payout.service.ts']);
    for (const f of ['services/payout-reconciliation.service.ts', 'jobs/payout-reconciliation.job.ts']) {
      expect(code(resolve(REPO, 'apps/api/src/modules/payments', f))).not.toMatch(/createPayout|\.execute\(|requeue|cancel\(/);
    }
  });
  it('the webhook settles through the same method reconciliation calls (one settle path)', () => {
    const h = read('apps/api/src/modules/payments/events/handlers/razorpay-webhook.handler.ts');
    expect(h).toContain("await this.settleProcessing(tx, ev.tenantId, p, ev.outcome, ev.failureCode, 'webhook');");
    // PC-56 FOLLOW-21 L-2: ONE wallet call, posting the legs `settlementLegsFor` derived (it was two hand-written arrays)
    expect((h.match(/this\.wallet\.post\(/g) ?? []).length).toBe(1);
    expect(h).toContain('settlementLegsFor(v, settleOutcome)');
    expect(read('apps/api/src/modules/payments/services/payout-reconciliation.service.ts')).toContain("this.settle.settleProcessing(tx, tenantId, p, act.outcome, failureCode, 'reconciliation')");
  });
});

describe('PC-56 FOLLOW-19 · (9) the clock is in SCHEDULED_JOB_REGISTRY at the table\'s cadence', () => {
  const env = { ...process.env };
  let app: INestApplication | undefined;
  beforeAll(() => {
    process.env.NODE_ENV = process.env.NODE_ENV || 'test';
    process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || fresh();
    process.env.AUTH_HASH_PEPPER = process.env.AUTH_HASH_PEPPER || fresh();
    process.env.SHARD_COUNT = process.env.SHARD_COUNT || '1';
    process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://127.0.0.1:1/follow19_never_dialled';
  });
  afterAll(async () => { await app?.close().catch(() => undefined); process.env = env; });

  it('PaymentsModule registers payout-reconciliation (every 15 minutes)', async () => {
    const { AppModule } = await import('../app.module');
    const { PaymentsModule } = await import('../modules/payments/payments.module');
    app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
    const jobs = app.get<ScheduledJobRegistry>(SCHEDULED_JOB_REGISTRY, { strict: false });
    if (!new Set(jobs.list().map((j) => j.name)).has(PAYOUT_RECONCILIATION_JOB)) app.get(PaymentsModule, { strict: false }).onModuleInit();
    const byName = new Map(jobs.list().map((j) => [j.name, j.intervalMs]));
    expect([PAYOUT_RECONCILIATION_JOB, byName.get(PAYOUT_RECONCILIATION_JOB)]).toEqual(['payout-reconciliation', CLOCK_CADENCE_MS['payout-reconciliation']]);
    expect(CLOCK_CADENCE_MS['payout-reconciliation']).toBe(15 * 60_000);
  }, 120_000);
});
