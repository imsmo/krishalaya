// apps/web-tenant/src/test/follow1b-seller-verbs.spec.ts · PC-56 FOLLOW-1b · the seller verbs, said plainly on the listing page.
// The API refuses a publish of a listing the platform's moderation desk holds (LISTING_HELD_BY_PLATFORM) or of a lot under auction
// (LISTING_IN_AUCTION), both 409. Before this, publishListingAction forwarded the raw code into the URL and the page — which renders
// only the closed ERROR_KEYS set — showed nothing at all (the same was true of LISTING_IN_QC on publish).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { publishErrorKey } from '../features/listings/manage';
import { en } from '../i18n/en';
import { hi } from '../i18n/hi';
import { gu } from '../i18n/gu';
import { ar } from '../i18n/ar';

const read = (...p: string[]) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

describe('FOLLOW-1b · publishErrorKey', () => {
  it('names the two platform states (and the QC queue); everything else is the generic publish message', () => {
    expect(publishErrorKey('LISTING_HELD_BY_PLATFORM')).toBe('held');
    expect(publishErrorKey('LISTING_IN_AUCTION')).toBe('inauction');
    expect(publishErrorKey('LISTING_IN_QC')).toBe('inqc');
    expect(publishErrorKey('LISTING_ILLEGAL_TRANSITION')).toBe('publish');
    expect(publishErrorKey(null)).toBe('publish');
  });
});

describe('FOLLOW-1b · the listing page renders the refusal, in every language the console ships', () => {
  it('the publish action maps the code; the shared verb mapper names both too; the page accepts both keys', () => {
    const actions = read('app', 'listings', '[id]', 'actions.ts');
    expect(actions).toContain('publishErrorKey(e instanceof SdkError ? e.code : null)');
    expect(actions).toContain("if (e.code === 'LISTING_HELD_BY_PLATFORM') return 'held';");
    expect(actions).toContain("if (e.code === 'LISTING_IN_AUCTION') return 'inauction';");
    expect(read('app', 'listings', '[id]', 'page.tsx')).toMatch(/const ERROR_KEYS = new Set\(\[[^\]]*'held', 'inauction'/);
  });
  it.each([['en', en], ['hi', hi], ['gu', gu], ['ar', ar]] as const)('%s carries both sentences', (_l, dict) => {
    const d = dict as Record<string, string>;
    for (const k of ['listingManage.error.held', 'listingManage.error.inauction']) {
      expect(typeof d[k]).toBe('string');
      expect(d[k].length).toBeGreaterThan(20);
    }
  });
});
