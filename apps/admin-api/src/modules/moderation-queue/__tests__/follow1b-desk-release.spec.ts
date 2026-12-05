// apps/admin-api/src/modules/moderation-queue/__tests__/follow1b-desk-release.spec.ts · PC-56 FOLLOW-1b (unit; no DB).
// 0258 refuses `held → published` unless the writing transaction named the desk. The desk's RELEASE is the one writer of that
// name in admin-api: it sets it (transaction-local) right before its UPDATE and clears it right after. HOLD and REMOVE never name
// it (they do not move a listing to `published`). The live proof is follow1b-desk-release.integration.spec.ts.
import { ModerationQueueRepository } from '../repositories/moderation-queue.repository';

function fakeClient() {
  const sqls: { sql: string; params?: unknown[] }[] = [];
  return { sqls, query: jest.fn(async (sql: string, params?: unknown[]) => { sqls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params }); return { rows: [], rowCount: 1 }; }) };
}

describe('FOLLOW-1b · the desk names itself to 0258 for exactly its RELEASE statement', () => {
  const repo = new ModerationQueueRepository({} as never);
  it('applyRelease: set moderation → UPDATE … status = published → clear, in that order', async () => {
    const c = fakeClient();
    await repo.applyRelease(c as never, 'L1', 'op-1');
    expect(c.sqls.map((s) => s.sql.slice(0, 70))).toEqual([
      "SELECT set_config('krishalaya.listing_release', 'moderation', true)",
      expect.stringMatching(/^UPDATE listings SET status = 'published'/),
      "SELECT set_config('krishalaya.listing_release', '', true)",
    ]);
  });
  it('applyHold and applyRemoval never name a release path', async () => {
    const c = fakeClient();
    await repo.applyHold(c as never, 'L1', 'o1', new Date(), 'op-1');
    await repo.applyRemoval(c as never, 'L1', 'op-1');
    expect(c.sqls.some((s) => s.sql.includes('krishalaya.listing_release'))).toBe(false);
  });
});
