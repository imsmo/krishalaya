// modules/payments/__tests__/follow17-dead-read-gone.spec.ts · PC-56 FOLLOW-17 E-2 (build_follow16_notes.md F16-5).
// PayoutRepository.awaitingApproval(systemTx) was a raw cross-tenant SUM over payouts ⋈ payout_batches with no tenant predicate, and
// nothing called it. It is deleted; this pins that it stays deleted and that the claim specs which used it as a slice marker still
// cut the claim at a method that exists (a missing marker makes indexOf -1, and the slice silently grows to the end of the file).
import * as fs from 'fs';
import * as path from 'path';

describe('FOLLOW-17 E-2 · the raw cross-tenant awaiting-approval read is gone', () => {
  const repo = fs.readFileSync(path.join(__dirname, '..', 'repositories', 'payout.repository.ts'), 'utf8');
  const code = repo.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  it('PayoutRepository declares no awaitingApproval method', () => {
    expect(code).not.toMatch(/\bawaitingApproval\s*\(/);
  });

  it('no payouts ⋈ payout_batches aggregate without a tenant predicate is left in the repository', () => {
    expect(code).not.toMatch(/JOIN payout_batches b ON b\.id = p\.batch_id\s+WHERE p\.status='queued' AND b\.status NOT IN/);
  });

  it('the claim specs\' slice marker exists exactly once, after claimQueued', () => {
    expect(code.split('async promoteToWageLane(').length).toBe(2);
    expect(code.indexOf('async claimQueued(')).toBeGreaterThan(-1);
    expect(code.indexOf('async promoteToWageLane(')).toBeGreaterThan(code.indexOf('async claimQueued('));
  });
});
