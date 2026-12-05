// apps/web-storefront/src/components/RefusalList.tsx · PC-56 STORE-2a · brief §E — the canon claims a surface does NOT make, printed BY NAME
// (features/store2/refusals.ts `STORE2A_REFUSALS`): a refusal is a sentence that says no, never an offer and never a silent gap. One list per
// surface; the render tests read the map, so a refusal that disappears from its page — or a refused claim that comes back — turns them red.
// PC-56 STORE-2b: the same list reads `STORE2B_REFUSALS` too (the cart, checkout, and the 2b lines on the listing and inputs pages).
// PC-56 STORE-2c: and `STORE2C_REFUSALS` (the checkout steps, payment processing, the confirmation and the auction).
import { getTranslator } from '../lib/i18n';
// PC-56 STORE-3a: and `STORE3A_REFUSALS` (the order list, the order, the cancel page and the confirmation).
import { STORE2A_REFUSALS, STORE2B_REFUSALS, STORE2C_REFUSALS, type Store2aSurface, type Store2bSurface, type Store2cSurface } from '../features/store2/refusals';
import { STORE3A_REFUSALS, type Store3aSurface } from '../features/store3a/refusals';
// PC-56 STORE-3b: and `STORE3B_REFUSALS` (the offer list and the offer thread).
import { STORE3B_REFUSALS, type Store3bSurface } from '../features/store3b/refusals';
// PC-56 STORE-3c: and `STORE3C_REFUSALS` (the auction list, my bids and the group lot).
import { STORE3C_REFUSALS, type Store3cSurface } from '../features/store3c/refusals';
// PC-56 HOTFIX-6: and `STORE4_HOTFIX6_REFUSALS` (the conversation page — "Call" refused by name, founder D2); STORE-4a/4b/4c extend it.
import { STORE4_HOTFIX6_REFUSALS, type Store4Surface } from '../features/store4/refusals';
// PC-56 STORE-4a: and `STORE4A_REFUSALS` (the account, the address book and its form, the data download, the deletion request).
import { STORE4A_REFUSALS } from '../features/store4a/refusals';
// PC-56 STORE-4c: and `STORE4C_REFUSALS` (the inbox and the preferences page).
import { STORE4C_REFUSALS } from '../features/store4c/refusals';
// PC-56 STORE-4b: and `STORE4B_REFUSALS` (the messages list, the thread, the report chain).
import { STORE4B_REFUSALS } from '../features/store4b/refusals';
// PC-56 STORE-5a: and `STORE5A_REFUSALS` (the review page and its chains, the accessibility page) — surfaces of the new `Store5Surface` union.
import { STORE5A_REFUSALS, type Store5Surface } from '../features/store5a/refusals';
// PC-56 STORE-5b: and `STORE5B_REFUSALS` (the trace, verify, export, certificate and dairy-trace pages — the same `Store5Surface` union).
import { STORE5B_REFUSALS } from '../features/store5b/refusals';
// PC-56 STORE-6a: and `STORE6A_REFUSALS` (the offline page, the queued-actions list, the install page, the offline form chain) — `Store6Surface`.
import { STORE6A_REFUSALS, type Store6Surface } from '../features/store6/refusals';
// PC-56 STORE-6b: and `STORE6B_REFUSALS` ("On this phone" and its discard chain; the install invitation on `/app`) — `Store6bSurface`.
import { STORE6B_REFUSALS, type Store6bSurface } from '../features/store6b/refusals';
// PC-56 STORE-SWEEP-a: and `SWEEP_REFUSALS` (Help, the quality promise, Trust & your data, About, Contact and a store's own contact page) —
// `SweepSurface`. PC-56 STORE-SWEEP-b: + `tracking` (the order page's delivery section) and `language` (the language page) — the same registry.
import { SWEEP_REFUSALS, type SweepSurface } from '../features/sweep/refusals';

export async function RefusalList({ surface }: { surface: Store2aSurface | Store2bSurface | Store2cSurface | Store3aSurface | Store3bSurface | Store3cSurface | Store4Surface | Store5Surface | Store6Surface | Store6bSurface | SweepSurface }) {
  const t = await getTranslator();
  const rows = [
    ...STORE2A_REFUSALS.filter((r) => (r.surfaces as readonly string[]).includes(surface)),
    ...STORE2B_REFUSALS.filter((r) => (r.surfaces as readonly string[]).includes(surface)),
    ...STORE2C_REFUSALS.filter((r) => (r.surfaces as readonly string[]).includes(surface)),
    ...STORE3A_REFUSALS.filter((r) => (r.surfaces as readonly string[]).includes(surface)),
    ...STORE3B_REFUSALS.filter((r) => (r.surfaces as readonly string[]).includes(surface)),
    ...STORE3C_REFUSALS.filter((r) => (r.surfaces as readonly string[]).includes(surface)),
    ...STORE4_HOTFIX6_REFUSALS.filter((r) => (r.surfaces as readonly string[]).includes(surface)),
    ...STORE4A_REFUSALS.filter((r) => (r.surfaces as readonly string[]).includes(surface)),
    ...STORE4C_REFUSALS.filter((r) => (r.surfaces as readonly string[]).includes(surface)),
    ...STORE4B_REFUSALS.filter((r) => (r.surfaces as readonly string[]).includes(surface)),
    ...STORE5A_REFUSALS.filter((r) => (r.surfaces as readonly string[]).includes(surface)),
    ...STORE5B_REFUSALS.filter((r) => (r.surfaces as readonly string[]).includes(surface)),
    ...STORE6A_REFUSALS.filter((r) => (r.surfaces as readonly string[]).includes(surface)),
    ...STORE6B_REFUSALS.filter((r) => (r.surfaces as readonly string[]).includes(surface)),
    ...SWEEP_REFUSALS.filter((r) => (r.surfaces as readonly string[]).includes(surface)),
  ];
  return (
    <section className="kv-refused" data-kv-refused={surface} aria-labelledby={`kv-refused-${surface}`}>
      <h2 id={`kv-refused-${surface}`}>{t.t('store2a.refusal.title')}</h2>
      <ul>
        {rows.map((r) => <li key={r.id} className="kv-refusal" data-kv-refusal={r.id}>{t.t(r.key)}</li>)}
      </ul>
    </section>
  );
}

/** The catalogue's kill-switch is OFF (founder D4): the same sentence on every STORE-2a surface — platform-wide, never "for this tenant/plan". */
export async function BrowseOff() {
  const t = await getTranslator();
  return (
    <div className="kv-state" role="status" data-kv-state="browse-off">
      <p><strong>{t.t('store2a.browseOff.title')}</strong></p>
      <p>{t.t('store2a.browseOff.body')}</p>
    </div>
  );
}

/** PC-56 STORE-2b · founder D2: buying's kill-switch is OFF — the same sentence on the cart and checkout, platform-wide. */
export async function CartOff() {
  const t = await getTranslator();
  return (
    <div className="kv-state" role="status" data-kv-state="cart-off">
      <p><strong>{t.t('store2b.cartOff.title')}</strong></p>
      <p>{t.t('store2b.cartOff.body')}</p>
    </div>
  );
}
