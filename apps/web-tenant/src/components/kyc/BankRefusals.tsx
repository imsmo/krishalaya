// apps/web-tenant/src/components/kyc/BankRefusals.tsx · PC-56 FOLLOW-1e (F-13) · the bank-check desk's refusals, each a sentence by name.
// The second-person rule (OWN_ACCOUNT, MAKER_IS_CHECKER) is printed as ITS OWN typed sentence, marked as such — never folded into a
// generic "refused". No hooks: renders on the server and inside the reveal's client component alike.
import { bankRefusalKey, isSecondPerson, type BankLabels } from '../../features/kyc/bank-checks';

export function BankRefusals({ codes, labels }: { codes: string[]; labels: BankLabels }) {
  if (!codes.length) return null;
  return (
    <div className="kv-error" role="alert" data-kv-bank-refusals="">
      <p>{labels['kyc.bank.failure.title']}</p>
      <ul>{codes.map((c) => (
        <li key={c} data-kv-refusal={c} data-kv-refusal-kind={isSecondPerson(c) ? 'second-person' : 'other'}>{labels[bankRefusalKey(c)] ?? labels['kyc.bank.refusal.UNKNOWN']}</li>
      ))}</ul>
    </div>
  );
}
