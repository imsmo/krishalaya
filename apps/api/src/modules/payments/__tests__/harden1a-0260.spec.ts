// modules/payments/__tests__/harden1a-0260.spec.ts
// PC-56 HARDEN-1a (0260) — the static half. The live half (every probe, against the real schema) is
// harden1a-money-tables.integration.spec.ts. This file pins two things a unit run can see without a database:
//   1. THE SURVEY AS A TEST: every `UPDATE payouts SET …` in the payments repositories writes only columns 0260 grants to the role that
//      runs it (kv_relay: the cadence claim; kv_app: everything else). A new writer of a new column fails HERE first, by name, instead
//      of as 42501 in production.
//   2. The shape of 0260: what it revokes and grants, and that the gate judges OLD and fires on every column.
import * as fs from 'node:fs';
import * as path from 'node:path';

const repoRoot = path.join(__dirname, '..', '..', '..', '..', '..', '..');
const read = (...p: string[]) => fs.readFileSync(path.join(repoRoot, ...p), 'utf8');
const sql0260 = () => read('db', 'migrations', '0260_harden1a_money_tables.sql')
  .split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n');

/** The columns of a `GRANT UPDATE (a, b, …) ON payouts TO <role>` in 0260. */
const granted = (role: string): Set<string> => {
  const m = new RegExp(`GRANT UPDATE \\(([^)]*)\\)\\s+ON payouts TO ${role};`).exec(sql0260());
  if (!m) throw new Error(`0260 grants no column UPDATE on payouts to ${role}`);
  return new Set(m[1].split(',').map((c) => c.trim()).filter(Boolean));
};

/** Every `UPDATE payouts SET … WHERE` in a source file → the columns it assigns. */
const writers = (src: string): Array<{ cols: string[]; text: string }> => {
  const out: Array<{ cols: string[]; text: string }> = [];
  const re = /UPDATE payouts\s+SET\s+([\s\S]*?)\s+WHERE/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const cols = m[1].split(',').map((a) => a.split('=')[0].trim()).filter((c) => /^[a-z_]+$/.test(c));
    out.push({ cols, text: m[0].replace(/\s+/g, ' ') });
  }
  return out;
};

