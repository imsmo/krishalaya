# Runbook: payout stuck, or payout books ≠ gateway — SEV1 (money out)

**Page source:** `PayoutQueueNotDraining`, `PayoutGatewayConfirmationMissing`, `PayoutReconMismatch`, `PayoutReconStale`
(ops/alerts/payout-alerts.yml). Tickets: `PayoutUnreservedBatchPayouts`, `PayoutHeldDestinationNotVerified`. Gauges come from apps/worker
(`payout-queue-monitor`, `payout-gateway-recon`); the daily run's detail is the newest `daily_gateway` row on the admin
reconciliation board (or `SELECT * FROM reconciliation_runs WHERE run_type='daily_gateway' ORDER BY created_at DESC LIMIT 1`).

**Never** re-send a payout by hand, and never edit a payout or ledger row. Every fix goes through the payout service,
which is idempotent per payout.

| Alert | What it means | First moves |
|---|---|---|
| PayoutQueueNotDraining | Payouts allowed to go (unbatched, or in an approved batch) have waited >15 min. | Is the api's `payout-execution` cadence job running (api logs "payout-execution cycle")? RazorpayX breaker open (`dep_failure{dep="razorpayx"}`)? Only payouts `claimQueued` would take are counted (see "Held payouts" below): a payout held by a gate is never counted here. |
| PayoutGatewayConfirmationMissing | A payout went to the gateway >2 h ago and no webhook confirmed it. | Look the payout up in the RazorpayX dashboard by its `gateway_payout_id`. If RazorpayX shows it processed/reversed, the webhook was lost: check the webhook endpoint's delivery log and the `RAZORPAYX_WEBHOOK_SECRET`. Do not mark it by hand. |
| PayoutReconMismatch `reservation_missing` | A live payout has no reservation in the ledger, from a path that should have reserved. | Freeze further payouts for that tenant (kill-switch flag) and escalate to the wallet owner — the money path is broken. |
| PayoutReconMismatch `settled_without_gateway` | The books say sent/processing, the gateway has no id. | Usually the executor crashed between claiming and calling the gateway. Check RazorpayX by the payout's idempotency key before anything else. |
| PayoutReconMismatch `stuck_processing` | Processing >24 h. | As "confirmation missing", but older — contact RazorpayX support with the payout ids. |
| PayoutReconStale | No daily run for >30 h. | The worker is down or the job is failing: worker logs "job payout-gateway-recon failed". |
| PayoutHeldDestinationNotVerified (ticket) | A queued payout has waited >24 h because its bank account has not passed the ₹1 check. The money is reserved and safe. | See "Held payouts" below. |
| PayoutUnreservedBatchPayouts (ticket) | Loan-disbursement / co-op-run payouts are queued without a reservation. | Known gap until the founder-signed money wave; only a ticket. If it appears while those flags are OFF, investigate. |

## Held payouts (PC-56 FOLLOW-2b)

A queued payout is **held** when one of `claimQueued`'s gates refuses it. That is the gate working, not the executor
stalling, so a held payout is never counted by `kv_payout_queued_stuck` and never pages `PayoutQueueNotDraining`. The
worker's `payout-queue-monitor` exports, every 5 minutes, per reason (zeros included):

- `kv_payout_held{reason}`: how many queued payouts that gate is holding now;
- `kv_payout_oldest_held_minutes{reason}`: how long the oldest of them has existed (from the payout's `created_at`).

A payout blocked by two gates is counted under both reasons: each is a separate thing a person must clear.

| reason | What holds it | What to do |
|---|---|---|
| `destination_not_verified` | `kv_payout_destination_verified(bank_account_id)` is false: the account never passed its ₹1 check, or it is no longer active. | Ticket `PayoutHeldDestinationNotVerified` after 24 h. The payee (or their organisation) completes the ₹1 check from the app; or the payout is cancelled through the payout service, which reverses the reservation. Never mark an account verified by hand. |
| `batch_not_due` | The payout's batch is approved but its `execute_at` has not come. | Nothing: it is claimed on the first tick after `execute_at`. If one is still held well after its batch's `execute_at`, the batch row is wrong; escalate to the payments owner. |
| `retry_backoff` | A payout the console requeued is waiting out its `next_retry_at`. | Nothing: it is claimed on the first tick after the backoff. A large or growing count means the gateway keeps refusing; look at the failures first. |

**Not counted by any gauge today:** a payout waiting for a checker's approval (a batch not yet approved, or a
`rides_batch` purpose that is not yet in a batch). Earlier text here cited a `kv_payouts_awaiting_approval` gauge; it
never existed. Look at the admin payout-batch approval queue instead.

The monitor's held/claimable verdict is the claim's own predicate, evaluated once per queued payout
(`QUEUED_PAYOUT_GATES_SQL` in `apps/worker/src/jobs/payout-queue-monitor.job.ts`). A parity integration spec runs it and the
real `claimQueued` on the same fixtures; if you change one, that spec fails until you change the other.
