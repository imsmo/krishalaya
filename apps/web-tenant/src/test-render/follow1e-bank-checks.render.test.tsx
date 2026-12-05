// apps/web-tenant/src/test-render/follow1e-bank-checks.render.test.tsx · PC-56 FOLLOW-1e (F-13) · THE BANK-CHECK DESK, rendered.
// The page is a server component (next/headers) and cannot render outside a request; it maps the API's rows through `queueRowView` and
// hands them to `BankChecksQueue`, which is what is rendered here — exactly as the page does it. Proves, in the markup a reviewer receives:
//   • the queue carries NO registered name and NO account number until a reveal — even if the API ever sent them (a leaked field is
//     simulated on the fixture rows); only the last four digits, the KYC name and the typed holder name;
//   • the reveal needs a reason of ≥ 20 characters (required + minLength), and only the reveal's answer prints the registered name;
//   • approve and reject are each a form with a note of ≥ 20 characters and an Idempotency-Key minted at render;
//   • the second-person rule is stated, and when refused it is ITS OWN typed sentence (OWN_ACCOUNT / MAKER_IS_CHECKER) in en / hi / gu.
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Translator } from '@krishalaya/i18n';
import type { BankCheckDeskRow } from '@krishalaya/sdk-js';
import { en } from '../i18n/en';
import { hi } from '../i18n/hi';
import { gu } from '../i18n/gu';
import { BankChecksQueue } from '../components/kyc/BankChecksQueue';
import { RevealShown } from '../components/kyc/BankCheckReveal';
import { BankRefusals } from '../components/kyc/BankRefusals';
import { BANK_LABEL_KEYS, queueRowView } from '../features/kyc/bank-checks';

const REGISTERED = 'FIXTURE MEMBRE TRADING CO';           // the bank's registered name (fictional) — must never be in the queue
const ACCOUNT_NO = '501234567890';                         // a full account number (fictional) — must never be in the queue
const labelsFor = (lang: string) => { const t = new Translator(lang).register('en', en).register('hi', hi).register('gu', gu); return Object.fromEntries(BANK_LABEL_KEYS.map((k) => [k, t.t(k)])); };
const ROWS: BankCheckDeskRow[] = [
  { validationId: '0190a8b2-0000-7000-8000-00000000b0c1', bankAccountId: 'ba1', userId: 'u1', accountLast4: '7890', kycName: 'Fixture Member', holderNameTyped: 'F Member',
    nameMatchScore: 61, nameRule: 'token_set', requestedBy: 'u9', createdAt: '2026-12-01T05:00:00.000Z' },
  { validationId: '0190a8b2-0000-7000-8000-00000000b0c2', bankAccountId: 'ba2', userId: 'u2', accountLast4: null, kycName: null, holderNameTyped: 'Second Fixture',
    nameMatchScore: null, nameRule: null, requestedBy: 'u9', createdAt: '2026-12-02T05:00:00.000Z' },
];
/** What an API regression might send: the registered name and the full number on the queue row. The page's mapping must drop them. */
const LEAKY = ROWS.map((r) => ({ ...r, registeredName: REGISTERED, accountNumber: ACCOUNT_NO, penny: { registered_name: REGISTERED } }));
let keyN = 0;
const render = (over: Partial<React.ComponentProps<typeof BankChecksQueue>> = {}, lang = 'en') => renderToStaticMarkup(
  <BankChecksQueue rows={LEAKY.map(queueRowView)} labels={labelsFor(lang)} done={null} codes={[]} fmtDate={(iso) => iso.slice(0, 10)} fmtScore={(n) => String(n)}
    mintKey={() => `fixture-key-${++keyN}`} reveal={async () => ({ ok: true, registeredName: REGISTERED, score: 61 })} decide={() => undefined} {...over} />,
);
const text = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

