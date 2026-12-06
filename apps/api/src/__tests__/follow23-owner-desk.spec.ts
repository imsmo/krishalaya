// src/__tests__/follow23-owner-desk.spec.ts · PC-56 FOLLOW-23 — THE OWNER NOTICE REACHES THE LENDING DESK, CANNOT BE MUTED, AND EVERY
// SCREEN SAYS "NOT PAID" (unit).
//
// MONEY-ADJACENT (Law 9): words and recipients only. Pins, with no database and no network:
//   (1) N-1 · a loan's notice is for the holders of `payout.approve` OR `loan.manage`, each resolved on its own (a deny is subtracted per
//       (user, permission)), de-duplicated, capped at 50, ordered; co-op unchanged;
//   (2) N-2 · 0278 locks exactly `payout.owner_replan` (and self-checks it); the seed's row says the same; the fan-out's rule
//       (`resolveChannels`) sends a locked event to a recipient who opted out;
//   (3) N-3 · the admin-api copy of the display rule is byte-identical to apps/api's declarations;
//   (4) N-5 · `displayForKnownProducer`, and a co-op run's lines read `not_paid` for a failed line without reading the reservation column.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { uuidv7 } from '../core/database/uuid.util';
import {
  OWNER_RECIPIENTS, MAX_OWNER_RECIPIENTS, payoutDisplay, displayForKnownProducer, producerOf, PayoutProducer, ProducerColumns,
} from '../modules/payments/domain/payout-settlement';
import { ownerReplanRecipients } from '../modules/payments/repositories/payout-owner-recipients.repository';
import { resolveChannels } from '../modules/communication/domain/channel-resolution';
import { CoopPayoutRepository } from '../modules/memberships/repositories/coop-payout.repository';

const REPO = resolve(__dirname, '../../../..');
const read = (f: string) => readFileSync(resolve(REPO, f), 'utf8');
const M0278 = read('db/migrations/0278_follow23_payout_owner_replan_locked.sql');
const SQL0278 = M0278.split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n');
const SEED = read('db/seeds/core/0007_notification_events_templates.sql');
const API_RULE = read('apps/api/src/modules/payments/domain/payout-settlement.ts');
const ADMIN_COPY = read('apps/admin-api/src/modules/payout-ops/domain/payout-display.ts');
const COOP_SRC = read('apps/api/src/modules/memberships/repositories/coop-payout.repository.ts');

describe('PC-56 FOLLOW-23 · (1) N-1 · the lending desk hears of a failed loan payout', () => {
  it('loan → payout.approve OR loan.manage; co-op → tenant_admin (unchanged); platform ops → nobody; the cap stays 50', () => {
    expect(OWNER_RECIPIENTS).toEqual({
      tenant_lending_desk: { kind: 'permission', codes: ['payout.approve', 'loan.manage'] },
      coop_admin: { kind: 'role', code: 'tenant_admin' },
      platform_ops: null,
    });
    expect(MAX_OWNER_RECIPIENTS).toBe(50);
  });
  it('ONE statement, bound to the tenant, both codes, the ungrantable list, the cap; the answer is the rows in order', async () => {
    const tx = { query: jest.fn(async () => ({ rows: [{ user_id: 'u-1' }, { user_id: 'u-2' }] })) };
    expect(await ownerReplanRecipients(tx as never, 't-f23', OWNER_RECIPIENTS.tenant_lending_desk!)).toEqual(['u-1', 'u-2']);
    expect(tx.query).toHaveBeenCalledTimes(1);
    const [sql, params] = tx.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(params[0]).toBe('t-f23');
    expect(params[1]).toEqual(['payout.approve', 'loan.manage']);
    expect(params[2]).toEqual(expect.arrayContaining(['*', 'payout.approve']));
    expect(params[3]).toBe(50);
    expect(sql).toMatch(/ORDER BY 1 LIMIT \$4/);
    expect(sql).toMatch(/SELECT DISTINCT h\.user_id::text/);   // de-duplicated: a person holding both is told once
  });
  it('per permission: every clause carries its code; the deny is subtracted on (user, code) — a deny of one never hides the other', async () => {
    const tx = { query: jest.fn(async () => ({ rows: [] })) };
    await ownerReplanRecipients(tx as never, 't-f23', OWNER_RECIPIENTS.tenant_lending_desk!);
    const sql = (tx.query.mock.calls[0] as unknown as [string])[0];
    for (const cte of ['base', 'grants', 'denies', 'desk']) {
      const body = sql.slice(sql.indexOf(`${cte} AS (`), sql.indexOf(')', sql.indexOf(`${cte} AS (`) + cte.length + 6));
      expect({ cte, code: /AS code/.test(body) }).toEqual({ cte, code: true });
    }
    expect(sql.match(/permission_code = ANY\(\$2::text\[\]\)/g)?.length).toBe(4);
    expect(sql).toMatch(/\(SELECT user_id, code FROM base UNION SELECT user_id, code FROM grants UNION SELECT user_id, code FROM desk\)\s+EXCEPT\s+SELECT user_id, code FROM denies/);
    expect(sql).not.toMatch(/NOT IN \(SELECT user_id FROM denies\)/);
  });
  it('the co-op rule is the role branch, unchanged (one code, not an array)', async () => {
    const tx = { query: jest.fn(async () => ({ rows: [] })) };
    await ownerReplanRecipients(tx as never, 't-f23', OWNER_RECIPIENTS.coop_admin!);
    expect((tx.query.mock.calls[0] as unknown as [string, unknown[]])[1]).toEqual(['t-f23', 'tenant_admin', 50]);
  });
});

