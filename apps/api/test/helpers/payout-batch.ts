// test/helpers/payout-batch.ts · PC-56 HARDEN-2 (0268). Since 0268 a payout batch is born a DRAFT (open or pending_approval,
// undecided) and moves only along the batch state machine; a payout is born only into a draft batch of its own tenant; the maker
// never decides their own batch; execute_at never moves earlier. Fixtures that need a decided batch arrange it the way the real
// path makes one — born pending_approval, payouts born INTO it, then decided by a DIFFERENT person — as the owner.
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';

export interface ArrangeBatch {
  tenant: string;
  maker: string;
  executeAt: Date;
  /** Defaults to executeAt (a batch whose cut-off and execution coincide). */
  cutOffAt?: Date;
  batchType?: string;
  thresholdMinor?: bigint | string | null;
  id?: string;
}

/** A pending_approval batch, prepared by `maker`, undecided, items_total_minor 0. */
export async function arrangePendingBatch(db: Pool, o: ArrangeBatch): Promise<string> {
  const id = o.id ?? randomUUID();
  await db.query(
    `INSERT INTO payout_batches (id, tenant_id, batch_type, total_minor, count, status, prepared_by, prepared_at, cut_off_at, execute_at,
                                 checker_threshold_minor, items_total_minor)
     VALUES ($1, $2, $3, 0, 0, 'pending_approval', $4, now(), $5, $6, $7, 0)`,
    [id, o.tenant, o.batchType ?? `fx_${id.slice(0, 8)}`, o.maker, (o.cutOffAt ?? o.executeAt).toISOString(), o.executeAt.toISOString(),
     o.thresholdMinor == null ? null : String(o.thresholdMinor)]);
  return id;
}

/** The decision, by `checker` (never the maker — 0268's CHECK refuses that for everyone). */
export async function decideBatch(db: Pool, batchId: string, decision: 'approved' | 'rejected', checker: string,
  note = decision === 'rejected' ? 'rejected by a test fixture (HARDEN-2 helper)' : null): Promise<void> {
  await db.query(
    `UPDATE payout_batches SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4 WHERE id = $1`,
    [batchId, decision, checker, note]);
}

/**
 * THE TEST CLOCK — the one place a fixture steps outside the triggers, and only to stand in for the passage of time.
 * A real batch becomes due because the clock reaches its execute_at; a test cannot wait hours, and 0268 refuses moving execute_at
 * earlier for every role (the owner included). So, as the OWNER, in its own transaction, with the row triggers off
 * (session_replication_role = replica — CHECK constraints still hold), this moves the batch's window into the past.
 * Never used to arrange anything a role's power is asserted against.
 */
export async function testClockMakeBatchDue(db: Pool, batchId: string): Promise<void> {
  const c = await db.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SET LOCAL session_replication_role = replica`);
    await c.query(`UPDATE payout_batches SET cut_off_at = now() - interval '2 minutes', execute_at = now() - interval '1 minute' WHERE id = $1`, [batchId]);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally { c.release(); }
}

/**
 * PC-56 FOLLOW-18 · THE TEST CLOCK, FURTHER BACK: moves a batch's window `hoursAgo` hours into the past (execute_at = now() − hoursAgo h,
 * cut_off_at a minute before it) — standing in for days passing over a SIGNED batch, which a test cannot wait for and which 0268 refuses
 * every role (execute_at never moves earlier). Same discipline as testClockMakeBatchDue: the owner, its own transaction, row triggers off
 * (CHECK constraints still hold), only the two clock columns. Never used to arrange anything a role's power is asserted against.
 */
export async function testClockAgeBatch(db: Pool, batchId: string, hoursAgo: number): Promise<void> {
  const c = await db.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SET LOCAL session_replication_role = replica`);
    await c.query(
      `UPDATE payout_batches SET cut_off_at = now() - make_interval(hours => $2::int) - interval '1 minute', execute_at = now() - make_interval(hours => $2::int) WHERE id = $1`,
      [batchId, hoursAgo]);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally { c.release(); }
}
