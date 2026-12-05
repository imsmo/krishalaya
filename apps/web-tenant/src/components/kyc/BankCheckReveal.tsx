'use client';
// apps/web-tenant/src/components/kyc/BankCheckReveal.tsx · PC-56 FOLLOW-1e (F-13) · THE REVEAL on the bank-check desk.
//
// WHY A CLIENT COMPONENT: the bank's registered name must never be in a URL (the same rule as a new API key, CreateKeyChain.tsx). It
// arrives in the server action's RESPONSE BODY and lives in React state only — shown once, gone on Hide, navigation or reload. Nothing
// here writes it to the URL, a cookie, storage or the console. The reason is at least 20 characters (the API's floor) and is recorded
// with the reveal in the audit log. Before a reveal, the markup carries no registered name at all.
import { useState, useTransition } from 'react';
import { MAX_BANK_WORDS, MIN_BANK_WORDS, fillBank, wordsLongEnough, type BankLabels, type BankRevealResult } from '../../features/kyc/bank-checks';
import { BankRefusals } from './BankRefusals';

export function RevealShown({ name, score, labels, onHide }: { name: string | null; score: number | null; labels: BankLabels; onHide?: () => void }) {
  return (
    <div className="kv-card kv-card--notice" role="status" data-kv-bank-reveal="shown">
      {name === null ? <p>{labels['kyc.bank.reveal.none']}</p> : <p>{labels['kyc.bank.reveal.shown']} <strong data-kv-registered-name="">{name}</strong></p>}
      {score !== null && <p className="kv-field__hint">{fillBank(labels['kyc.bank.reveal.score'] ?? '', { score })}</p>}
      <p className="kv-field__hint">{labels['kyc.bank.reveal.once']}</p>
      {onHide && <button type="button" className="kv-btn--link" onClick={onHide}>{labels['kyc.bank.reveal.hide']}</button>}
    </div>
  );
}

export function BankCheckReveal({ id, labels, reveal }: { id: string; labels: BankLabels; reveal: (id: string, reason: string) => Promise<BankRevealResult> }) {
  const [reason, setReason] = useState('');
  const [result, setResult] = useState<BankRevealResult | null>(null);
  const [pending, start] = useTransition();
  const fieldId = `bank-reveal-${id}`;
  if (result?.ok) return <RevealShown name={result.registeredName} score={result.score} labels={labels} onHide={() => { setResult(null); setReason(''); }} />;
  return (
    <form className="kv-form" data-kv-bank-reveal="form" onSubmit={(e) => { e.preventDefault(); if (!wordsLongEnough(reason)) { setResult({ ok: false, codes: ['WORDS_TOO_SHORT'] }); return; } start(async () => setResult(await reveal(id, reason))); }}>
      <p className="kv-field__hint">{labels['kyc.bank.registeredHidden']}</p>
      <label className="kv-field" htmlFor={fieldId}><span>{labels['kyc.bank.reveal.reason']}</span>
        <textarea id={fieldId} name="reason" className="kv-textarea" rows={2} required minLength={MIN_BANK_WORDS} maxLength={MAX_BANK_WORDS} value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      <p className="kv-field__hint">{labels['kyc.bank.reveal.hint']}</p>
      {result && !result.ok && <BankRefusals codes={result.codes} labels={labels} />}
      <button type="submit" className="kv-btn" disabled={pending}>{pending ? labels['kyc.bank.reveal.pending'] : labels['kyc.bank.reveal.submit']}</button>
    </form>
  );
}
