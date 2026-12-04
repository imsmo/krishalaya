// apps/web-storefront/src/test/claims-guard.spec.ts · PC-56 STORE-1a · C5 + brief §E — the canon's FALSE claims never ship as offers.
// No helpline number ("1800…"), no USSD code ("*123#") anywhere in the catalogues. "USSD", "voice", "missed-call" and "Call me" may appear
// ONLY in the `auth.refused.*` sentences that refuse them by name (and those sentences must say no). ("voice" is checked on the sign-in
// keys only — a chat voice message is a real, separate feature.) No "valid 10 minutes" literal (the
// server's TTL is printed), no "5 codes in 10 minutes … 30 minutes" literal, and the old false notice ("If that number has an account…")
// is gone: the API sends a code to every number.
import { en } from '../i18n/en';
import { hi } from '../i18n/hi';
import { gu } from '../i18n/gu';

const CATS = { en, hi, gu } as const;

describe('STORE-1a · claims guard', () => {
  it.each(Object.entries(CATS))('%s: no helpline number, no USSD code, anywhere', (_l, cat) => {
    for (const [k, v] of Object.entries(cat)) expect([k, /1800|\*123#/.test(v)]).toEqual([k, false]);
  });
  it.each(Object.entries(CATS))('%s: USSD / voice / missed-call / "Call me" only inside a refusal', (_l, cat) => {
    for (const [k, v] of Object.entries(cat)) {
      // PC-56 STORE-1c: W307's refusals (signup.refused.*) name USSD / missed-call too — to refuse them, never to offer them
      if (k.startsWith('auth.refused.') || k.startsWith('signup.refused.')) continue;
      expect([k, /USSD|missed[- ]call|Call me|मिस्ड|મિસ્ડ/i.test(v)]).toEqual([k, false]);
      // "voice" is a real feature elsewhere (a chat voice message, `messages.voice*`); on the sign-in surface it is only ever refused.
      if (k.startsWith('auth.')) expect([k, /\bvoice\b|वॉइस|વૉઇસ/i.test(v)]).toEqual([k, false]);
    }
  });
  it('every English refusal says no', () => {
    const refusals = Object.entries(en).filter(([k]) => k.startsWith('auth.refused.'));
    expect(refusals.length).toBeGreaterThanOrEqual(4);
    for (const [k, v] of refusals) expect([k, /\bnot\b|\bno\b|\bnever\b/i.test(v)]).toEqual([k, true]);
  });
  it('STORE-1c: every English W307 refusal says no — and none offers a desk, a number or an e-mail', () => {
    const refusals = Object.entries(en).filter(([k]) => k.startsWith('signup.refused.') && k !== 'signup.refused.title');
    expect(refusals.length).toBe(11);
    for (const [k, v] of refusals) expect([k, /\bnot\b|\bno\b|\bnever\b/i.test(v)]).toEqual([k, true]);
    for (const cat of Object.values(CATS)) for (const [k, v] of Object.entries(cat)) {
      if (!k.startsWith('signup.') && !k.startsWith('pricing.')) continue;
      expect([k, /@|krishalaya\.in|1800|valid 10 minutes|resolution desk sorts/i.test(v)]).toEqual([k, false]);
    }
  });
  it.each(Object.entries(CATS))('%s: no canon time literals for the OTP and no enumeration-shaped notice', (_l, cat) => {
    for (const [k, v] of Object.entries(cat)) {
      if (!k.startsWith('auth.')) continue;
      expect([k, /10 minutes|10 मिनट|10 મિનિટ|30 minutes|If that number has an account/i.test(v)]).toEqual([k, false]);
    }
  });
});

// PC-56 HOTFIX-4 · brief §E / C5 (founder D2/D3/D4) — the money pages' refused claims stay out of every catalogue, and no STORE-2 value
// names a PERSON: a seller is the organisation ({org}), never a farmer's name placeholder.
describe('HOTFIX-4 · claims guard (money and privacy)', () => {
  const STORE2 = /^(checkout\.|bill\.|cart\.|store2\.|listing\.|money\.)/;
  it.each(Object.entries(CATS))('%s: no person-name placeholder in any STORE-2 value — {org}, never {name} / {seller} / {farmer} / {member}', (_l, cat) => {
    for (const [k, v] of Object.entries(cat)) {
      if (!STORE2.test(k)) continue;
      expect([k, /\{(name|seller|sellerName|farmer|farmerName|member|memberNo|fullName|owner)\}/i.test(v)]).toEqual([k, false]);
    }
  });
  it.each(Object.entries(CATS))('%s: "price includes platform fee" is said nowhere; no COD cap figure; the refunds / one-payment lines only as refusals', (_l, cat) => {
    for (const [k, v] of Object.entries(cat)) {
      expect([k, /includes?\s+(grading\s*&\s*)?platform fee|प्लेटफ़ॉर्म शुल्क शामिल|પ્લેટફોર્મ ફી સામેલ/i.test(v)]).toEqual([k, false]);
      expect([k, /20,000|20000|२०,०००|૨૦,૦૦૦/.test(v)]).toEqual([k, false]);
      if (k.startsWith('store2.refusal.')) continue;
      expect([k, /automatic refund|refund is automatic|one payment covers|escrow splits/i.test(v)]).toEqual([k, false]);
    }
  });
  it('every English HOTFIX-4 refusal says no / not', () => {
    const r = Object.entries(en).filter(([k]) => k.startsWith('store2.refusal.') && k !== 'store2.refusal.title');
    expect(r.length).toBe(2);   // PC-56 STORE-2c (D3): the auto-refund refusal is retired — the refund is built
    for (const [k, v] of r) expect([k, /\bnot\b|\bno\b|\bnever\b/i.test(v)]).toEqual([k, true]);
  });
});

// PC-56 STORE-2a · brief §E / C7 — every canon claim the five browse surfaces REFUSE stays out of every catalogue as an OFFER. The phrases
// may appear ONLY inside `store2a.refusal.*` (which say no, by name); nowhere else in en / hi / gu. And no STORE-2a value carries a digit or
// a person placeholder (every figure is interpolated; the seller is {org}).
describe('STORE-2a · claims guard (browse, search, the lot, the organisation, inputs)', () => {
  const REFUSED = [
    /Tell me when|Tell me if it returns|Follow seller|hear when the next lot/i,              // no notifier
    /three languages at once|spelling doesn.t have to be perfect|spoken search works|heard you as/i,
    /closest matches|empty wall/i,
    /nearest first|\b\d+\s?km\b|\/qtl\/100\s?km|per[- ]km/i,                                   // founder D3
    /confidence 0|AI photo-grade|AI suggested/i,                                                // founder D2
    /grade verified again at dispatch|verified again at dispatch/i,
    /bulk[- ]tier|bulk pricing (is|unlocks)|verified-buyer-only/i,
    /KYC verified|centre-graded seller|completed sales\b/i,
    /read them translated|buyers read them translated/i,
    /oldest stock first|oldest batch ships first|MRP-capped|\b18\+/i,
    /hasn.t switched on input sales/i,
    /for this tenant\/plan|See store settings/i,
    /page(s)? the on-call/i,
    /mandi reference today|below it \(|APMC today/i,
    /it syncs when signal returns|listings saved from your last visit/i,
  ];
  it.each(Object.entries(CATS))('%s: the refused claims appear only inside a store2a refusal', (_l, cat) => {
    for (const [k, v] of Object.entries(cat)) {
      if (k.startsWith('store2a.refusal.')) continue;
      for (const re of REFUSED) expect([k, re.test(v)]).toEqual([k, false]);
    }
  });
  it.each(Object.entries(CATS))('%s: no digit and no person placeholder in a STORE-2a value (figures are interpolated; the seller is {org})', (_l, cat) => {
    const keys = Object.keys(cat).filter((k) => /^(browse|search|lot|sellers|inputs|store2a)\./.test(k));
    expect(keys.length).toBe(114);   // PC-56 STORE-5b · C6: + browse.organic.self_declared, lot.organic.self_declared (the badge rule's public value)
    for (const k of keys) {
      const v = (cat as Record<string, string>)[k];
      expect([k, /[0-9०-९૦-૯]/.test(v.replace(/\{[a-z]+\}/gi, ''))]).toEqual([k, false]);
      expect([k, /\{(name|seller|sellerName|farmer|farmerName|member|memberNo|fullName|owner)\}/i.test(v)]).toEqual([k, false]);
      expect([k, /[₹$€£¥]/.test(v)]).toEqual([k, false]);
    }
  });
});

// PC-56 STORE-2b · brief §E / C7 — every canon claim the cart, its chains and the listing's add REFUSE stays out of every catalogue as an OFFER:
// the phrases may appear ONLY inside `store2b.refusal.*` (which say no, by name). And no STORE-2b value carries a digit, a currency sign or a
// person placeholder (every figure is interpolated — the minimum, the prices, the delta, the region; the seller is {org}).
describe('STORE-2b · claims guard (the cart, its chains, add to cart)', () => {
  const REFUSED = [
    /you have \S+ more|more carts? at/i,                                                  // one store per session (founder D3)
    /\/qtl\/100\s?km|per quintal per|estimate before slot/i,                              // the delivery estimate
    /\b\S*50 slabs|minimum \S*450|billed in .*slabs/i,                                    // slabs and a per-shipment minimum
    /plus 18% GST|\+18% GST|prices include GST|GST on delivery/i,                         // GST is extracted, never added
    /same-day harvests|see alternatives/i,
    /queued on your phone|pending sync/i, /changes stay saved on this phone|nothing is lost/i,
    /guest cart lives|lives on this device only/i,
    /upload yours once|upload renewal|licence pending|verified within a day/i,
    /reconcile zero-sum|audit trail has the entry|audit-trail entry/i,
    /repeated failures page|page the on-call/i,
    /Checkout is 3 steps/i,
  ];
  it.each(Object.entries(CATS))('%s: the refused claims appear only inside a store2b refusal', (_l, cat) => {
    for (const [k, v] of Object.entries(cat)) {
      if (k.startsWith('store2b.refusal.') || k.startsWith('store2a.refusal.')) continue;
      for (const re of REFUSED) expect([k, re.test(v)]).toEqual([k, false]);
    }
  });
  it.each(Object.entries(CATS))('%s: no digit, no currency sign, no person placeholder in a STORE-2b value', (_l, cat) => {
    const keys = Object.keys(cat).filter((k) => /^(store2b\.|cart\.(titleOrg|signin|otherStore|yourCartAt|loadErrorServer|emptyOrg|browseStore|fromCheckout|status\.|summaryTitle|itemsSubtotal|quotedAtCheckout|resolveN|neverCharges|done\.|line\.|perUnitOf|photoAlt|quantityOf|reason\.|drift\.|confirm\.|failure\.|doorError|refused\.)|listing\.(qtyLabelUnit|addN|signinToBuy)$|checkout\.(placing|resolveInCart|regionUnknown)$)/.test(k));
    expect(keys.length).toBe(89);
    for (const k of keys) {
      const v = (cat as Record<string, string>)[k];
      expect([k, /[0-9०-९૦-૯]/.test(v.replace(/\{[a-z]+\}/gi, ''))]).toEqual([k, false]);
      expect([k, /[₹$€£¥]/.test(v)]).toEqual([k, false]);
      expect([k, /\{(name|seller|sellerName|farmer|farmerName|member|memberNo|fullName|owner)\}/i.test(v)]).toEqual([k, false]);
    }
  });
  it('every English STORE-2b refusal says no / not / never / nothing / nobody', () => {
    const r = Object.entries(en).filter(([k]) => k.startsWith('store2b.refusal.'));
    expect(r.length).toBe(15);
    for (const [k, v] of r) expect([k, /\bnot\b|\bno\b|\bnever\b|\bnothing\b|\bnobody\b/i.test(v)]).toEqual([k, true]);
  });
});

// PC-56 STORE-3a · brief §E / C5 — every canon claim the order pages REFUSE stays out of every catalogue as an OFFER: the phrases may appear
// ONLY inside `store3a.refusal.*` (which say no, by name). And no STORE-3a value (store3a.*, the order statuses, the cancel reasons) carries a
// digit, a currency sign or a person placeholder — every figure is interpolated (the "99+" form is `{n}+`), the seller is the organisation.
describe('STORE-3a · claims guard (the orders, the order, the cancel chain, the confirmation)', () => {
  const REFUSED = [
    /packing recovery|freight deduction|refuse (it )?at the gate/i,                         // founder D1: no fee ladder
    /3[–-]5 bank days|bank days\b(?! is)/i,                                                  // no promised days
    /we chase|chase daily/i,
    /is notified with your reason|notified with your reason/i,                               // no notification row (B27)
    /gap refunds automatically|refunds automatically at the line price/i,                    // founder D2: no partial-fulfilment refund
    /first pick of equivalent|cancellation rate is visible/i,
    /OTP handover|re-grade slip|grading slip photo/i,
    /two farmers just heard|one SMS \+ app message/i,
    /escrow freezes for the disputed value/i,
    /My Orders disabled|order history disabled/i,
    /Pay the balance by|Get help on this order/i,
  ];
  it.each(Object.entries(CATS))('%s: the refused claims appear only inside a store3a refusal', (_l, cat) => {
    for (const [k, v] of Object.entries(cat)) {
      if (k.startsWith('store3a.refusal.') || k.startsWith('store2b.refusal.') || k.startsWith('store2a.refusal.') || k.startsWith('store2c.refusal.')) continue;
      for (const re of REFUSED) expect([k, re.test(v)]).toEqual([k, false]);
    }
  });
  it.each(Object.entries(CATS))('%s: no digit, no currency sign, no person placeholder in a STORE-3a value', (_l, cat) => {
    const keys = Object.keys(cat).filter((k) => k.startsWith('store3a.') || k.startsWith('order.cancelReason.')
      || /^order\.(status\.(created|payment_pending|picked_up|in_transit|out_for_delivery|refunded|partially_refunded|partially_fulfilled|unknown)|terminal\.(refunded|partially_refunded))$/.test(k));
    expect(keys.length).toBe(138);   // PC-56 STORE-3c: store3a.refusal.payBalance retired (the balance payment is built); STORE-4b: store3a.refusal.getHelp retired (messaging the organisation is built)
    for (const k of keys) {
      const v = (cat as Record<string, string>)[k];
      expect([k, /[0-9०-९૦-૯]/.test(v.replace(/\{[a-z]+\}/gi, ''))]).toEqual([k, false]);
      expect([k, /[₹$€£¥]/.test(v)]).toEqual([k, false]);
      expect([k, /\{(name|seller|sellerName|farmer|farmerName|member|memberNo|fullName|owner)\}/i.test(v)]).toEqual([k, false]);
    }
  });
});

// PC-56 STORE-3b · brief §E / C5 — every canon claim the offer pages REFUSE stays out of every catalogue as an OFFER: the phrases may appear
// ONLY inside `store3b.refusal.*` (which say no, by name). And no STORE-3b value (store3b.*, the six offer statuses) carries a digit, a
// currency sign or a person placeholder — every figure is interpolated, the counterpart is the organisation.
describe('STORE-3b · claims guard (the offer list, the thread, the response chain)', () => {
  const REFUSED = [
    /both sides see the same mandi|mandi reference|Rajkot APMC/i,                              // no mandi figure
    /accept \S*4× more often|counters within/i,                                               // no AI hint
    /buying history/i,                                                                         // founder D5
    /delivered to you verbatim/i,                                                              // founder D3: no notes
    /message (the )?seller/i,                                                                  // founder D6
    /checkout picks up from the address step|exactly as if you.d bought at list price/i,      // founder D2: the regime instead
    /offers don.t reserve stock|stays live for direct buyers/i,                                // now false: accept reserves
    /Showing \S+ of \S+/i,                                                                     // keyset
    /Let it lapse/i,                                                                           // founder D4: copy, not an act
  ];
  it.each(Object.entries(CATS))('%s: the refused claims appear only inside a store3b refusal', (_l, cat) => {
    for (const [k, v] of Object.entries(cat)) {
      if (/\.refusal\./.test(k)) continue;   // every wave's refusal sentences (home.refusal.mandi, store2a/3a/3b.refusal.*) say no, by name
      for (const re of REFUSED) expect([k, re.test(v)]).toEqual([k, false]);
    }
  });
  it.each(Object.entries(CATS))('%s: no digit, no currency sign, no person placeholder in a STORE-3b value', (_l, cat) => {
    const keys = Object.keys(cat).filter((k) => k.startsWith('store3b.') || /^offers\.status\.(open|countered|accepted|rejected|expired|converted)$/.test(k));
    expect(keys.length).toBe(114);   // PC-56 STORE-4b: store3b.refusal.messageSeller retired (messaging the organisation is built)
    for (const k of keys) {
      const v = (cat as Record<string, string>)[k];
      expect([k, /[0-9०-९૦-૯]/.test(v.replace(/\{[a-z]+\}/gi, ''))]).toEqual([k, false]);
      expect([k, /[₹$€£¥]/.test(v)]).toEqual([k, false]);
      expect([k, /\{(name|seller|sellerName|farmer|farmerName|member|memberNo|fullName|owner)\}/i.test(v)]).toEqual([k, false]);
    }
  });
  it('every English STORE-3b refusal says no / not / never / cannot', () => {
    const r = Object.entries(en).filter(([k]) => k.startsWith('store3b.refusal.'));
    expect(r.length).toBe(11);   // PC-56 STORE-4b: messageSeller retired
    for (const [k, v] of r) expect([k, /\bnot\b|\bno\b|\bnever\b|\bcannot\b/i.test(v)]).toEqual([k, true]);
  });
});

// PC-56 STORE-3c · brief §E / C6 — every canon claim the auction, my-bids and group-lot pages REFUSE stays out of every catalogue as an OFFER: the
// phrases may appear ONLY inside a refusal sentence (`*.refusal.*`, which say no, by name). And no STORE-3c value (store3c.* — the nine auction
// statuses, the six group-lot statuses, the deposit states, the balance rows) carries a digit, a currency sign or a person placeholder.
describe('STORE-3c · claims guard (the auction list, my bids, the group lot, the balance pay step)', () => {
  const REFUSED = [
    /\d+\s?% of your bid|of your bid\b/i,                                                       // founder D1: the lot-value rule is printed
    /names? masked/i,                                                                          // no identity at all
    /KYC-verified buyers|bidder qualification/i,                                               // no qualification check
    /reverse\s*·\s*dutch|dutch auction/i,                                                      // the entity refuses them
    /within 12\s?h|decision due within/i,                                                      // the per-auction deadline instead
    /follow to hear/i,                                                                         // no relist notifier
    /connection fingerprint|rings? get caught|caught and voided/i,                             // ip only; no ring detection
    /by tomorrow 18:00/i,                                                                      // founder D2: the settlement's due time
    /Register interest|first-committed|Interested buyers so far/i,                             // founder D3
    /indicative price|full lot value|below single-lot prices/i,                                // founder D3
    /graded separately at the centre/i,
    /never a wallet|own verified quintals/i,                                                   // the true payout sentence instead
    /we message you at|you pay only when the lot fills/i,
    /verified-buyer-only/i,
  ];
  it.each(Object.entries(CATS))('%s: the refused claims appear only inside a refusal', (_l, cat) => {
    for (const [k, v] of Object.entries(cat)) {
      if (/\.refusal\./.test(k)) continue;
      for (const re of REFUSED) expect([k, re.test(v)]).toEqual([k, false]);
    }
  });
  it.each(Object.entries(CATS))('%s: no digit, no currency sign, no person placeholder in a STORE-3c value', (_l, cat) => {
    const keys = Object.keys(cat).filter((k) => k.startsWith('store3c.'));
    expect(keys.length).toBe(136);
    for (const k of keys) {
      const v = (cat as Record<string, string>)[k];
      expect([k, /[0-9०-९૦-૯]/.test(v.replace(/\{[a-z]+\}/gi, ''))]).toEqual([k, false]);
      expect([k, /[₹$€£¥]/.test(v)]).toEqual([k, false]);
      expect([k, /\{(name|seller|sellerName|farmer|farmerName|member|memberNo|fullName|owner|bidder|coordinator)\}/i.test(v)]).toEqual([k, false]);
    }
  });
  it('every English STORE-3c refusal says no / not / never / cannot', () => {
    const r = Object.entries(en).filter(([k]) => k.startsWith('store3c.refusal.'));
    expect(r.length).toBe(17);
    for (const [k, v] of r) expect([k, /\bnot\b|\bno\b|\bnever\b|\bcannot\b/i.test(v)]).toEqual([k, true]);
  });
});

// PC-56 HOTFIX-6 · C4 (founder D2; HOTFIX-4 D3) — the conversation page OFFERS NO CALL: a call is named only inside `store4.refusal.*`
// (which says no). The old offers ("Call (number stays private)", "We connect the call…", "Connecting your call…") are gone from every
// catalogue, and no messaging / store4 value names a person (the other side is {org}).
describe('HOTFIX-6 · claims guard (the conversation: no call offered, no person named)', () => {
  const CALL = /\bcall(s|ing)?\b|कॉल|કૉલ/i;
  it.each(Object.entries(CATS))('%s: a call appears in a messaging / store4 value only inside the refusal', (_l, cat) => {
    for (const [k, v] of Object.entries(cat)) {
      if (!k.startsWith('messages.') && !k.startsWith('store4.')) continue;
      if (k.startsWith('store4.refusal.')) continue;
      expect([k, CALL.test(v)]).toEqual([k, false]);
    }
  });
  it.each(Object.entries(CATS))('%s: the retired call offers are in no catalogue', (_l, cat) => {
    for (const k of ['messages.callCta', 'messages.callPrivacy', 'messages.callConnecting', 'messages.callError']) expect([k, k in cat]).toEqual([k, false]);
    for (const [k, v] of Object.entries(cat)) expect([k, /number stays private|connect the call without|Connecting your call/i.test(v)]).toEqual([k, false]);
  });
  it.each(Object.entries(CATS))('%s: no person placeholder in a store4 value — {org}, never a name', (_l, cat) => {
    const keys = Object.keys(cat).filter((k) => k.startsWith('store4.'));
    expect(keys.length).toBe(6);
    for (const k of keys) expect([k, /\{(name|seller|sellerName|farmer|farmerName|member|fullName|owner|caller|callee)\}/i.test((cat as Record<string, string>)[k])]).toEqual([k, false]);
  });
  it('the English call refusal says no / not', () => {
    const r = Object.entries(en).filter(([k]) => k.startsWith('store4.refusal.'));
    expect(r.length).toBe(1);
    for (const [k, v] of r) expect([k, /\bnot\b|\bno\b|\bnever\b/i.test(v)]).toEqual([k, true]);
  });
});

// PC-56 STORE-4a · brief §E (founders D1 / D3 / D4 / D6 / D7) — the account's refused canon claims appear ONLY inside `store4a.refusal.*`
// (which say no): no "Reveal" offer, no KYC-unlocks-auctions, no licence step, no buying history, no "within 30 days", no saved card, no
// unserviceable-pincode verdict, no "Flagged off", no on-call paging. No STORE-4a value names a person.
describe('STORE-4a · claims guard (the account, the address book, the data rights)', () => {
  const REFUSED = [
    /\bReveal\b/, /unlocks? auctions|bidder qualification/i, /Pesticide licence/i, /buying history/i, /within 30 days|erases within/i,
    /card ••••|card \*\*\*\*/i, /doesn.t reach this pincode|Unserviceable/i, /Flagged off/i, /page the on-call|pages? the on-call/i,
  ];
  it.each(Object.entries(CATS))('%s: the refused claims appear only inside a refusal', (_l, cat) => {
    for (const [k, v] of Object.entries(cat)) {
      if (/\.refusal\./.test(k)) continue;
      for (const re of REFUSED) expect([k, re.test(v)]).toEqual([k, false]);
    }
  });
  it('every English STORE-4a refusal says no / not / never / cannot', () => {
    const r = Object.entries(en).filter(([k]) => k.startsWith('store4a.refusal.'));
    expect(r.length).toBe(12);
    for (const [k, v] of r) expect([k, /\bnot\b|\bno\b|\bnever\b|\bcannot\b/i.test(v)]).toEqual([k, true]);
  });
});

// PC-56 STORE-4c · brief §E (founders D1 / D2 / D4, Q12) — the inbox's and the preferences page's refused canon claims appear ONLY inside
// `store4c.refusal.*` (which say no): no delivery OTP, no price alert, no "+N more at launch", no "everywhere else on next open", no speaking
// buttons, no data saver, no "Flagged off", no "N of M" counts. And no STORE-4c value carries a digit or a currency sign.
describe('STORE-4c · claims guard (the inbox and the preferences page)', () => {
  const REFUSED = [
    /delivery OTP/i, /price alert/i, /more at launch/i, /everywhere else on next open/i, /speaks? when touched/i, /data saver/i, /Flagged off/i, /Showing \S+ of/i,
  ];
  it.each(Object.entries(CATS))('%s: the refused claims appear only inside a refusal; no digit or currency sign in a STORE-4c value', (_l, cat) => {
    for (const [k, v] of Object.entries(cat)) {
      if (k.startsWith('store4c.') && !k.includes('.refusal.')) for (const re of REFUSED) expect([k, re.test(v)]).toEqual([k, false]);
      if (k.startsWith('store4c.')) expect([k, /[0-9०-९૦-૯₹$£€]/.test(v)]).toEqual([k, false]);
    }
  });
  it('every English STORE-4c refusal says no / not / never', () => {
    const r = Object.entries(en).filter(([k]) => k.startsWith('store4c.refusal.'));
    expect(r.length).toBe(16);
    for (const [k, v] of r) expect([k, /\bnot\b|\bno\b|\bnever\b|\bcannot\b/i.test(v)]).toEqual([k, true]);
  });
});

// PC-56 STORE-4b · brief §E (founders D1 / D2 / D3 / D4, Q15) — the messages list's, the thread's and the report chain's refused canon claims appear
// ONLY inside a refusal (`*.refusal.*`, which say no): no block offer, no "You blocked this buyer", no translation, no transcript, no AI writer,
// no "KYC ✓", no "✓✓ read", no offline queue, no safety desk, no "Showing N of M", no "Krishalaya support" thread, no "See store settings".
// A call is named only inside a refusal (HOTFIX-6's rule, carried to store4b.*). No STORE-4b value carries a digit, a currency sign or a person.
describe('STORE-4b · claims guard (the messages list, the thread, the report chain)', () => {
  const REFUSED = [
    /You blocked this buyer|Block Ramesh|\bunblock\b/i, /Translated:|translate it/i, /auto-transcript|transcript below/i, /AI · system message/i, /KYC ✓/,
    /✓✓/, /queued on (this|your) phone|single tick/i, /safety desk/i, /Showing \S+ of/i, /Krishalaya support/i, /See store settings/i, /page the on-call/i,
  ];
  it.each(Object.entries(CATS))('%s: the refused claims appear only inside a refusal', (_l, cat) => {
    for (const [k, v] of Object.entries(cat)) {
      if (/\.refusal\./.test(k)) continue;
      for (const re of REFUSED) expect([k, re.test(v)]).toEqual([k, false]);
    }
  });
  it.each(Object.entries(CATS))('%s: a call appears in a store4b value only inside a refusal; no digit, currency sign or person placeholder', (_l, cat) => {
    const keys = Object.keys(cat).filter((k) => k.startsWith('store4b.'));
    expect(keys.length).toBe(68);
    for (const k of keys) {
      const v = (cat as Record<string, string>)[k];
      if (!k.startsWith('store4b.refusal.')) expect([k, /\bcall(s|ing)?\b|कॉल|કૉલ/i.test(v)]).toEqual([k, false]);
      expect([k, /[0-9०-९૦-૯]/.test(v.replace(/\{[a-z]+\}/gi, ''))]).toEqual([k, false]);
      expect([k, /[₹$€£¥]/.test(v)]).toEqual([k, false]);
      expect([k, /\{(name|seller|sellerName|farmer|farmerName|member|fullName|owner|reporter|sender|buyer)\}/i.test(v)]).toEqual([k, false]);
    }
  });
  it('every English STORE-4b refusal says no / not / never / cannot (16)', () => {
    const r = Object.entries(en).filter(([k]) => k.startsWith('store4b.refusal.'));
    expect(r.length).toBe(16);
    for (const [k, v] of r) expect([k, /\bnot\b|\bno\b|\bnever\b|\bcannot\b/i.test(v)]).toEqual([k, true]);
  });
  it('the retired refusals are gone from every catalogue (3a get help, 3b message seller)', () => {
    for (const cat of Object.values(CATS)) for (const k of ['store3a.refusal.getHelp', 'store3b.refusal.messageSeller']) expect([k, k in cat]).toEqual([k, false]);
  });
});

// PC-56 STORE-5a · brief §E (founders D1 / D2 / D4 / D5 / D7) — the review pages' and the accessibility page's refused canon claims appear ONLY
// inside a refusal (`*.refusal.*`, which say no, by name): no masked name or city, no "tonight", no grading desk / cold-chain check, no "Speak
// instead", no "Add photos", no speaking buttons, no "everywhere else / elsewhere on next open", no Voice-first; the short code `*123#` and the
// removed "the organisation completes it" appear NOWHERE (not even in a refusal). No STORE-5a value carries a digit (outside a placeholder), a
// currency sign or a person placeholder — the organisation is {org}, every figure and date is interpolated.
describe('STORE-5a · claims guard (the review pages, the accessibility page)', () => {
  const REFUSED = [
    /N••• S|Ahmedabad|masked name/i, /\btonight\b/i, /grading desk|cold-chain check/i, /Speak instead/i, /Add photos/i,
    /speaks? when touched|every button speaks/i, /everywhere else|elsewhere on next open/i, /Voice-first/i, /set by a helper/i,
  ];
  it.each(Object.entries(CATS))('%s: the refused claims appear only inside a refusal; *123# and "the organisation completes it" nowhere', (_l, cat) => {
    for (const [k, v] of Object.entries(cat)) {
      expect([k, /\*123#|organisation completes it/i.test(v)]).toEqual([k, false]);
      if (/\.refusal\./.test(k) || k.startsWith('signup.refused.') || k.startsWith('auth.refused.')) continue;
      for (const re of REFUSED) expect([k, re.test(v)]).toEqual([k, false]);
    }
  });
  it.each(Object.entries(CATS))('%s: no digit, no currency sign, no person placeholder in a STORE-5a value', (_l, cat) => {
    const keys = Object.keys(cat).filter((k) => k.startsWith('store5a.') || k === 'store3a.received.confirmCod');
    expect(keys.length).toBe(114);
    for (const k of keys) {
      const v = (cat as Record<string, string>)[k];
      expect([k, /[0-9०-९૦-૯]/.test(v.replace(/\{[a-z]+\}/gi, ''))]).toEqual([k, false]);
      expect([k, /[₹$€£¥]/.test(v)]).toEqual([k, false]);
      expect([k, /\{(name|seller|sellerName|farmer|farmerName|member|fullName|owner|buyer|reviewer|responder)\}/i.test(v)]).toEqual([k, false]);
    }
  });
  it('every English STORE-5a refusal says no / not / never / cannot (17 keys)', () => {
    const r = Object.entries(en).filter(([k]) => k.startsWith('store5a.refusal.'));
    expect(r.length).toBe(17);
    for (const [k, v] of r) expect([k, /\bnot\b|\bno\b|\bnever\b|\bcannot\b|\bnothing\b/i.test(v)]).toEqual([k, true]);
  });
});

// PC-56 STORE-5b · brief §E / C7 (founders D1–D7) — the trace, verify, export, certificate and dairy pages' refused canon claims stay out of every
// catalogue as an OFFER: a brand-domain literal (`krishalaya.in`) and the retired "tamper-anchored ✓" appear NOWHERE (not even in a refusal);
// "polygon", "platform-verified" / "verified by platform", "signed record", "where the money went", "Gir cows", "bilona", "shared with his
// consent" and "flagged platform-wide" appear ONLY inside a refusal (`*.refusal.*`, which say no). No STORE-5b value carries a currency sign or a
// person placeholder — the organisation is {org}, every figure, date and hash is interpolated.
describe('STORE-5b · claims guard (the trace, verify, export, certificate and dairy pages)', () => {
  const REFUSED = [
    /polygon|block 74|written to a public ledger/i, /platform-verified|verified by platform|platform verification against/i, /signed record/i,
    /where the money went|was paid\b.*ledger|94\.7/i, /Gir cows|bilona|member's can number/i, /shared with his consent|Hear a greeting/i,
    /flagged platform-wide/i, /lost the badge the same day/i,
  ];
  it.each(Object.entries(CATS))('%s: krishalaya.in and "tamper-anchored" nowhere; the refused claims only inside a refusal', (_l, cat) => {
    for (const [k, v] of Object.entries(cat)) {
      expect([k, /krishalaya\.in|tamper-anchored|Anchored ✓/i.test(v)]).toEqual([k, false]);
      if (/\.refusal\./.test(k) || k.startsWith('signup.refused.') || k.startsWith('auth.refused.')) continue;
      for (const re of REFUSED) expect([k, re.test(v)]).toEqual([k, false]);
    }
  });
  it.each(Object.entries(CATS))('%s: no currency sign and no person placeholder in a STORE-5b value (163 keys); the five v2 trace keys retired', (_l, cat) => {
    const keys = Object.keys(cat).filter((k) => k.startsWith('store5b.') || k.startsWith('trace.step.') || k.startsWith('trace.meta.') || k.endsWith('.organic.self_declared'));
    expect(keys.length).toBe(163);
    for (const k of keys) {
      const v = (cat as Record<string, string>)[k];
      expect([k, /[₹$€£¥]/.test(v)]).toEqual([k, false]);
      expect([k, /\{(name|seller|sellerName|farmer|farmerName|member|fullName|owner|buyer|verifier|person)\}/i.test(v)]).toEqual([k, false]);
    }
    for (const k of ['trace.heading', 'trace.lead', 'trace.leadAnchored', 'trace.noEvents', 'trace.recordedBy']) expect([k, k in cat]).toEqual([k, false]);   // retired with the v2 page
  });
  it('every English STORE-5b refusal says no / not / never / nothing (20 keys)', () => {
    const r = Object.entries(en).filter(([k]) => k.startsWith('store5b.refusal.'));
    expect(r.length).toBe(20);
    for (const [k, v] of r) expect([k, /\bnot\b|\bno\b|\bnever\b|\bnothing\b/i.test(v)]).toEqual([k, true]);
  });
});

// PC-56 STORE-6a · brief C4 / §E (founders D1 / D3 / D7 / D8, survey E10) — the offline, queued-actions and install pages' refused canon claims stay
// out of every catalogue: "mobile app", "offline-first" (the retired `offline.hint` — a platform plug, false for buyers), a size figure ("3 MB",
// "under N MB") and a phone price ("₹6,000 phones") appear NOWHERE, not even in a refusal (the refusals word them generically). "will sync",
// "waiting to sync", "speaks when asked" and "clears cached photos" appear only inside a refusal. Every STORE-6a refusal says no; no store6 value
// names a person.
describe('STORE-6a · claims guard (the offline page, money never queues, app & install)', () => {
  const NOWHERE = [/mobile app|मोबाइल ऐप|મોબાઇલ એપ/i, /offline-first|ऑफ़लाइन-फर्स्ट|ઑફલાઇન-ફર્સ્ટ/i, /\b\d+(\.\d+)?\s?MB\b/, /6,?000/, /smaller than three photos/i];
  const REFUSED_ONLY = [/will sync|syncs later/i, /waiting to sync/i, /speaks when asked/i, /clears? cached photos/i, /fresh data is loading/i];
  it.each(Object.entries(CATS))('%s: the plug, the size and the phone price nowhere; the queue words only inside a refusal', (_l, cat) => {
    expect('offline.hint' in cat).toBe(false);                                      // retired (founder D7)
    for (const [k, v] of Object.entries(cat)) {
      for (const re of NOWHERE) expect([k, re.test(v)]).toEqual([k, false]);
      if (/\.refusal\./.test(k) || k.startsWith('signup.refused.') || k.startsWith('auth.refused.')) continue;
      for (const re of REFUSED_ONLY) expect([k, re.test(v)]).toEqual([k, false]);
    }
  });
  it.each(Object.entries(CATS))('%s: no currency sign and no person placeholder in a store6 value; the only figure-like placeholder is {mb} (measured)', (_l, cat) => {
    const keys = Object.keys(cat).filter((k) => k.startsWith('store6.'));
    expect(keys.length).toBe(157);
    for (const k of keys) {
      const v = (cat as Record<string, string>)[k];
      expect([k, /[₹$€£¥]/.test(v)]).toEqual([k, false]);
      expect([k, /\{(seller|sellerName|farmer|farmerName|member|fullName|owner|buyer|person)\}/i.test(v)]).toEqual([k, false]);
      expect([k, /[0-9०-९૦-૯]/.test(v.replace(/\{[a-z]+\}/gi, ''))]).toEqual([k, false]);   // every number is interpolated
    }
  });
  it('every English STORE-6a refusal says no / not / never / nothing (23 keys)', () => {
    const r = Object.entries(en).filter(([k]) => k.startsWith('store6.refusal.'));
    expect(r.length).toBe(23);
    for (const [k, v] of r) expect([k, /\bnot\b|\bno\b|\bnever\b|\bnothing\b|\bnone\b/i.test(v)]).toEqual([k, true]);
  });
});

// PC-56 STORE-6b · brief C4 / §E (founders D1–D4) — "On this phone", the drafts keeper and the install invitation claim no sync engine: "sync",
// "synced", "syncing" and "Wi-Fi" (and their Hindi / Gujarati forms) appear ONLY inside a refusal, in every catalogue; "Merge by hand", "Keep
// phone version", "Last full sync" and "will send when signal returns" likewise; no size figure and no first-visit prompt. Every STORE-6b refusal
// says no; no store6b value carries a currency sign, a person placeholder or a baked number (the 7 / 30 days and every count are interpolated).
describe('STORE-6b · claims guard (On this phone, the keeper, the install invitation)', () => {
  const REFUSED_ONLY = [
    /\bsync(ed|ing|s)?\b|सिंक|સિંક/i, /wi-?fi/i, /merge by hand|keep (phone|computer) version/i, /last full sync/i,
    /will send when signal returns|sends? (itself )?when signal returns/i, /sync now/i,
  ];
  it.each(Object.entries(CATS))('%s: the sync engine\'s words only inside a refusal', (_l, cat) => {
    for (const [k, v] of Object.entries(cat)) {
      if (/\.refusal\./.test(k) || k.startsWith('signup.refused.') || k.startsWith('auth.refused.')) continue;
      for (const re of REFUSED_ONLY) expect([k, re.test(v)]).toEqual([k, false]);
    }
  });
  it.each(Object.entries(CATS))('%s: no currency sign, no person placeholder, no baked number in a store6b value (83 keys)', (_l, cat) => {
    const keys = Object.keys(cat).filter((k) => k.startsWith('store6b.'));
    expect(keys.length).toBe(83);
    for (const k of keys) {
      const v = (cat as Record<string, string>)[k];
      expect([k, /[₹$€£¥]/.test(v)]).toEqual([k, false]);
      expect([k, /\{(seller|sellerName|farmer|farmerName|member|fullName|owner|buyer|person)\}/i.test(v)]).toEqual([k, false]);
      expect([k, /[0-9०-९૦-૯]/.test(v.replace(/\{[a-z]+\}/gi, ''))]).toEqual([k, false]);
      expect([k, /\bMB\b|under \d/i.test(v)]).toEqual([k, false]);
    }
  });
  it('every English STORE-6b refusal says no / not / never / nothing (14 keys)', () => {
    const r = Object.entries(en).filter(([k]) => k.startsWith('store6b.refusal.'));
    expect(r.length).toBe(14);
    for (const [k, v] of r) expect([k, /\bnot\b|\bno\b|\bnever\b|\bnothing\b|\bnone\b/i.test(v)]).toEqual([k, true]);
  });
  it('the reworded 4b / 5a refusals: "kept on this phone" is TRUE now, and the auto-send half stays refused', () => {
    for (const k of ['store4b.refusal.offlineQueue', 'store5a.refusal.offline']) {
      expect([k, /kept on this phone/i.test(en[k])]).toEqual([k, true]);
      expect([k, /only when you press/i.test(en[k])]).toEqual([k, true]);
    }
  });
});

// PC-56 STORE-SWEEP-a · brief C2 / B15 (founders D1 / D2 / D3 / D5 / D7 / D8) — Help, About, Press and every sweep page (the quality promise, Trust &
// your data, Contact, a store's contact page, the facts, the refusals) carry NONE of the canon's false literals, not even inside a refusal (the
// refusals word them generically): no helpline number, no short code, no `@` (a mailbox is DATA — 0223 — never a catalogue string), no brand
// domain, no `.com` mailbox, no chat-app name, no "12 languages", no phone price, no "regulated payment partner", no "disputed value only", no
// "3%", no "6 hours", no "credits", no "versioned", no "24×7", no "two business days", no "held until" (mutant M1 restores help.a2's old sentence
// → red; M4 prints "freezes the disputed value only" → red). The retired help lines (tracking, the support team, the platform wallet) are gone;
// every English sweep refusal says no. And no mailbox or brand-domain literal in the sweep's code — screens, routes, helpers.
describe('STORE-SWEEP-a · claims guard (help, about, press, the sweep pages)', () => {
  const SCOPE = /^(help|about|press|sweep)\./;
  const FORBIDDEN = [
    /1800/, /\*123#/, /@/, /krishalaya\.(in|com)/i, /\.com\b/i, /WhatsApp|व्हाट्सऐप|वॉट्सऐप|વૉટ્સએપ|વોટ્સએપ/i, /12 languages|12 भाषा|12 ભાષા/i,
    /₹\s?1,?000/, /regulated payment partner/i, /disputed value only/i, /\b3\s?%/, /\b6 hours|6 घंटे|6 કલાક/i, /\bcredits\b/i, /versioned/i,
    /24\s?[×x]\s?7/i, /two business days/i, /held until/i,
  ];
  it.each(Object.entries(CATS))('%s: none of the canon\'s false literals in any help / about / press / sweep value', (_l, cat) => {
    const keys = Object.keys(cat).filter((k) => SCOPE.test(k));
    expect(keys.length).toBe(254);   // NOTIFY-1a: − sweep.refusal.otpHandover (retired: the delivery code is built) · help.* 44 (33 new + the 11 reworded) · about.* 18 (12 new + 6 kept / reworded) · press.* 4 · sweep.* 115 · PC-56 STORE-SWEEP-b: + 74 (help.link.language · sweep.* 73)
    for (const k of keys) {
      const v = (cat as Record<string, string>)[k];
      for (const re of FORBIDDEN) expect([k, re.toString(), re.test(v)]).toEqual([k, re.toString(), false]);
    }
  });
  it('the retired help lines are gone (founder D8): no tracking promise, no support team, no platform wallet', () => {
    for (const cat of Object.values(CATS)) for (const [k, v] of Object.entries(cat)) {
      if (!k.startsWith('help.')) continue;
      expect([k, /track (your )?deliver|support team|platform wallet|from within your account/i.test(v)]).toEqual([k, false]);
    }
  });
  it('every English sweep refusal says no / not / never / nothing / none / nobody (35 keys; STORE-SWEEP-b: 56)', () => {
    const r = Object.entries(en).filter(([k]) => k.startsWith('sweep.refusal.'));
    expect(r.length).toBe(55);   // NOTIFY-1a: − otpHandover (retired: the delivery code is built) · PC-56 STORE-SWEEP-b: + 21 sweep.refusal.* (tracking 11 · language 4 · errors 2 · degraded 4; W317's closest_matches carries 2a's key)
    for (const [k, v] of r) expect([k, /\bnot\b|\bno\b|\bnever\b|\bnothing\b|\bnone\b|\bnobody\b/i.test(v)]).toEqual([k, true]);
  });
  it('no mailbox and no brand domain in the sweep\'s code (screens, routes, helpers) — the five mailboxes come ONLY from the facts read (D7)', () => {
    const { readdirSync, readFileSync, statSync } = jest.requireActual('node:fs') as typeof import('node:fs');
    const { join } = jest.requireActual('node:path') as typeof import('node:path');
    const files: string[] = [];
    const walk = (d: string) => { for (const e of readdirSync(d)) { const p = join(d, e); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(e)) files.push(p); } };
    for (const d of ['components/sweep', 'features/sweep', 'app/(platform)/about', 'app/(platform)/help', 'app/(platform)/press', 'app/(platform)/contact', 'app/(platform)/trust-data',
      'app/(platform)/quality-promise', 'app/[tenantSlug]/help', 'app/[tenantSlug]/contact', 'app/[tenantSlug]/quality-promise']) walk(join(__dirname, '..', d));
    files.push(join(__dirname, '..', 'components', 'TenantFooter.tsx'), join(__dirname, '..', 'components', 'SiteFooter.tsx'), join(__dirname, '..', 'components', 'PoweredByMark.tsx'));
    expect(files.length).toBeGreaterThanOrEqual(25);
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      expect([f, /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/.test(src)]).toEqual([f, false]);   // a mailbox (an import path '@scope/pkg' has no local part)
      expect([f, /krishalaya\.(in|com)/i.test(src)]).toEqual([f, false]);
    }
  });
});

// PC-56 STORE-SWEEP-b · brief C2 (founders D1 / D2 / D3) — the delivery section, the ribbon, the language page and the boundaries: the canon's W292 words
// (an arrival time, a position, a person, a vehicle, a slot, a text message, a handover code) never appear in a `sweep.tracking.*` value — they live
// only inside the refusal sentences (`sweep.refusal.*`, which say no); no status-page or "next update" promise; no IP guess or speaker offered.
describe('STORE-SWEEP-b · claims guard (the delivery section, the ribbon, the language page, the boundaries)', () => {
  const TRACKING_WORDS = [/\bETA\b/, /\bGPS\b/, /\bmap\b/i, /\bdriver/i, /\bvehicle/i, /\bplate\b/i, /\bslot\b/i, /\bSMS\b/, /\bOTP\b/, /नक्शा|ड्राइवर|વાહન|નકશો|ડ્રાઇવર|वाहन/,
    /free|मुफ़्त|મફત/i, /ladder/i, /refund/i];
  it.each(Object.entries(CATS))('%s: no canon W292 word in any sweep.tracking.* value', (_l, cat) => {
    const keys = Object.keys(cat).filter((k) => k.startsWith('sweep.tracking.'));
    expect(keys.length).toBe(21);
    for (const k of keys) for (const re of TRACKING_WORDS) expect([k, re.toString(), re.test((cat as Record<string, string>)[k])]).toEqual([k, re.toString(), false]);
  });
  it('the W292 words appear in English only inside refusals that say no', () => {
    for (const [k, v] of Object.entries(en)) {
      if (!/\b(map|vehicle|plate|handover code|text message)\b/i.test(v) || !k.startsWith('sweep.')) continue;
      expect([k, k.startsWith('sweep.refusal.') && /\bnot\b|\bno\b|\bnever\b|\bnothing\b/i.test(v)]).toEqual([k, true]);
    }
  });
  it.each(Object.entries(CATS))('%s: no status page, next-update time, IP guess or speaker offered by the ribbon, the language page or the boundaries', (_l, cat) => {
    const keys = Object.keys(cat).filter((k) => /^sweep\.(ribbon|language|err|edge)\./.test(k));
    expect(keys.length).toBe(30);   // ribbon 5 · language 8 · err 14 · edge 3
    for (const k of keys) {
      const v = (cat as Record<string, string>)[k];
      expect([k, /status page|next update|\bIP\b|speaker|स्पीकर|સ્પીકર|Oops|!/i.test(v)]).toEqual([k, false]);
    }
  });
});
