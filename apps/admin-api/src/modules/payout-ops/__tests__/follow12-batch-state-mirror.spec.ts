// apps/admin-api/src/modules/payout-ops/__tests__/follow12-batch-state-mirror.spec.ts · PC-56 FOLLOW-12 (Law 5).
//
// admin-api never imports tenant-realm code at runtime (Law 11), so the batch machine is MIRRORED in domain/payout-batch.state.ts.
// This spec (tests only, like admin11-config-plane.spec.ts) imports the api's EXPORTED table and fails if the two drift: the
// statuses must be identical, and every (from, to) pair — generated from the api's table, not written by hand — must get the
// same answer from both. It also pins what FOLLOW-12 reads off the machine: decisions are taken only from pending_approval, and
// there is no return edge out of it.
import {
  PAYOUT_BATCH_STATUSES as API_STATUSES, PAYOUT_BATCH_TRANSITIONS as API_TABLE, canTransition as apiCanTransition,
} from '../../../../../api/src/modules/payments/domain/payout-batch.state';
import {
  DECIDABLE_STATUS, LEGACY_BATCH_STATUSES, PAYOUT_BATCH_STATUSES, PAYOUT_BATCH_TRANSITIONS, STORED_BATCH_STATUSES, canTransition,
  returnTarget,
} from '../domain/payout-batch.state';
import { adminApprovalRefusal, adminReturnRefusal } from '../domain/batch-approval';

const pairs = API_STATUSES.flatMap((f) => API_STATUSES.map((t) => [f, t] as const));

describe('FOLLOW-12 · the console\'s batch machine is the api\'s, edge for edge', () => {
  it('the statuses are identical, in order', () => {
    expect([...PAYOUT_BATCH_STATUSES]).toEqual([...API_STATUSES]);
  });

  it(`all ${API_STATUSES.length * API_STATUSES.length} (from, to) pairs, generated from the api's exported table, agree`, () => {
    const api = pairs.map(([f, t]) => `${f}->${t}:${apiCanTransition(f, t)}`);
    const mine = pairs.map(([f, t]) => `${f}->${t}:${canTransition(f, t)}`);
    expect(mine).toEqual(api);
    expect(pairs.length).toBe(64);
  });

  it('the tables are structurally equal (no extra key, no reordered arm)', () => {
    expect(JSON.parse(JSON.stringify(PAYOUT_BATCH_TRANSITIONS))).toEqual(JSON.parse(JSON.stringify(API_TABLE)));
  });

  it('`returned` is a stored legacy status only: outside the machine, no edge in or out', () => {
    expect([...LEGACY_BATCH_STATUSES]).toEqual(['returned']);
    expect(STORED_BATCH_STATUSES).toContain('returned');
    for (const s of API_STATUSES) {
      expect(canTransition(s, 'returned')).toBe(false);
      expect(canTransition('returned', s)).toBe(false);
    }
  });

  it('a decision is taken only from pending_approval, and the machine has no return edge out of it', () => {
    expect(DECIDABLE_STATUS).toBe('pending_approval');
    expect(apiCanTransition('pending_approval', 'approved')).toBe(true);
    expect(apiCanTransition('pending_approval', 'open')).toBe(false);
    for (const s of [...API_STATUSES, 'returned']) expect([s, returnTarget(s)]).toEqual([s, null]);
  });

  it('the admin gates refuse NOT_PENDING from exactly the states the machine gives no approve edge (pending_approval excepted by name)', () => {
    for (const s of API_STATUSES) {
      const r = adminApprovalRefusal({ status: s, preparedBy: 'maker', approverAdminId: 'operator' });
      const pendingByMachine = s === DECIDABLE_STATUS && apiCanTransition(s, 'approved');
      expect([s, r === 'PAYOUT_BATCH_NOT_PENDING']).toEqual([s, !pendingByMachine]);
      const back = adminReturnRefusal({ status: s, reason: 'a reason long enough to be read by the maker' });
      expect([s, back === 'PAYOUT_BATCH_NOT_PENDING']).toEqual([s, s !== DECIDABLE_STATUS]);
    }
  });
});
