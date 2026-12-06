// modules/payments/jobs/settlement-statements-backfill.ts · PC-56 FOLLOW-15 R-3 — THE OWNER-RUN SETTLEMENT BACKFILL (documents only).
//
// The nightly `settlement-statements` clock statements YESTERDAY'S India calendar day and nothing older (FOLLOW-14 F13-2), so lines
// written before `settlement_statements_nightly` goes ON stay open for ever. The lead's decision (founder delegation 2026-12-06): no
// automatic backfill — an OWNER-RUN script, db/scripts/backfill-settlement-statements.js, which plans in a read-only transaction, refuses
// `--apply` while the nightly flag is OFF, and applies by calling THIS module. This module is the nightly job's own path, day by day:
//   • SettlementStatementsJob.run(day, day + 1, 'system') — the SAME claim (findSellersWithOpenLines, IST edges), the SAME generation
//     (SettlementStatementService.generate with basis `ist_day`, idempotent per seller + period), the SAME audit actor (NULL / system);
//   • the SAME never-both rule: a tenant whose `settlement_cycles` is ON is skipped (the cycle close owns its lines — FOLLOW-11);
//   • oldest IST day first; a day is passed again until a pass generates nothing (the job's per-pass bound), so a big day finishes.
// DOCUMENTS ONLY: settlement_statements rows, settlement_lines.statement_id links and one audit row each (and a PDF only where
// `document_pdfs` is ON and a store is wired — this owner-run path wires none, so it attaches no PDF; the attach is best-effort and
// post-commit by design). No ledger row, wallet move or payout is created. Re-running creates nothing new: a statemented line is no
// longer open, and an existing (seller, period) statement is returned, not duplicated.
import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { AppConfig } from '../../../core/config/app-config';
import { PgPoolProvider } from '../../../core/database/pg-pool.provider';
import { ShardRouter } from '../../../core/sharding/shard-router';
import { PgUnitOfWork } from '../../../core/database/unit-of-work.pg';
import { PgReadReplicaProvider } from '../../../core/database/read-replica.pg';
import { PromMetrics } from '../../../core/observability/metrics.prom';
import { AuditWriter } from '../../../core/audit/audit.writer';
import { InMemoryCacheService } from '../../../core/cache/cache.service.in-memory';
import { FlagsService } from '../../../core/feature-flags/flags.service';
import { TranslationService } from '../../../core/i18n/translation.service';
import { addDays } from '../../../core/jobs/date-window';
import { SettlementLineRepository } from '../repositories/settlement-line.repository';
import { SettlementStatementRepository } from '../repositories/settlement-statement.repository';
import { TradeInvoiceRepository } from '../repositories/trade-invoice.repository';
import { DocumentPdfService } from '../services/document-pdf.service';
import { SettlementStatementService } from '../services/settlement-statement.service';
import { SETTLEMENT_CYCLES_FLAG } from '../services/settlement-cycle.service';
import { SettlementStatementsJob } from './settlement-statements.job';
import { SYSTEM_ACTOR } from './settlement-statements.cadence-job';

/** How many sellers one pass of a day claims (the job's own bound, raised for an owner-run script). */
export const BACKFILL_PASS_LIMIT = 1000;

export interface BackfillDeps {
  /** The claim's connection — the OWNER's (it must see every tenant's open lines, as kv_relay does for the nightly clock). */
  systemPool: Pool;
  lines: SettlementLineRepository;
  statements: SettlementStatementService;
  /** The never-both answer: is `settlement_cycles` ON for this tenant? */
  cycleOwned: (tenantId: string) => Promise<boolean>;
}

export interface BackfillDayResult { day: string; generated: number; skipped: number; failed: number; passes: number }

/** Run the nightly job's path over each IST day, oldest first. `days` are YYYY-MM-DD India calendar days. */
export async function runSettlementBackfill(deps: BackfillDeps, days: readonly string[]): Promise<BackfillDayResult[]> {
  const ordered = [...new Set(days)].sort();
  const job = new SettlementStatementsJob(deps.systemPool, deps.lines, deps.statements, deps.cycleOwned);
  const out: BackfillDayResult[] = [];
  for (const day of ordered) {
    const to = addDays(day, 1);
    let generated = 0; let skipped = 0; let failed = 0; let passes = 0;
    for (;;) {
      const r = await job.run(day, to, SYSTEM_ACTOR, BACKFILL_PASS_LIMIT);
      passes++; generated += r.generated; skipped = r.skipped; failed = r.failed;
      if (r.generated === 0) break;
    }
    out.push({ day, generated, skipped, failed, passes });
  }
  return out;
}

/** The statement service exactly as the app and follow13-loose-ends.integration.spec build it, on the given connections. `appUrl` is the
 *  unit-of-work's connection (kv_app in a deployment, or the owner); nothing here reads a secret — the two keys AppConfig demands are
 *  random per run and sign nothing. */
export function buildBackfillDeps(o: { ownerUrl: string; appUrl: string }): { deps: BackfillDeps; close: () => Promise<void> } {
  const fresh = () => randomBytes(24).toString('hex');   // random per run; signs nothing
  const cfg = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: o.appUrl, SHARD_COUNT: '1', JWT_ACCESS_SECRET: fresh(), AUTH_HASH_PEPPER: fresh() });
  const pools = new PgPoolProvider(cfg);
  const shards = new ShardRouter(cfg);
  const uow = new PgUnitOfWork(pools, shards);
  const replica = new PgReadReplicaProvider(pools, shards);
  const metrics = new PromMetrics();
  const flags = new FlagsService(pools, new InMemoryCacheService());
  const lines = new SettlementLineRepository();
  const stmtRepo = new SettlementStatementRepository(replica as never);
  const pdf = new DocumentPdfService(uow, metrics, flags, null as never, stmtRepo, new TradeInvoiceRepository(replica as never), new TranslationService(), null as never);
  const statements = new SettlementStatementService(uow, metrics, new AuditWriter(pools), lines, stmtRepo, pdf);
  const systemPool = new Pool({ connectionString: o.ownerUrl, max: 2, application_name: 'kv-backfill-settlement-statements' });
  return {
    deps: { systemPool, lines, statements, cycleOwned: (tenantId) => flags.isEnabled(SETTLEMENT_CYCLES_FLAG, { tenantId }) },
    close: async () => { await systemPool.end(); await pools.onModuleDestroy(); },
  };
}