describe('PC-56 FOLLOW-23 · (2) N-2 · payout.owner_replan cannot be muted', () => {
  it('0278 sets user_can_opt_out = false for exactly that one row, and self-checks it (aborts if it can still be muted)', () => {
    expect(SQL0278.match(/UPDATE notification_events/g)).toHaveLength(1);
    expect(SQL0278).toContain("UPDATE notification_events SET user_can_opt_out = false WHERE code = 'payout.owner_replan';");
    expect(SQL0278).toMatch(/IF e\.user_can_opt_out IS DISTINCT FROM false THEN\s+RAISE EXCEPTION '0278: payout\.owner_replan can still be muted/);
    expect(SQL0278).toMatch(/IF NOT FOUND THEN\s+RAISE EXCEPTION/);
  });
  it('0278 grants nothing, adds no flag, no template, no wording, no lock class; deletes no preference row', () => {
    expect(SQL0278).not.toMatch(/\bGRANT\b|\bREVOKE\b|feature_flags|ALTER TABLE|CREATE |INSERT INTO|DELETE FROM|notification_templates|opt_out_lock_class\s*=/i);
  });
  it('seed core/0007 carries the same value (false) on its catalogue row for this code, and its D-10 lock list is unchanged', () => {
    const rows = SEED.split('\n').filter((l) => l.startsWith(" ('payout.owner_replan', "));
    expect(rows).toEqual([" ('payout.owner_replan', 'A payout could not be completed and must be planned again', 'important', '[\"push\",\"inapp\"]', false, false)"]);
    const locks = SEED.slice(SEED.lastIndexOf('UPDATE notification_events e SET user_can_opt_out = false'));
    expect(locks).not.toContain('payout.owner_replan');
  });
  it('the fan-out\'s rule (resolveChannels): a locked event is sent to a recipient who opted out; the same opt-out mutes a switchable one', () => {
    const optedOut = new Map([['push', false], ['inapp', false]] as const);
    const ev = (userCanOptOut: boolean) => ({ code: 'payout.owner_replan', priority: 'important' as const, defaultChannels: ['push', 'inapp'] as ('push' | 'inapp')[], userCanOptOut });
    const at = new Date('2026-12-06T06:00:00Z');
    expect(resolveChannels(ev(false), optedOut as never, null, at)).toEqual({ channels: ['push', 'inapp'], suppressed: [] });
    expect(resolveChannels(ev(true), optedOut as never, null, at).channels).toEqual([]);
  });
});

describe('PC-56 FOLLOW-23 · (3) N-3 · the admin-api copy of the display rule is the api\'s, byte for byte', () => {
  // the same extraction as wave-reports/records-scripts/follow23/gen-display-copy.py
  const STARTS = ['export type PayoutProducer ', 'export interface SettlementPayout ', 'const UUID ', 'const LOAN_KEY ', 'const COOP_KEY ', 'const same ',
    'export type ProducerColumns ', 'export function producerOf(', 'export type PayoutDisplayStatus ', 'export const NOT_PAID',
    'export function payoutDisplay(', 'export function displayForKnownProducer('];
  const blocks = () => {
    const lines = API_RULE.split('\n');
    return STARTS.map((st) => {
      const at = lines.flatMap((l, i) => (l.startsWith(st) ? [i] : []));
      expect({ st, n: at.length }).toEqual({ st, n: 1 });
      const i = at[0]; if (!lines[i].trimEnd().endsWith('{')) return lines[i];
      let j = i; while (lines[j] !== '}') j += 1;
      return lines.slice(i, j + 1).join('\n');
    });
  };
  it('the region between the markers is exactly the api\'s twelve declarations, in order', () => {
    const begin = '// ---- BEGIN COPY (byte-identical to apps/api payout-settlement.ts; pinned) ----\n';
    const region = ADMIN_COPY.slice(ADMIN_COPY.indexOf(begin) + begin.length, ADMIN_COPY.indexOf('// ---- END COPY ----'));
    expect(ADMIN_COPY.indexOf(begin)).toBeGreaterThan(0);
    expect(region).toBe(`${blocks().join('\n')}\n`);
  });
  it('nothing after the end marker (the copy is the whole rule)', () => {
    expect(ADMIN_COPY.slice(ADMIN_COPY.indexOf('// ---- END COPY ----'))).toBe('// ---- END COPY ----\n');
  });
});

describe('PC-56 FOLLOW-23 · (4) N-5 · a known producer\'s word, and the co-op run\'s lines', () => {
  const PRODUCERS: PayoutProducer[] = ['member_withdrawal', 'loan_disbursement', 'coop_run', 'unidentified'];
  const STATUSES = ['queued', 'processing', 'success', 'failed', 'reversed', 'cancelled'];
  it('reversed → not_paid for every producer but a member\'s withdrawal; every other status is itself', () => {
    for (const p of PRODUCERS) for (const s of STATUSES) {
      const want = s !== 'reversed' ? { displayStatus: s, moneyReturned: false }
        : p === 'member_withdrawal' ? { displayStatus: 'reversed', moneyReturned: true } : { displayStatus: 'not_paid', moneyReturned: false };
      expect({ p, s, ...displayForKnownProducer(p, s) }).toEqual({ p, s, ...want });
    }
  });
  it('payoutDisplay = displayForKnownProducer(producerOf(row)) for every producer shape × status', () => {
    const id = uuidv7(); const u = uuidv7(); const run = uuidv7(); const app = uuidv7();
    const rows: ProducerColumns[] = [
      { id, userId: u, idempotencyKey: `payout:${id}`, ledgerTxnId: 'txn', referenceType: null, referenceId: null },
      { id, userId: u, idempotencyKey: `loan-disb:${run}:${app}`, ledgerTxnId: null, referenceType: 'loan_application', referenceId: app },
      { id, userId: u, idempotencyKey: `coop-run:${run}:${u}`, ledgerTxnId: null, referenceType: 'coop_payout_run', referenceId: run },
      { id, userId: u, idempotencyKey: `payout:${id}`, ledgerTxnId: null, referenceType: null, referenceId: null },
    ];
    for (const r of rows) for (const s of STATUSES) expect(payoutDisplay({ ...r, status: s })).toEqual(displayForKnownProducer(producerOf(r), s));
  });
  it('getRun(): every line carries displayStatus — a failed (reversed) line reads not_paid; status is unchanged', async () => {
    const q = jest.fn()
      .mockResolvedValueOnce({ rows: [{ id: 'run-1', total_minor: '300', created_at: '2026-12-06T00:00:00Z' }] })
      .mockResolvedValueOnce({ rows: [
        { user_id: 'u1', amount_minor: '200', status: 'reversed', gateway_payout_id: 'g1', failure_reason: 'rejected' },
        { user_id: 'u2', amount_minor: '100', status: 'success', gateway_payout_id: 'g2', failure_reason: null },
      ] });
    const repo = new CoopPayoutRepository({ forTenant: () => ({ query: q }) } as never);
    const r = await repo.getRun('t-f23', 'run-1') as { lines: Record<string, unknown>[] };
    expect(r.lines.map((l) => [l.status, l.displayStatus])).toEqual([['reversed', 'not_paid'], ['success', 'success']]);
    expect((q.mock.calls[1] as unknown as [string])[0]).not.toMatch(/ledger_txn_id|idempotency_key/);
  });
  it('the co-op repository derives the word from the known producer, and still never names the reservation column (FOLLOW-21 pin)', () => {
    const code = COOP_SRC.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    expect(code).toContain("displayStatus: displayForKnownProducer('coop_run', String(x.status)).displayStatus");
    expect(code).not.toMatch(/ledger_txn_id|wallet|ledger_/);
  });
});
