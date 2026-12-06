// modules/payments/__tests__/settlement-statements-cadence-job.spec.ts · the ScheduledJob wrapper that
// wires the (previously-unwired) SettlementStatementsJob into core/jobs/jobs.runner.ts on a nightly
// cadence. Proves the window computation + delegation, not the underlying job logic (see
// settlement-statements-job.spec.ts for that).
import { SettlementStatementsCadenceJob } from '../jobs/settlement-statements.cadence-job';

describe('SettlementStatementsCadenceJob', () => {
  it('exposes its configured name + interval (ScheduledJob contract)', () => {
    const job = new SettlementStatementsCadenceJob(86_400_000, {} as any, {} as any, {} as any);
    expect(job.name).toBe('settlement-statements');
    expect(job.intervalMs).toBe(86_400_000);
  });

  it('runs the underlying job for "yesterday" (the IST day, FOLLOW-14) and never throws even if generation reports failures', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-07-10T03:00:00Z'));
    const lines: any = {
      findSellersWithOpenLines: jest.fn().mockResolvedValue([{ tenantId: 't1', sellerUserId: 's1' }]),
    };
    const statements: any = {
      generate: jest.fn().mockResolvedValue({
        id: 'stmt-1', statementNo: '2026-07-s1', sellerUserId: 's1', periodStart: '2026-07-09', periodEnd: '2026-07-10',
        grossMinor: '1000', commissionMinor: '100', taxMinor: '50', netMinor: '850', pdfMediaId: null, createdAt: new Date(),
      }),
    };
    const pool = { connect: jest.fn().mockResolvedValue({ query: jest.fn(), release: jest.fn() }) } as any;

    // FOLLOW-13 T-1: `settlement_statements_nightly` ON (in this test only); FOLLOW-11 R-3: `settlement_cycles` OFF for every tenant
    const flags: any = { isEnabled: jest.fn(async (key: string) => key === 'settlement_statements_nightly') };
    const job = new SettlementStatementsCadenceJob(86_400_000, lines, statements, flags);
    await expect(job.run(pool)).resolves.toBeUndefined();

    expect(lines.findSellersWithOpenLines).toHaveBeenCalledWith(expect.anything(), '2026-07-09', '2026-07-10', expect.any(Number));
    // PC-56 FOLLOW-13 T-1: the actor is 'system' — the one name AuditWriter records as a system act (actor NULL). This line used to
    // pin 'system-scheduled-job', the value that made every audit INSERT fail and every statement roll back (FOLLOW-11 Finding 1).
    expect(statements.generate).toHaveBeenCalledWith('t1', 's1', '2026-07-09', '2026-07-10', 'system', null, 'ist_day');   // FOLLOW-14 F13-1: India calendar days
    expect(flags.isEnabled).toHaveBeenCalledWith('settlement_statements_nightly');
    expect(flags.isEnabled).toHaveBeenCalledWith('settlement_cycles', { tenantId: 't1' });

    jest.useRealTimers();
  });

  it('FOLLOW-13 T-1 · `settlement_statements_nightly` OFF (as seeded): the flag is read FIRST — no connection, no query, no statement, no audit', async () => {
    const lines: any = { findSellersWithOpenLines: jest.fn() };
    const statements: any = { generate: jest.fn() };
    const pool = { connect: jest.fn() } as any;
    const flags: any = { isEnabled: jest.fn().mockResolvedValue(false) };
    const job = new SettlementStatementsCadenceJob(86_400_000, lines, statements, flags);
    const r = await job.tick(pool, new Date('2026-07-10T03:00:00Z'));
    expect(r).toEqual({ switchedOff: true, from: '2026-07-09', to: '2026-07-10', generated: 0, skipped: 0, failed: 0 });
    expect(flags.isEnabled.mock.calls).toEqual([['settlement_statements_nightly']]);   // asked once, tenantless; settlement_cycles never asked
    expect(pool.connect).not.toHaveBeenCalled();
    expect(lines.findSellersWithOpenLines).not.toHaveBeenCalled();
    expect(statements.generate).not.toHaveBeenCalled();
    await expect(job.run(pool)).resolves.toBeUndefined();
    expect(pool.connect).not.toHaveBeenCalled();
  });
});