describe('PC-56 HARDEN-1a · 0260 · the survey as a test', () => {
  const payoutRepo = read('apps', 'api', 'src', 'modules', 'payments', 'repositories', 'payout.repository.ts');
  const batchRepo = read('apps', 'api', 'src', 'modules', 'payments', 'repositories', 'payout-batch.repository.ts');

  it('the cadence claim (kv_relay) writes only what 0260 grants kv_relay: status, updated_at', () => {
    const claim = writers(payoutRepo).filter((w) => w.text.includes(`status='processing'`));
    expect(claim).toHaveLength(1);
    expect(granted('kv_relay')).toEqual(new Set(['status', 'updated_at']));
    for (const c of claim[0].cols) expect([c, granted('kv_relay').has(c)]).toEqual([c, true]);
  });

  it('every other payouts writer (kv_app, the unit of work) writes only what 0260 grants kv_app — and nobody writes amount_minor, bank_account_id, purpose_id, tenant_id, user_id or currency_code', () => {
    const all = [...writers(payoutRepo), ...writers(batchRepo)];
    expect(all.length).toBeGreaterThanOrEqual(6);   // claim, wage lane, update, attach, release, requeue
    const app = granted('kv_app');
    for (const w of all) for (const c of w.cols) expect([w.text.slice(0, 60), c, app.has(c)]).toEqual([w.text.slice(0, 60), c, true]);
    for (const forbidden of ['amount_minor', 'bank_account_id', 'purpose_id', 'tenant_id', 'user_id', 'currency_code', 'created_at', 'idempotency_key']) {
      expect([forbidden, app.has(forbidden)]).toEqual([forbidden, false]);
      expect([forbidden, all.some((w) => w.cols.includes(forbidden))]).toEqual([forbidden, false]);
    }
  });

  it('every code INSERT of a payout writes status queued (the BEFORE INSERT rule refuses anything else)', () => {
    const files = [
      ['apps', 'api', 'src', 'modules', 'fintech', 'repositories', 'loan-disbursement.repository.ts'],
      ['apps', 'api', 'src', 'modules', 'memberships', 'repositories', 'coop-payout.repository.ts'],
    ];
    for (const f of files) {
      const src = read(...f);
      const ins = src.match(/INSERT INTO payouts[\s\S]*?\)\s*`/g) ?? [];
      expect(ins.length).toBe(1);
      expect(ins[0]).toContain(`'queued'`);
    }
    // the request path inserts the entity's status, and the entity is born queued
    expect(read('apps', 'api', 'src', 'modules', 'payments', 'domain', 'payout.entity.ts')).toMatch(/status: 'queued'/);
  });
});

describe('PC-56 HARDEN-1a · 0260 · the migration\'s shape', () => {
  const s = sql0260();

  it('revokes table-wide UPDATE on payouts from kv_app, kv_relay, kv_wallet (and kv_wallet\'s INSERT)', () => {
    expect(s).toContain('REVOKE UPDATE ON payouts FROM kv_app, kv_relay, kv_wallet;');
    expect(s).toContain('REVOKE INSERT ON payouts FROM kv_wallet;');
    expect(s).not.toMatch(/GRANT (UPDATE|INSERT|ALL)[^;(]*ON payouts TO/);   // no table-wide grant back
  });

  it('the gate judges OLD, fires on every column, refuses changes to what a queued payout is, and pins search_path', () => {
    expect(s).toMatch(/CREATE TRIGGER trg_payout_batch_approved\s+BEFORE UPDATE ON payouts\s+FOR EACH ROW/);
    expect(s).toMatch(/CREATE OR REPLACE FUNCTION assert_payout_batch_approved\(\) RETURNS trigger\s+LANGUAGE plpgsql SET search_path = public, pg_temp/);
    // the NEW body (the body guard above it legitimately quotes 0257's NEW.bank_account_id line)
    const fn = s.slice(s.indexOf('CREATE OR REPLACE FUNCTION assert_payout_batch_approved()'));
    const body = fn.slice(0, fn.indexOf('$$;'));
    expect(body).toContain('kv_payout_destination_verified(OLD.bank_account_id)');
    expect(body).not.toContain('NEW.bank_account_id)');
    // NEW.batch_id is read once, and only for the ATTACH transition (the batch it is being attached to); every judgement reads OLD.batch_id
    expect(body.split('WHERE id = NEW.batch_id').length - 1).toBe(1);
    expect(body).toContain('FROM public.payout_batches WHERE id = OLD.batch_id;');
    expect(body).not.toContain('NEW.purpose_id;');
    expect(s).toContain(`IF NEW.status NOT IN ('cancelled', 'failed') AND NOT kv_payout_destination_verified(OLD.bank_account_id)`);
    for (const c of ['bank_account_id', 'purpose_id', 'amount_minor', 'currency_code', 'user_id', 'tenant_id']) {
      expect(s).toContain(`NEW.${c} IS DISTINCT FROM OLD.${c}`);
    }
    expect(s).toContain(`IF NEW.status = 'queued' AND (attach_to = 'pending_approval' OR release_from = 'rejected') THEN`);
    expect(s).toMatch(/CREATE TRIGGER trg_payout_insert_queued\s+BEFORE INSERT ON payouts/);
  });

  it('kv_admin keeps SELECT on the ledger, the wallet and payouts — plus exactly the freeze columns — and TRUNCATE of money history is refused', () => {
    expect(s).toContain('REVOKE ALL ON ledger_entries, ledger_transactions, wallet_accounts, payouts FROM kv_admin;');
    expect(s).toContain('GRANT SELECT ON ledger_entries, ledger_transactions, wallet_accounts, payouts TO kv_admin;');
    expect(s).toContain('GRANT UPDATE (is_frozen, freeze_reason, updated_by, updated_at) ON wallet_accounts TO kv_admin;');
    expect(s).toContain('REVOKE TRUNCATE ON payout_batches, bank_accounts FROM kv_admin;');
    expect(s).toContain(`CALL sync_partition_privileges('ledger_entries', child.relname);`);
    expect(s).toMatch(/BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION refuse_truncate_money_history\(\)/);
  });

  it('the freeze on a checked bank account allows exactly the erasure path', () => {
    expect(s).toMatch(/CREATE TRIGGER trg_bank_accounts_details_frozen\s+BEFORE UPDATE OF vault_ref, ifsc, account_last4, holder_name, user_id, tenant_id, deleted_at ON bank_accounts/);
    expect(s).toContain('IF NEW.deleted_at IS NOT NULL THEN');
    expect(s).toContain('BANK_ACCOUNT_DETAILS_FROZEN');
  });
});
