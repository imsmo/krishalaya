// modules/payments/__tests__/follow2b-payout-monitor-parity.integration.spec.ts · PC-56 FOLLOW-2b, item 6.
//
// THE MONITOR AND THE CLAIM MAY NEVER DRIFT AGAIN. FOLLOW-1a (0257) added three conditions to PayoutRepository.claimQueued
// and the worker's payout-queue-monitor kept the old predicate, so every payout the gate correctly held paged
// PayoutQueueNotDraining as "ready to send and not draining". This spec runs BOTH — the worker's real job and its exported
// QUEUED_PAYOUT_GATES_SQL, and the api's real claimQueued (in a transaction that is rolled back) — as kv_relay, the role
// production runs them as, against the same fixtures, and requires:
//   • the set the monitor calls claimable is exactly the set the claim takes (restricted to this suite's fixtures);
//   • a held payout (unverified destination, a batch not yet due, a retry backoff) is NOT stuck, and is counted in the
//     right `kv_payout_held{reason}` gauge;
//   • a really claimable old payout still counts as stuck (the page still fires for the real thing).
// Gauges are global, so they are asserted as the DIFFERENCE between a tick before and a tick after the fixtures.
// Nothing here moves money: the claim is rolled back, and every fixture payout is cancelled afterwards.
import { randomUUID } from 'node:crypto';
import { Pool, PoolClient } from 'pg';
import { makeTenant, makeUser } from '../../../../test/helpers/fixtures';
import { markBankVerified } from '../../../../test/helpers/bank-verified';
import { TxContext } from '../../../core/database/unit-of-work';
import { PayoutRepository } from '../repositories/payout.repository';
// the worker's job itself, not a copy of its SQL
import { payoutQueueMonitorJob, QUEUED_PAYOUT_GATES_SQL, HELD_REASONS } from '../../../../../worker/src/jobs/payout-queue-monitor.job';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL ? describe : describe.skip;

