#!/usr/bin/env node
// scripts/payments/razorpayx-sandbox-smoke.mjs · PC-56 FOLLOW-19 — OPT-IN, READ-ONLY, TEST-MODE CHECK OF THE RAZORPAYX PAYOUT STATUS SHAPE.
//
// What it is for: confirming the response SHAPE the payout reconciliation reads (field names, the payout status enum, the list envelope)
// against RazorpayX TEST mode. It is NEVER run by a test, a spec or CI, and nothing in the app imports it.
//
// How the founder runs it (from the repo root, in a shell of their own):
//   set -a; . ./.env; set +a; node scripts/payments/razorpayx-sandbox-smoke.mjs [--payout-id <id>]
//
// It reads RAZORPAYX_KEY_ID, RAZORPAYX_KEY_SECRET and RAZORPAYX_ACCOUNT_NUMBER from the environment (RAZORPAY_BUSINESS_ID is not needed).
//   • It REFUSES unless the key id is a TEST key (prefix `rzp_test_`). The refusal names no value.
//   • The list call needs the RazorpayX SOURCE account number; it REFUSES one that fails the app's own rule (^[0-9A-Za-z]{6,30}$, the
//     same rule AppConfig applies) — for example a Razorpay `acc_…` account id, which is not an account number. The refusal names no value.
// It makes at most TWO calls, both GET, to api.razorpay.com only:
//   1. GET /v1/payouts?account_number=<source>&reference_id=<a fresh synthetic reference>   (the reconciliation's by-reference lookup;
//      PC-56 FOLLOW-20 P-5: the reference is a bare uuid, 36 characters — the shape `providerReferenceFor` sends, = payouts.id);
//   2. only with --payout-id: GET /v1/payouts/<id>                                          (the by-id lookup).
// It never POSTs, never retries, and prints SHAPE ONLY: the HTTP status, the field names present, and the payout `status` value. It prints no
// id, no account number, no amount, no key and nothing derived from one.
import { randomUUID } from 'node:crypto';

const HOST = 'https://api.razorpay.com';
const ACCOUNT_RULE = /^[0-9A-Za-z]{6,30}$/;

function refuse(why) { console.log(`refused: ${why}`); process.exit(2); }
function read(name) { const v = process.env[name]; return typeof v === 'string' && v.length > 0 ? v : null; }

const kid = read('RAZORPAYX_KEY_ID');
const ksec = read('RAZORPAYX_KEY_SECRET');
if (!kid || !ksec) refuse('the RazorpayX key id and key secret must both be set in the environment');
if (!kid.startsWith('rzp_test_')) refuse('the key id is not a RazorpayX TEST key (rzp_test_ prefix); this script never uses a live key');
const auth = 'Basic ' + Buffer.from(`${kid}:${ksec}`).toString('base64');

const args = process.argv.slice(2);
const at = args.indexOf('--payout-id');
const payoutId = at >= 0 ? args[at + 1] ?? null : null;

/** Field names (sorted), recursively one level into objects; never a value. */
function shape(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return typeof o;
  return Object.keys(o).sort().map((k) => (o[k] && typeof o[k] === 'object' && !Array.isArray(o[k]) ? `${k}{${Object.keys(o[k]).sort().join(',')}}` : k)).join(', ');
}
async function get(path) {
  const res = await fetch(`${HOST}${path}`, { method: 'GET', headers: { authorization: auth } });
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  return { status: res.status, body };
}

console.log('razorpayx-sandbox-smoke: GET only, test mode, shape only');

const account = read('RAZORPAYX_ACCOUNT_NUMBER');
if (!account || !ACCOUNT_RULE.test(account)) {
  console.log('list call refused: the RazorpayX source account number is missing or fails the app rule ^[0-9A-Za-z]{6,30}$ (a Razorpay account id is not an account number)');
} else {
  const ref = randomUUID();   // PC-56 FOLLOW-20 P-1 / P-5: the real reference shape (payouts.id), within RazorpayX's 40-character limit
  const q = new URLSearchParams({ account_number: account, reference_id: ref }).toString();
  const r = await get(`/v1/payouts?${q}`);
  console.log(`list: HTTP ${r.status}; envelope fields: ${shape(r.body)}`);
  const items = Array.isArray(r.body?.items) ? r.body.items : null;
  console.log(`list: items ${items === null ? 'absent' : `array of ${items.length}`}; entity=${typeof r.body?.entity === 'string' ? r.body.entity : typeof r.body?.entity}`);
  if (items && items[0]) console.log(`list: item fields: ${shape(items[0])}; status=${items[0].status}`);
  // PC-56 FOLLOW-20 P-5: on a refusal, the NAME of the parameter RazorpayX names in `error.field` (never its value, never the description);
  // printed only when it is a plain parameter name.
  const f = r.body?.error?.field;
  if (f !== undefined) console.log(`list: error.field ${typeof f === 'string' && /^[a-z_]{1,40}$/.test(f) ? `names the parameter "${f}"` : '(not a plain parameter name; not printed)'}`);
}

if (payoutId) {
  const r = await get(`/v1/payouts/${encodeURIComponent(payoutId)}`);
  console.log(`by id: HTTP ${r.status}; fields: ${shape(r.body)}${typeof r.body?.status === 'string' ? `; status=${r.body.status}` : ''}`);
} else {
  console.log('by id: skipped (no --payout-id given)');
}
