// test/helpers/sms-budget-day.ts · PC-56 HARDEN-2 (0268). sms_spend_daily refuses DELETE for every role, the owner included (a statement
// trigger), and a budget day is born with every counter 0. A suite that fixes its clock to one day must still leave that day empty for
// the next suite: this is the one place a fixture steps outside the table's triggers to do it — as the OWNER, in its own transaction,
// with triggers off (session_replication_role = replica). Never used to arrange anything a role's power is asserted against.
import type { Pool } from 'pg';

export async function testResetSmsBudgetDay(db: Pool, day: string): Promise<void> {
  const c = await db.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SET LOCAL session_replication_role = replica`);
    await c.query(`DELETE FROM sms_spend_daily WHERE day = $1::date`, [day]);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally { c.release(); }
}

/** A budget day already spent to `paise`, arranged the way the table allows: born empty, then counted UP. */
export async function arrangeSmsBudgetSpent(db: Pool, day: string, paise: number): Promise<void> {
  await db.query(`INSERT INTO sms_spend_daily (day, scope) VALUES ($1::date, 'platform') ON CONFLICT (day, scope) DO NOTHING`, [day]);
  await db.query(`UPDATE sms_spend_daily SET estimated_paise = GREATEST(estimated_paise, $2::bigint), updated_at = now() WHERE day = $1::date AND scope = 'platform'`, [day, paise]);
}
