// apps/web-tenant/src/test/follow1d-ai-review-note.spec.ts · PC-56 FOLLOW-1d (D-3, F-9, F-17).
// The AI-review decision note is REQUIRED in the console (20–1,000 characters once trimmed — the API's rule), its error is a sentence in
// every language rather than a raw code, and each resolve submit carries one Idempotency-Key.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateResolve, NOTE_MIN, NOTE_MAX, isResolveKey, RESOLVE_ERROR_KEYS } from '../features/ai-review/queue';
import { en } from '../i18n/en';
import { hi } from '../i18n/hi';
import { gu } from '../i18n/gu';
import { ar } from '../i18n/ar';

const src = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8');

describe('FOLLOW-1d · the AI-review note', () => {
  it('validateResolve: a note under 20 characters after trimming → "note"', () => {
    expect(NOTE_MIN).toBe(20);
    expect(NOTE_MAX).toBe(1000);
    expect(validateResolve({ decision: 'accepted', note: 'x'.repeat(19) })).toBe('note');
    expect(validateResolve({ decision: 'accepted', note: `   ${'x'.repeat(19)}      ` })).toBe('note');   // padding does not count
    expect(validateResolve({ decision: 'accepted', note: '' })).toBe('note');
    expect(validateResolve({ decision: 'accepted', note: null })).toBe('note');
    expect(validateResolve({ decision: 'accepted' })).toBe('note');
    expect(validateResolve({ decision: 'accepted', note: 'x'.repeat(20) })).toBeNull();
    expect(validateResolve({ decision: 'rejected', note: 'x'.repeat(1000) })).toBeNull();
    expect(validateResolve({ decision: 'rejected', note: 'x'.repeat(1001) })).toBe('note');
    expect(validateResolve({ decision: 'maybe', note: 'x'.repeat(40) })).toBe('decision');
  });
  it('the textarea is required with minLength 20 and maxLength 1,000, and the form carries a per-render key', () => {
    const page = src('app/ai-review/page.tsx');
    expect(page).toMatch(/<textarea[^>]*name="note"[^>]*required[^>]*minLength=\{NOTE_MIN\}[^>]*maxLength=\{NOTE_MAX\}/);
    expect(page).toMatch(/<input type="hidden" name="key" value=\{randomUUID\(\)\} \/>/);
    expect(page).toContain("t.t(`air.err.${errorKey}`)");
  });
  it('the action trims, refuses by key before any call, and sends the key to the SDK', () => {
    const action = src('app/ai-review/actions.ts');
    expect(action).toMatch(/aiReview\.resolve\(id, \{ decision: decision as 'accepted' \| 'rejected', note \}, key\)/);
    expect(action).toContain("isResolveKey(k) ? k : randomUUID()");
    expect(isResolveKey('0b7c1f8e-2d7a-4c1e-9a55-1b2c3d4e5f60')).toBe(true);
    expect(isResolveKey('short')).toBe(false);
    expect(isResolveKey('has space in it')).toBe(false);
  });
  it('air.err.note and the hint exist in en / hi / gu (and the ar draft), and the error renders as a sentence', () => {
    expect(RESOLVE_ERROR_KEYS.has('note')).toBe(true);
    for (const m of [en, hi, gu, ar] as Array<Record<string, string>>) {
      expect(m['air.err.note']).toBeTruthy();
      expect(m['air.detail.noteHint']).toBeTruthy();
      expect(m['air.err.note']).toContain('20');
      expect(m['air.err.note']).not.toMatch(/VALIDATION|^note$/);
    }
    expect(hi['air.err.note']).not.toBe(en['air.err.note']);
    expect(gu['air.err.note']).not.toBe(en['air.err.note']);
  });
});
