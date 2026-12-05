// apps/web-tenant/src/components/kyc/BankChecksQueue.tsx · PC-56 FOLLOW-1e (F-13) · the bank-check desk's queue (no IO; the page fetches).
//
// Each row prints ONLY the whitelisted view (`queueRowView`): the account's last four digits, the member's KYC name, the holder name they
// typed, the score and the rule — never a registered name and never an account number. Under each row: the reveal (a reason ≥ 20,
// recorded; the name lives in page state only) and the two decisions, each its own no-JavaScript form with a note ≥ 20 and the
// Idempotency-Key minted at render. The second-person rule is stated up front and, when the API refuses it, as its own sentence.
import type { ReactNode } from 'react';
import {
  MAX_BANK_WORDS, MIN_BANK_WORDS, fillBank, type BankDecision, type BankLabels, type BankQueueRowView, type BankRevealResult,
} from '../../features/kyc/bank-checks';
import { BankCheckReveal } from './BankCheckReveal';
import { BankRefusals } from './BankRefusals';

export interface BankChecksQueueProps {
  rows: BankQueueRowView[];
  labels: BankLabels;
  done: BankDecision | null;
  codes: string[];
  fmtDate: (iso: string) => string;
  fmtScore: (n: number) => string;
  mintKey: () => string;
  reveal: (id: string, reason: string) => Promise<BankRevealResult>;
  decide: (formData: FormData) => void | Promise<void>;
  backLink?: ReactNode;
}

function DecisionForm({ id, decision, labels, idemKey, decide }: { id: string; decision: BankDecision; labels: BankLabels; idemKey: string; decide: BankChecksQueueProps['decide'] }) {
  const fieldId = `bank-${decision}-${id}`;
  return (
    <form action={decide} className="kv-form" data-kv-bank-decide={decision}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="decision" value={decision} />
      <input type="hidden" name="idempotencyKey" value={idemKey} />
      <label className="kv-field" htmlFor={fieldId}><span>{labels['kyc.bank.decide.note']}</span>
        <textarea id={fieldId} name="note" className="kv-textarea" rows={2} required minLength={MIN_BANK_WORDS} maxLength={MAX_BANK_WORDS} />
      </label>
      <p className="kv-field__hint">{labels[decision === 'approve' ? 'kyc.bank.decide.approveRule' : 'kyc.bank.decide.rejectRule']}</p>
      <button type="submit" className={decision === 'approve' ? 'kv-btn kv-btn--primary' : 'kv-btn'}>{labels[`kyc.bank.decide.${decision}`]}</button>
    </form>
  );
}

export function BankChecksQueue({ rows, labels, done, codes, fmtDate, fmtScore, mintKey, reveal, decide, backLink }: BankChecksQueueProps) {
  return (
    <section data-kv-bank-desk="">
      <h1>{labels['kyc.bank.title']}</h1>
      <p className="kv-field__hint">{labels['kyc.bank.subtitle']}</p>
      {backLink}
      <div className="kv-card">
        <p>{labels['kyc.bank.secondPerson']}</p>
        <p className="kv-field__hint">{fillBank(labels['kyc.bank.rule'] ?? '', { min: MIN_BANK_WORDS })}</p>
        <p className="kv-field__hint">{labels['kyc.bank.recorded']}</p>
      </div>
      {done && <div className="kv-card kv-card--notice" role="status" data-kv-bank-done={done}><p>{labels[`kyc.bank.done.${done}`]}</p></div>}
      <BankRefusals codes={codes} labels={labels} />
      {rows.length === 0 ? (
        <div className="kv-card kv-card--notice" role="status" data-kv-bank-empty=""><p>{labels['kyc.bank.empty']}</p></div>
      ) : (
        <>
          <table className="kv-table">
            <thead><tr>
              <th scope="col">{labels['kyc.bank.col.account']}</th><th scope="col">{labels['kyc.bank.col.kycName']}</th><th scope="col">{labels['kyc.bank.col.typedName']}</th>
              <th scope="col">{labels['kyc.bank.col.score']}</th><th scope="col">{labels['kyc.bank.col.rule']}</th><th scope="col">{labels['kyc.bank.col.asked']}</th>
            </tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id} data-kv-bank-row={r.id}>
                <th scope="row">{r.last4 ? fillBank(labels['kyc.bank.accountEnding'] ?? '', { last4: r.last4 }) : labels['kyc.bank.dash']}</th>
                <td>{r.kycName ?? labels['kyc.bank.dash']}</td>
                <td>{r.typedName ?? labels['kyc.bank.dash']}</td>
                <td>{r.score === null ? labels['kyc.bank.dash'] : fmtScore(r.score)}</td>
                <td><code>{r.rule ?? labels['kyc.bank.dash']}</code></td>
                <td>{fmtDate(r.createdAt)}</td>
              </tr>
            ))}</tbody>
          </table>
          {rows.map((r) => (
            <article key={r.id} className="kv-card" data-kv-bank-check={r.id}>
              <h2>{r.last4 ? fillBank(labels['kyc.bank.accountEnding'] ?? '', { last4: r.last4 }) : labels['kyc.bank.dash']}</h2>
              <BankCheckReveal id={r.id} labels={labels} reveal={reveal} />
              <DecisionForm id={r.id} decision="approve" labels={labels} idemKey={mintKey()} decide={decide} />
              <DecisionForm id={r.id} decision="reject" labels={labels} idemKey={mintKey()} decide={decide} />
            </article>
          ))}
        </>
      )}
    </section>
  );
}
