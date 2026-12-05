# Payments go-live runbook — live Razorpay + RazorpayX (P0-4)

The payment code is complete and hardened: signature-verified webhooks (fail-closed), idempotent on the
delivery event-id, **amount AND currency** tamper guards, ledger-only money (Law 2), refund reversal, and a
reconciliation zero-sum check. This runbook is the **operational** flip to live money rails — run it with the
live Razorpay account once the platform is deployed (it can't be done from code).

> Money never leaves the double-entry ledger. The gateway only moves funds between the platform **Gateway** and
> **Escrow** accounts; nothing here writes ledger rows directly.

---

## 1. Live keys → Secrets Manager (never in git)

Put the **live** dashboard keys into the API's env secret (`krishalaya-prod/api/env`, synced by External Secrets):
```
RAZORPAY_KEY_ID=rzp_live_xxxxxxxx
RAZORPAY_KEY_SECRET=<live>
RAZORPAY_WEBHOOK_SECRET=<the secret you set on the Razorpay webhook, step 2>
PAYMENTS_DEFAULT_PROVIDER=razorpay
# money-OUT (payouts) — RazorpayX:
RAZORPAYX_KEY_ID=<live>
RAZORPAYX_KEY_SECRET=<live>
RAZORPAYX_ACCOUNT_NUMBER=<your RazorpayX account no>
RAZORPAYX_WEBHOOK_SECRET=<the secret on the payout webhook, step 2>
```
On boot, `assertProductionSecurity` **refuses to start** if `RAZORPAY_KEY_ID` is unset or any webhook secret is
weak/`sandbox-secret`, and **no sandbox gateway is registered in production** — so a misconfig can't quietly accept
fake money.

---

## 2. Register the webhooks (Razorpay dashboard → Settings → Webhooks)

| Webhook | URL | Active events |
|---------|-----|---------------|
| Pay-in | `https://api.krishalaya.com/v1/payments/webhooks/razorpay` | `payment.captured`, `payment.failed`, `refund.processed` |
| Payout (RazorpayX) | `https://api.krishalaya.com/v1/payments/webhooks/razorpay/payouts` | `payout.processed`, `payout.failed`, `payout.reversed`, `fund_account.validation.completed`, `fund_account.validation.failed` (PC-56 KYC-1b) |

Set each webhook's **secret** to the value you stored in step 1. Razorpay signs the raw body with HMAC-SHA256 and
sends `x-razorpay-signature` (+ `x-razorpay-event-id`, which we use as the dedup key).

> The order `notes` carry `tenant_id` — set when the intent's order is created — so the unauthenticated webhook
> can resolve the tenant *only* from the signature-verified body.

---

## 3. The ₹1 live smoke test (do this before opening to users)

1. Create a real ₹1 order through the storefront/app checkout (a real card/UPI).
2. Pay it. Razorpay fires `payment.captured` → our webhook.
3. Verify:
   ```sql
   -- payment captured
   SELECT status, ledger_txn_id FROM payments ORDER BY created_at DESC LIMIT 1;       -- 'success'
   -- the capture txn nets to zero (double-entry)
   SELECT SUM(amount_minor) FROM ledger_entries WHERE txn_id = '<ledger_txn_id>';     -- 0
   -- escrow holds ₹1 = 100 paise
   SELECT cached_balance_minor FROM wallet_accounts WHERE owner_kind='platform' AND account_code='escrow';
   ```

## 4. Replay test (idempotency)
In the Razorpay dashboard, **resend** the same `payment.captured` event. It must be a **no-op**:
```sql
SELECT SUM(amount_minor) FROM ledger_entries;   -- unchanged; escrow balance unchanged
```
(Dedup is keyed on `x-razorpay-event-id`; a redelivery carries the same id.)

## 5. Refund test
Issue a refund (admin/dispute path). Verify the escrow leg reverses and the payment shows the refunded amount:
```sql
SELECT status, refunded_minor FROM payments WHERE id='<id>';
SELECT SUM(amount_minor) FROM ledger_entries;   -- still 0 (whole ledger nets to zero)
```

## 6. Payout round-trip (money-OUT)
Run a payout (or the weekly batch). RazorpayX returns async → our payout webhook posts the ledger move on
`payout.processed`, or **reverses** the reservation on `payout.failed`/`payout.reversed`. Confirm:
```sql
SELECT status FROM payouts ORDER BY created_at DESC LIMIT 1;   -- 'success' (or 'reversed' on failure)
```

**The two payout gates (PC-56 FOLLOW-1a · 0257).** Every payout — a member's own withdrawal (`POST /v1/payouts`) and every
batched payout alike, every purpose — leaves `queued` for `processing` only when:
- **the destination passed its ₹1 check and the name rule** (§6b) and is still active (not deleted / erased). A withdrawal to any
  other account is refused by name, `BANK_ACCOUNT_NOT_VERIFIED` (409), BEFORE the wallet is debited — nothing is reserved. A
  payout already claimed whose account stops being verified is refused under the lock to `failed` (`bank_account_not_verified`)
  and **reversed** (the money goes back to the member's wallet). A **UPI** destination has no ₹1 check yet (VPA validation is a
  later wave), so it cannot receive a payout today — by decision, not by accident;
- **its batch, if it has one, is approved AND due**: an approved batch pays at its `execute_at` (the database clock) and not
  before. When every payout in it has settled, the batch moves to `executed` on the next tick.
Both are enforced three times: the service (the refusal a member reads), the claim (it skips quietly; the money stays reserved),
and the database (`assert_payout_batch_approved()`, 0257: 23514 `PAYOUT_DESTINATION_NOT_VERIFIED` / `PAYOUT_BATCH_NOT_DUE`).
Smoke: request a withdrawal to an account with no ₹1 check → 409 `BANK_ACCOUNT_NOT_VERIFIED`, and
```sql
SELECT count(*) FROM payouts WHERE bank_account_id = '<that account>';   -- 0
```

## 6b. The ₹1 bank-account check (PC-56 KYC-1b · RazorpayX Fund Account Validation)
> **NOTE (PC-56 FOLLOW-1a, correcting 0255's header and the KYC-1b record):** 0255 said this rule is read by "every payout
> pre-flight". It was NOT read by a member's own withdrawal — `requestPayout`, the cadence claim and the payout trigger never looked
> at it, so the commonest payout of all went to accounts that never passed the check. 0257 closes that (above); 0255 itself is not
> edited (applied migrations never are).

Every payout gate (a member's own withdrawal since 0257, batch pre-flight, loan disbursal, co-op payout runs, go-live step 6, the admin pre-flight) reads ONE rule —
`kv_bank_account_verified(penny_verified_at, penny_name_result)` (0255): the ₹1 deposit succeeded AND the bank's registered name
passed OUR name rule (`kyc.bank_name_match_rule`, default exact normalised token set) or a SECOND person approved the mismatch. Until
this runs, **no batch payout can pass approval**.
1. **RazorpayX:** Fund Account Validation is NOT available in test mode — enable it on the LIVE account. Set
   `RAZORPAYX_ACCOUNT_NUMBER` (the platform's SOURCE account — the ₹1 is debited from it) and a strong `RAZORPAYX_WEBHOOK_SECRET`;
   production refuses to boot with `BANK_VAULT_KIND=razorpayx` and either missing.
2. **Webhook:** add `fund_account.validation.completed` and `.failed` to the payout webhook above (same URL, same secret). A check no
   webhook answers is fetched by id after `kyc.bank_validation.poll_after_minutes` (job `identity-bank-validation-poll`).
3. **Money settings (maker-checker, admin realm):** `kyc.price_paise.bank_validation` (the platform's cost per check — RazorpayX
   charges per validation PLUS the ₹1) and `kyc.daily_cap_paise`. While either is NULL every check is refused `KYC_PRICE_UNSET` /
   `KYC_CAP_UNSET` by name. `kyc.bank_validation.deposit_paise` stays 100 (the documented amount).
4. **Switch:** `kyc_bank_validation` ON per tenant first. OFF ⇒ no RazorpayX call at all; every account reads `BANK_NOT_VERIFIED ·
   switched_off`.
5. **Smoke:** add a real bank account in a pilot tenant → `bank_account_validations` row `created` → webhook → `verified`, and
   ```sql
   SELECT penny_verified_at IS NOT NULL, penny_name_result FROM bank_accounts WHERE id = '<id>';   -- true, 'match'
   ```
   A name mismatch waits on the desk (`/v1/kyc/desk/bank-checks`) for a person who is neither the owner nor the requester.
   The bank's registered name is stored nowhere (the webhook receipt is redacted); the desk sees it only through an audited reveal.
6. Accounts marked `penny_verified_at` before 0255 (there was no writer) keep no name result, so they read UNVERIFIED until re-checked.

## 7. Reconciliation (must report balanced)
The worker runs `ReconciliationService.runZeroSumCheck` on a schedule; trigger/inspect it:
```sql
SELECT kind, ok, mismatches FROM reconciliation_runs ORDER BY started_at DESC LIMIT 5;  -- ok=true, mismatches=[]
```

---

## Tamper / abuse guards already enforced (no action needed — just know they're there)
- **Forged signature** → `WebhookSignatureError` (401), money untouched.
- **Amount mismatch** (webhook amount ≠ payment) → `PaymentAmountMismatchError` (409), money untouched.
- **Currency mismatch** → `PaymentCurrencyMismatchError` (409), money untouched.
- **Replay** (same event id) → idempotent no-op.
- **Unknown order / wrong tenant** → ignored (no cross-tenant write).

## Done when
₹1 order pays → captures → escrow credited → reconciles to zero; a resent webhook is a no-op; a refund reverses
cleanly; a payout round-trips. All verifiable with the SQL above. Covered in CI by
`payments.integration.spec.ts` (capture→zero-sum→replay-noop→currency-guard→event-id-dedup→global-ledger-zero) and
`razorpay-gateway.spec.ts` (parse + signature). Run live with the real account per the steps above.
