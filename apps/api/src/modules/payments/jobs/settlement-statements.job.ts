// modules/payments/jobs/settlement-statements.job.ts
// Worker job (kv_relay): the periodic settlement-statement RUN. Finds every (tenant, seller) with un-statemented
// settlement_lines in [from, to) and generates ONE statement each via SettlementStatementService.generate (which
// is itself idempotent per seller+period and links the lines so they're never double-counted). Each generated
// statement is validated through the SettlementStatement value object (zero-sum: net = gross − commission − tax)
// before it counts. Cross-tenant scan, bounded per tick. NO money moves here — payout is a separate flow. NOT a DI
// provider — apps/worker instantiates it with the kv_relay Pool, mirroring the other worker jobs.
//
// PC-56 FOLLOW-11 R-3 · ONE OWNER PER LINE. `cycleOwned(tenantId)` answers whether `settlement_cycles` is ON for the tenant; while it is,
// that tenant's sellers are SKIPPED (counted in `skipped`) — the cycle close owns those lines and statements them by period. While it is
// OFF (the seeded state) the run is exactly as before. Asked once per tenant per run. The cadence job always passes it.
import type { Pool } from 'pg';
import { TxContext } from '../../../core/database/unit-of-work';
import { SettlementLineRepository } from '../repositories/settlement-line.repository';
import { SettlementStatementService } from '../services/settlement-statement.service';
import { SettlementStatement } from '../domain/settlement-statement.entity';

export class SettlementStatementsJob {
  constructor(private readonly systemPool: Pool, private readonly lines: SettlementLineRepository, private readonly statements: SettlementStatementService,
              private readonly cycleOwned?: (tenantId: string) => Promise<boolean>) {}

  /** Generate statements for the IST days [from, to) (YYYY-MM-DD). `actorUserId` attributes the audit rows.
   *  PC-56 FOLLOW-14 F13-1: the claim and every statement read the window as India calendar days (basis `ist_day`), so the
   *  edges are midnight IST whatever the session TimeZone is, and the claim and the statement always see the same lines. */
  async run(from: string, to: string, actorUserId = 'system', limit = 500): Promise<{ generated: number; skipped: number; failed: number }> {
    const client = await this.systemPool.connect();
    let sellers: Array<{ tenantId: string; sellerUserId: string }> = [];
    try {
      await client.query('BEGIN');
      const tx: TxContext = { query: (sql, params) => client.query(sql, params as any) as any, tenantId: '', userId: actorUserId };
      sellers = await this.lines.findSellersWithOpenLines(tx, from, to, limit);
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => undefined); throw e; } finally { client.release(); }

    let generated = 0; let failed = 0; let skipped = 0;
    const owned = new Map<string, boolean>();
    for (const s of sellers) {
      // FOLLOW-11 R-3: a tenant whose cycles are ON is the cycle's — never statemented here as well.
      if (this.cycleOwned) {
        if (!owned.has(s.tenantId)) owned.set(s.tenantId, await this.cycleOwned(s.tenantId));
        if (owned.get(s.tenantId)) { skipped++; continue; }
      }
      try {
        const row = await this.statements.generate(s.tenantId, s.sellerUserId, from, to, actorUserId, null, 'ist_day');
        // validate the zero-sum invariant before counting it as generated (fail loud on a bad aggregate)
        SettlementStatement.fromAggregate({
          id: row.id, tenantId: s.tenantId, sellerUserId: s.sellerUserId, statementNo: row.statementNo,
          periodStart: row.periodStart, periodEnd: row.periodEnd,
          grossMinor: BigInt(row.grossMinor), commissionMinor: BigInt(row.commissionMinor), taxMinor: BigInt(row.taxMinor), netMinor: BigInt(row.netMinor),
        });
        generated++;
      } catch { failed++; }
    }
    return { generated, skipped, failed };
  }
}
