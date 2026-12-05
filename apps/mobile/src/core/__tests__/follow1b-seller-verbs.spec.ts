// apps/mobile/src/core/__tests__/follow1b-seller-verbs.spec.ts · PC-56 FOLLOW-1b · the seller verbs.
// The API now refuses a seller's publish / repost of a listing the platform holds (LISTING_HELD_BY_PLATFORM) or a lot under auction
// (LISTING_IN_AUCTION), both 409. Read by status alone that 409 said "This listing changed. Please reopen and try again" — a loop the
// farmer cannot leave. And repost is now Idempotency-keyed (Law 3): ONE key per tap, held across that tap's retries, like extend.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { listingVerbErrorKey } from '../../features/listings/listing-detail';
import en from '../i18n/locales/en.json';
import hi from '../i18n/locales/hi.json';
import gu from '../i18n/locales/gu.json';
import ar from '../i18n/locales/ar';


describe('FOLLOW-1b · listingVerbErrorKey names the two platform states before anything else', () => {
  it('LISTING_HELD_BY_PLATFORM / LISTING_IN_AUCTION → their own sentence, whatever the screen\'s fallback', () => {
    expect(listingVerbErrorKey('LISTING_HELD_BY_PLATFORM', 'repost.conflict')).toBe('listing.error.heldByPlatform');
    expect(listingVerbErrorKey('LISTING_IN_AUCTION', 'preview.publishFailed')).toBe('listing.error.inAuction');
  });
  it('every other code (or none) keeps the screen\'s own message', () => {
    expect(listingVerbErrorKey('LISTING_ILLEGAL_TRANSITION', 'repost.conflict')).toBe('repost.conflict');
    expect(listingVerbErrorKey(undefined, 'preview.publishFailed')).toBe('preview.publishFailed');
  });
});

describe('FOLLOW-1b · the sentences exist in every launch language (and ar)', () => {
  it.each([['en', en], ['hi', hi], ['gu', gu], ['ar', ar]] as const)('%s', (_l, dict) => {
    for (const k of ['listing.error.heldByPlatform', 'listing.error.inAuction']) {
      const v = (dict as Record<string, string>)[k];
      expect(typeof v).toBe('string');
      expect(v.length).toBeGreaterThan(20);
    }
  });
  it('the English sentences say who decides and that nothing was changed', () => {
    expect((en as Record<string, string>)['listing.error.heldByPlatform']).toContain('Only they can release it');
    expect((en as Record<string, string>)['listing.error.inAuction']).toContain('Only the auction');
    for (const k of ['listing.error.heldByPlatform', 'listing.error.inAuction']) expect((en as Record<string, string>)[k]).toContain('Nothing was changed');
  });
  it.each(['(farmer)/listings/repost.tsx', '(farmer)/listings/preview.tsx'])('%s passes the server code to listingVerbErrorKey', (f) => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'app', f), 'utf8');
    expect(src).toMatch(/listingVerbErrorKey\(e instanceof SdkError \? e\.code : undefined,/);
  });
});

// A source-text check, not a module import: listings.api.ts pulls in the offline store (expo-sqlite), which this jest project does
// not load — the same reason dev14-money-never-queues.spec.ts reads source. The key is minted INSIDE the per-tap function (one
// key per call; the SDK reuses `opts.idempotencyKey` for that call's own 401-refresh retry), exactly as extendListing does.
describe('FOLLOW-1b · repostListing sends ONE fresh Idempotency-Key per tap (Law 3), like extendListing', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'features', 'listings', 'listings.api.ts'), 'utf8');
  const body = (fn: string) => { const i = src.indexOf(`export async function ${fn}(`); return src.slice(i, src.indexOf('\n}\n', i)); };
  it('repostListing passes newId() as the SDK\'s third argument, minted inside the call', () => {
    expect(body('repostListing')).toContain('apiClient().listings.repost(id, opts, newId())');
  });
  it('the same shape as its sibling extendListing', () => {
    expect(body('extendListing')).toContain('apiClient().listings.extend(id, days, newId())');
  });
});