run('PC-56 FOLLOW-2b · the payout monitor counts what the claim would take, and nothing else (integration, real Postgres)', () => {
  let admin: Pool;
  const tenant = randomUUID();
  const seller = randomUUID(); const maker = randomUUID(); const checker = randomUUID();
  const bankV = randomUUID(); const bankU = randomUUID();
  let settlement = ''; let royalty = '';
  const mine = new Map<string, string>();   // fixture name → payout id

  /** As kv_relay inside one transaction that is ALWAYS rolled back. */
  const asRelay = async <T>(fn: (c: PoolClient) => Promise<T>): Promise<T> => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE kv_relay');
      return await fn(c);
    } finally {
      await c.query('ROLLBACK').catch(() => undefined);
      c.release();
    }
  };

  const tick = async (): Promise<Map<string, number>> => {
    const g = new Map<string, number>();
    const metrics = { setGauge: (n: string, v: number, l?: Record<string, string>) => g.set(l ? `${n}{${l.reason}}` : n, v), inc: () => undefined, observe: () => undefined };
    await asRelay((client) => payoutQueueMonitorJob.run({ client, metrics: metrics as never }));
    return g;
  };

  const newBatch = async (status: 'pending_approval' | 'approved', executeAt: Date): Promise<string> => {
    const id = randomUUID();
    await admin.query(
      `INSERT INTO payout_batches (id, tenant_id, batch_type, total_minor, count, status, prepared_by, prepared_at, cut_off_at, execute_at,
                                   checker_threshold_minor, items_total_minor, decided_by, decided_at)
       VALUES ($1,$2,$3,0,0,$4::text,$5,now(),$6,$6,1000000,0,
               CASE WHEN $4::text = 'pending_approval' THEN NULL ELSE $7::uuid END,
               CASE WHEN $4::text = 'pending_approval' THEN NULL ELSE now() END)`,
      [id, tenant, `f2b_${id.slice(0, 8)}`, status, maker, executeAt.toISOString(), checker]);
    return id;
  };

  const newPayout = async (name: string, o: { bank?: string; batch?: string | null; purpose?: string; ageMin?: number; retryInMin?: number | null } = {}): Promise<string> => {
    const id = randomUUID();
    await admin.query(
      `INSERT INTO payouts (id, tenant_id, user_id, bank_account_id, purpose_id, amount_minor, currency_code, status, provider_code, idempotency_key,
                            batch_id, created_at, next_retry_at, auto_attempts)
       VALUES ($1,$2,$3,$4,$5,1000,'INR','queued','razorpayx',$6,$7, now() - make_interval(mins => $8::int),
               CASE WHEN $9::int IS NULL THEN NULL ELSE now() + make_interval(mins => $9::int) END,
               CASE WHEN $9::int IS NULL THEN 0 ELSE 1 END)   -- ck_payout_retry_shape: a backoff means one attempt was made`,
      [id, tenant, seller, o.bank ?? bankV, o.purpose ?? settlement, `f2b:${id}`, o.batch ?? null, o.ageMin ?? 0, o.retryInMin ?? null]);
    mine.set(name, id);
    return id;
  };

  let before: Map<string, number>;
  let after: Map<string, number>;
  const delta = (k: string) => (after.get(k) ?? 0) - (before.get(k) ?? 0);

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL ?? APP_URL });
    await makeTenant(admin, tenant, 'F2B');
    for (const u of [seller, maker, checker]) await makeUser(admin, u);
    const bank = (id: string, last4: string) => admin.query(
      `INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, account_last4, ifsc, holder_name, vault_ref) VALUES ($1,$2,$3,'bank',$4,'TEST0000F2B','Payee',$5)`,
      [id, seller, tenant, last4, `fa_${id.slice(0, 8)}`]);
    await bank(bankV, '2b01'); await markBankVerified(admin, bankV, tenant);
    await bank(bankU, '2b02');
    const purpose = async (code: string) => String((await admin.query(`SELECT id FROM lookup_values WHERE type_code='payout_purpose' AND tenant_id IS NULL AND code=$1`, [code])).rows[0].id);
    settlement = await purpose('settlement'); royalty = await purpose('course_royalty');

    before = await tick();

    const hour = 60; const day = 24 * 60;
    // claimable
    await newPayout('claimable_old', { ageMin: hour });                                            // stuck: pages
    await newPayout('claimable_fresh', { ageMin: 0 });                                             // claimable, not yet stuck
    await newPayout('batch_due', { batch: await newBatch('approved', new Date(Date.now() - 60_000)), ageMin: 0 });
    await newPayout('retry_over', { ageMin: 2 * hour, retryInMin: -1 });                           // ready since its backoff ended: not stuck
    // held by a gate (the gate working — never stuck)
    await newPayout('dest_unverified', { bank: bankU, ageMin: 2 * day });
    await newPayout('batch_not_due', { batch: await newBatch('approved', new Date(Date.now() + day * 60_000)), ageMin: hour });
    await newPayout('retry_backoff', { ageMin: hour, retryInMin: 30 });
    // not claimable, and in no held gauge (awaiting a checker, or a rides_batch purpose unbatched)
    await newPayout('awaiting_approval', { batch: await newBatch('pending_approval', new Date(Date.now() + hour * 60_000)), ageMin: hour });
    await newPayout('rides_batch_unbatched', { purpose: royalty, ageMin: hour });

    after = await tick();
  }, 60_000);

  afterAll(async () => {
    for (const id of mine.values()) await admin?.query(`UPDATE payouts SET status='cancelled' WHERE id=$1 AND status='queued'`, [id]).catch(() => undefined);
    await admin?.end();
  });

  it('the monitor\'s claimable set IS the claim\'s set (same fixtures, both as kv_relay)', async () => {
    const ids = [...mine.values()];
    const name = (id: string) => [...mine.entries()].find(([, v]) => v === id)?.[0] ?? id;

    const monitorSays = await asRelay(async (c) => (await c.query<{ id: string }>(
      `WITH gates AS (${QUEUED_PAYOUT_GATES_SQL}) SELECT id FROM gates WHERE claimable AND id = ANY($1::uuid[])`, [ids])).rows.map((r) => name(r.id)).sort());

    const claimTakes = await asRelay(async (c) => {
      const tx: TxContext = { query: (sql: string, params?: unknown[]) => c.query(sql, params as any[]) as any, tenantId: '', userId: 'system' } as TxContext;
      const claimed = await new PayoutRepository(null as never).claimQueued(tx, 100_000);
      return claimed.map((x) => x.id).filter((id) => ids.includes(id)).map(name).sort();
    });

    expect(monitorSays).toEqual(['batch_due', 'claimable_fresh', 'claimable_old', 'retry_over']);
    expect(claimTakes).toEqual(monitorSays);
    // the claim was rolled back: nothing moved
    const st = await admin.query(`SELECT DISTINCT status::text s FROM payouts WHERE id = ANY($1::uuid[])`, [ids]);
    expect(st.rows.map((r) => r.s)).toEqual(['queued']);
  });

  it('a held payout is never stuck; a really claimable old payout still is', () => {
    expect(delta('kv_payout_queued_stuck')).toBe(1);          // claimable_old only
  });

  it('each hold is counted under its own reason, every reason exported', () => {
    for (const r of HELD_REASONS) expect(after.has(`kv_payout_held{${r}}`)).toBe(true);
    expect(delta('kv_payout_held{destination_not_verified}')).toBe(1);
    expect(delta('kv_payout_held{batch_not_due}')).toBe(1);
    expect(delta('kv_payout_held{retry_backoff}')).toBe(1);
    // the unverified destination has waited two days: past the 24 h ticket line (PayoutHeldDestinationNotVerified)
    expect(after.get('kv_payout_oldest_held_minutes{destination_not_verified}')).toBeGreaterThanOrEqual(2 * 24 * 60);
  });
});
