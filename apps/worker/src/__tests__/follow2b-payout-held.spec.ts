// apps/worker/src/__tests__/follow2b-payout-held.spec.ts · PC-56 FOLLOW-2b, item 6.
// The queue monitor fell behind claimQueued (0257 added three conditions) and paged on every payout the gate held. Pinned here:
//   • the claimable verdict carries ALL FOUR of the claim's conditions, and only a claimable payout can be "stuck";
//   • each held flag is the negation of exactly one claim condition (or the not-yet-due clock), never a stall;
//   • every held reason is exported each tick, zeros included, under kv_payout_held / kv_payout_oldest_held_minutes;
//   • the stale `kv_payouts_awaiting_approval` claim is gone.
// The same behaviour on REAL rows (held → not stuck, old claimable → stuck, monitor set = claim set) is proven by
// apps/api/src/modules/payments/__tests__/follow2b-payout-monitor-parity.integration.spec.ts, which runs this job as kv_relay.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { payoutQueueMonitorJob, QUEUED_PAYOUT_GATES_SQL, HELD_REASONS } from '../jobs/payout-queue-monitor.job';

const norm = (s: string) => String(s).replace(/--[^\n]*/g, '').replace(/\s+/g, ' ');
const CLAIM_SRC = readFileSync(join(__dirname, '../../../api/src/modules/payments/repositories/payout.repository.ts'), 'utf8');
const claimSql = norm(CLAIM_SRC.slice(CLAIM_SRC.indexOf('async claimQueued('), CLAIM_SRC.indexOf('async promoteToWageLane(')));

function run(row: Record<string, string>) {
  const sqls: string[] = [];
  const g = new Map<string, number>();
  const client = { query: jest.fn(async (sql: string) => { sqls.push(norm(sql)); return { rows: [row], rowCount: 1 }; }) };
  const metrics = { setGauge: (n: string, v: number, l?: Record<string, string>) => g.set(l ? `${n}{${l.reason}}` : n, v), inc: jest.fn(), observe: jest.fn() };
  return payoutQueueMonitorJob.run({ client: client as never, metrics: metrics as never }).then(() => ({ sqls, g }));
}

describe('FOLLOW-2b · the monitor speaks the claim\'s words', () => {
  const gates = norm(QUEUED_PAYOUT_GATES_SQL);

  it.each([
    ['the batch is due', "(b.execute_at IS NULL OR b.execute_at <= now())"],
    ['the destination passed the ₹1 gate', 'kv_payout_destination_verified(p.bank_account_id)'],
    ['the retry backoff has passed', '(p.next_retry_at IS NULL OR p.next_retry_at <= now())'],
    ['an approved or executing batch', "b.status IN ('approved','executing')"],
    ['rides_batch is never claimed unbatched', "COALESCE((lv.meta->>'rides_batch')::boolean, false)"],
  ])('%s — in the claim AND in the monitor', (_label, cond) => {
    expect(claimSql).toContain(cond);
    expect(gates).toContain(cond);
  });

  it('claimable is the AND of all four conditions; the held flags are their negations', () => {
    expect(gates).toContain('(g.batch_ok AND g.destination_ok AND g.retry_ok AND g.purpose_ok) AS claimable');
    expect(gates).toContain('NOT g.destination_ok AS held_destination_not_verified');
    expect(gates).toContain('NOT g.retry_ok AS held_retry_backoff');
    expect(gates).toContain('g.batch_not_due AS held_batch_not_due');
    expect(gates).toMatch(/b\.execute_at > now\(\), false\) AS batch_not_due/);
    expect(gates).toContain("WHERE p.status = 'queued'");
  });

  it('the stuck clock starts when the last gate opened (approval, decision, execute_at, backoff end)', () => {
    expect(gates).toContain('GREATEST(p.created_at, COALESCE(b.approved_at, p.created_at), b.decided_at, b.execute_at, p.next_retry_at) AS ready_at');
  });

  it('only a CLAIMABLE payout can be stuck; held payouts are counted per reason; no row is written', async () => {
    const { sqls } = await run({});
    expect(sqls).toHaveLength(1);
    expect(sqls[0]).toMatch(/FROM gates WHERE claimable AND ready_at < now\(\) - make_interval\(mins => \$1\)\)::text AS queued_stuck/);
    expect(sqls[0]).toContain('FROM gates WHERE held_destination_not_verified)::text AS held_destination_not_verified');
    expect(sqls[0]).toContain('FROM gates WHERE held_batch_not_due)::text AS held_batch_not_due');
    expect(sqls[0]).toContain('FROM gates WHERE held_retry_backoff)::text AS held_retry_backoff');
    expect(/INSERT|UPDATE|DELETE/.test(sqls[0])).toBe(false);
  });
});