describe('FOLLOW-1e · the bank-check desk · the queue before a reveal', () => {
  it('no registered name and no account number anywhere in the HTML — the last four digits, the KYC name and the typed name only', () => {
    const h = render();
    expect(h).not.toContain(REGISTERED);
    expect(h.toLowerCase()).not.toContain('membre');
    expect(h).not.toContain(ACCOUNT_NO);
    expect(h.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '')).not.toMatch(/\d{5,}/);   // beside the check ids: no digit run longer than a last-four
    expect(text(h)).toContain('Account ending 7890');
    expect(text(h)).toContain('Fixture Member'); expect(text(h)).toContain('F Member');
    expect(text(h)).toContain(en['kyc.bank.registeredHidden']);
    expect(h.match(/data-kv-bank-row=/g)).toHaveLength(2);
    expect(h).not.toContain('data-kv-registered-name');
  });
  it('the reveal: a form whose reason is required and at least 20 characters (max 500); no name until it answers', () => {
    const h = render();
    const reveals = [...h.matchAll(/<form[^>]*data-kv-bank-reveal="form"[\s\S]*?<\/form>/g)].map((m) => m[0]);
    expect(reveals).toHaveLength(2);
    for (const f of reveals) expect(f).toMatch(/<textarea[^>]*name="reason"[^>]*required=""[^>]*minLength="20"[^>]*maxLength="500"/);
    expect(text(h)).toContain(en['kyc.bank.reveal.submit']);
  });
  it('after a reveal (the action\'s answer, page state only): the registered name is printed once, with the score and "shown once"', () => {
    const h = renderToStaticMarkup(<RevealShown name={REGISTERED} score={61} labels={labelsFor('en')} />);
    expect(h).toContain(`<strong data-kv-registered-name="">${REGISTERED}</strong>`);
    expect(text(h)).toContain('Match score: 61'); expect(text(h)).toContain(en['kyc.bank.reveal.once']);
    expect(text(renderToStaticMarkup(<RevealShown name={null} score={null} labels={labelsFor('en')} />))).toContain(en['kyc.bank.reveal.none']);
  });
});

describe('FOLLOW-1e · the bank-check desk · approve / reject', () => {
  it('each decision is its own form: hidden id + decision + a key minted at render, a note required and ≥ 20 characters', () => {
    keyN = 0;
    const h = render();
    for (const d of ['approve', 'reject']) {
      const forms = [...h.matchAll(new RegExp(`<form[^>]*data-kv-bank-decide="${d}"[\\s\\S]*?</form>`, 'g'))].map((m) => m[0]);
      expect([d, forms.length]).toEqual([d, 2]);
      for (const f of forms) {
        expect(f).toContain(`<input type="hidden" name="decision" value="${d}"/>`);
        expect(f).toMatch(/<input type="hidden" name="idempotencyKey" value="fixture-key-\d+"\/>/);
        expect(f).toMatch(/<textarea[^>]*name="note"[^>]*required=""[^>]*minLength="20"[^>]*maxLength="500"/);
      }
    }
    expect(new Set([...h.matchAll(/name="idempotencyKey" value="([^"]+)"/g)].map((m) => m[1])).size).toBe(4);   // one key per form
  });
  it('the second-person rule is stated up front, and a refusal is ITS OWN typed sentence (en / hi / gu)', () => {
    const h = render({ codes: ['MAKER_IS_CHECKER', 'OWN_ACCOUNT', 'NOTE_REQUIRED'] });
    expect(text(h)).toContain(en['kyc.bank.secondPerson']);
    expect(h).toContain(`<li data-kv-refusal="MAKER_IS_CHECKER" data-kv-refusal-kind="second-person">${en['kyc.bank.refusal.MAKER_IS_CHECKER']}</li>`);
    expect(h).toContain('data-kv-refusal="OWN_ACCOUNT" data-kv-refusal-kind="second-person"');
    expect(h).toContain('data-kv-refusal="NOTE_REQUIRED" data-kv-refusal-kind="other"');
    for (const [lang, cat] of [['hi', hi], ['gu', gu]] as const) {
      const r = renderToStaticMarkup(<BankRefusals codes={['MAKER_IS_CHECKER']} labels={labelsFor(lang)} />);
      expect([lang, text(r).includes(cat['kyc.bank.refusal.MAKER_IS_CHECKER'])]).toEqual([lang, true]);
      expect([lang, text(render({}, lang)).includes(cat['kyc.bank.title'])]).toEqual([lang, true]);
    }
  });
  it('done / empty states', () => {
    expect(text(render({ done: 'approve' }))).toContain(en['kyc.bank.done.approve']);
    const e = render({ rows: [] });
    expect(e).toContain('data-kv-bank-empty=""'); expect(e).not.toContain('<form');
  });
});
