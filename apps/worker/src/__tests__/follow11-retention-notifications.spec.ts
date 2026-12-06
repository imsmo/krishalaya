// apps/worker/src/__tests__/follow11-retention-notifications.spec.ts · PC-56 FOLLOW-11 R-2 (FOLLOW-6 N-3), unit (no database).
// The retention sweep no longer tries a row DELETE on `notifications` (kv_relay holds no DELETE there, and is granted none): that table's
// retention is the whole-partition drop in the owner-run db/scripts/archive-partitions.js, dark behind `notification_retention`. The skip
// is counted by name; every other delete rule still sweeps exactly as before.
import { retentionEnforcerJob, PARTITION_DROP_RETENTION } from '../jobs/retention-enforcer.job';

describe('PC-56 FOLLOW-11 R-2 · retention-enforcer leaves notifications to the partition drop', () => {
  const run = async (policies: Array<{ table_name: string; active_months: number; active_days: number | null }>) => {
    const sql: Array<{ text: string; params: unknown[] }> = [];
    const client = {
      query: async (text: string, params: unknown[] = []) => {
        sql.push({ text, params });
        if (/FROM data_retention_policies/.test(text)) return { rows: policies.map((p) => ({ ...p, action: 'delete' })) };
        if (/information_schema\.columns/.test(text)) return { rows: [{ ok: true }] };
        if (/^\s*DELETE/.test(text)) return { rowCount: 2, rows: [] };
        throw new Error(`unexpected statement: ${text}`);
      },
    };
    const metrics: Array<[string, Record<string, string> | undefined, number | undefined]> = [];
    await retentionEnforcerJob.run({ client: client as never, metrics: { inc: (n: string, l?: Record<string, string>, v?: number) => metrics.push([n, l, v]) } as never });
    return { sql, metrics };
  };

  it('names exactly notifications as a partition-drop table', () => {
    expect([...PARTITION_DROP_RETENTION]).toEqual(['notifications']);
    expect(Object.isFrozen(PARTITION_DROP_RETENTION)).toBe(true);
  });

  it('a 6-month notifications rule runs NO statement on notifications and is counted as skipped (partition_drop); another rule still sweeps', async () => {
    const { sql, metrics } = await run([
      { table_name: 'notifications', active_months: 6, active_days: null },
      { table_name: 'webhook_deliveries', active_months: 0, active_days: 90 },
    ]);
    expect(sql.filter((s) => /notifications/.test(s.text) || s.params.includes('notifications'))).toEqual([]);
    expect(sql.filter((s) => /^\s*DELETE/.test(s.text)).map((s) => [/FROM "(\w+)"/.exec(s.text)?.[1], s.params])).toEqual([['webhook_deliveries', ['90 days']]]);
    expect(metrics).toContainEqual(['kv_retention_skipped', { table: 'notifications', reason: 'partition_drop' }, undefined]);
    expect(metrics).toContainEqual(['kv_retention_purged_total', undefined, 2]);
  });
});
