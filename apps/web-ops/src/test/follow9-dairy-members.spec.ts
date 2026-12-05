// web-ops · PC-56 FOLLOW-9 F-1 — /dairy SAYS when the member read failed (Law 12).
//
// LINT-3 found `membersFailed` was set in the member read's catch and never read: a failed read left both member pickers and the
// bill table's member codes empty or truncated with no word on the page, while the slips and bills reads on the same page already
// said "This couldn't be loaded right now." Now the member read does too — the same words, the same alert role.
import * as fs from 'node:fs';
import * as path from 'node:path';

const SRC = path.join(__dirname, '..');
const page = fs.readFileSync(path.join(SRC, 'app', 'dairy', 'page.tsx'), 'utf8');

describe('FOLLOW-9 F-1 · /dairy names a failed member read', () => {
  it('the member read\'s catch records the failure', () => {
    expect(page).toMatch(/listMemberships\(\{ box: 'all', limit: 100 \}\)\)\.items; \}\s*\n\s*catch \{ membersFailed = true; \}/);
  });
  it('the page renders the alert, with the page\'s own load-error words, only when it failed', () => {
    expect(page).toContain(`{membersFailed ? <p className="kv-error" role="alert" data-kv-members-failed>{t.t('dairy.loadError')}</p> : null}`);
  });
  it('the alert comes before the first member picker it explains', () => {
    expect(page.indexOf('data-kv-members-failed')).toBeGreaterThan(-1);
    expect(page.indexOf('data-kv-members-failed')).toBeLessThan(page.indexOf('id="sl-member"'));
  });
});