describe('FOLLOW-2b · held gauges', () => {
  it('a held payout lands in its own reason and not in stuck; a claimable old payout still pages', async () => {
    const { g } = await run({
      queued_stuck: '1', processing_stuck: '0', oldest_claimable_mins: '60',
      held_destination_not_verified: '2', held_batch_not_due: '1', held_retry_backoff: '3',
      oldest_held_destination_not_verified: '2880', oldest_held_batch_not_due: '60', oldest_held_retry_backoff: '5',
    });
    expect(g.get('kv_payout_queued_stuck')).toBe(1);
    expect(g.get('kv_payout_held{destination_not_verified}')).toBe(2);
    expect(g.get('kv_payout_held{batch_not_due}')).toBe(1);
    expect(g.get('kv_payout_held{retry_backoff}')).toBe(3);
    expect(g.get('kv_payout_oldest_held_minutes{destination_not_verified}')).toBe(2880);
    expect(g.get('kv_payout_oldest_held_minutes{batch_not_due}')).toBe(60);
    expect(g.get('kv_payout_oldest_held_minutes{retry_backoff}')).toBe(5);
  });

  it('every reason is exported every tick, zeros included', async () => {
    const { g } = await run({});
    expect([...HELD_REASONS]).toEqual(['destination_not_verified', 'batch_not_due', 'retry_backoff']);
    for (const r of HELD_REASONS) {
      expect(g.get(`kv_payout_held{${r}}`)).toBe(0);
      expect(g.get(`kv_payout_oldest_held_minutes{${r}}`)).toBe(0);
    }
    expect(g.get('kv_payout_queued_stuck')).toBe(0);
  });
});

describe('FOLLOW-2b · alerts, runbook and comments tell the truth', () => {
  const root = join(__dirname, '../../../..');
  const alerts = readFileSync(join(root, 'ops/alerts/payout-alerts.yml'), 'utf8');
  const runbook = readFileSync(join(root, 'ops/runbooks/payout-stuck-or-mismatch.md'), 'utf8');
  const job = readFileSync(join(__dirname, '../jobs/payout-queue-monitor.job.ts'), 'utf8');

  it('a destination held over 24 h is a TICKET, never a page', () => {
    const i = alerts.indexOf('alert: PayoutHeldDestinationNotVerified');
    expect(i).toBeGreaterThan(-1);
    const rule = alerts.slice(i, alerts.indexOf('- alert:', i + 1) === -1 ? undefined : alerts.indexOf('- alert:', i + 1));
    expect(rule).toContain('kv_payout_oldest_held_minutes{namespace="krishalaya",reason="destination_not_verified"} > 1440');
    expect(rule).toContain('severity: ticket');
    expect(rule).not.toContain('severity: page');
  });

  it('the runbook has a held-payouts section and no longer cites a gauge that does not exist as if it did', () => {
    expect(runbook).toContain('kv_payout_held');
    expect(runbook).toContain('PayoutHeldDestinationNotVerified');
    expect(runbook).not.toMatch(/that is `kv_payouts_awaiting_approval`/);
    expect(job).not.toMatch(/it already has its own gauge/);
  });
});
