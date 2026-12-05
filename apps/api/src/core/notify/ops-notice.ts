// core/notify/ops-notice.ts · PC-56 NOTIFY-1b · a PLATFORM notice into the admin realm's in-app queue (`platform_ops_notices`, 0200/0252 —
// the platform has no other alert path to its ops team). Written in a kv_app unit of work of its own with no tenant (0252's insert policy
// admits exactly the platform kinds; kv_relay holds nothing on the table — the relay gate pins it). Idempotent on (kind, ref) (the unique index; a duplicate is a caught 23505): a notice
// raised twice for the same day / the same notification is one row. The summary is PII-free by CHECK (codes, counts, never a person).
import { Inject, Injectable, Logger } from '@nestjs/common';
import { UNIT_OF_WORK, UnitOfWork } from '../database/unit-of-work';
import { derivedRef } from './sms-budget';

// PC-56 FOLLOW-1d (0259): + order_dispute_unpausable — a dispute opened on an order that could not be paused (D-4).
export type PlatformNoticeKind = 'sms_budget_80' | 'sms_budget_100' | 'notification_failed_final' | 'order_dispute_unpausable';
export const OPS_NOTICES = Symbol('OPS_NOTICES');
export interface OpsNoticeSink { raise(kind: PlatformNoticeKind, refSeed: string, summary: Record<string, string | number>): Promise<boolean> }

@Injectable()
export class PlatformOpsNotices implements OpsNoticeSink {
  private readonly log = new Logger('PlatformOpsNotices');
  constructor(@Inject(UNIT_OF_WORK) private readonly uow: UnitOfWork) {}
  /** True when this call raised it (false = it was already raised). */
  async raise(kind: PlatformNoticeKind, refSeed: string, summary: Record<string, string | number>): Promise<boolean> {
    // A PLAIN insert, the duplicate caught: `ON CONFLICT … DO NOTHING` makes Postgres apply the table's SELECT policy to the new row, and
    // kv_app may NOT read platform notices (only insert them) — so the idempotency is the unique (kind, ref_id) and its 23505.
    let raised = false;
    try {
      const r = await this.uow.run('', (tx) => tx.query(
        `INSERT INTO platform_ops_notices (tenant_id, kind, ref_id, summary) VALUES (NULL, $1, $2::uuid, $3::jsonb)`,
        [kind, derivedRef(`${kind}:${refSeed}`), JSON.stringify(summary)]), { userId: undefined });
      raised = (r.rowCount ?? 0) === 1;
    } catch (e) {
      if ((e as { code?: string })?.code !== '23505') throw e;   // already raised
    }
    if (raised) this.log.error(`ops notice ${kind} raised (${Object.entries(summary).map(([k, v]) => `${k}=${v}`).join(' ')})`);
    return raised;
  }
}
