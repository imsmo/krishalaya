// modules/listings/__tests__/follow2b-civil-day.spec.ts · PC-56 FOLLOW-2b, item 3 — the listings read the INDIAN day.
// A static guard (comments stripped: a comment may TALK about CURRENT_DATE) plus the SQL each site now emits. The behaviour on a real
// database with a skewed session zone is src/__tests__/follow2b-civil-day-listings.integration.spec.ts.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { civilDayOfSql, civilDaySql, INDIA_ZONE } from '../../../core/time/civil-day';
import { COVERED_SQL } from '../read-models/certified.sql';
import { licenceRequiredSql } from '../read-models/public-listing.sql';

const READ_MODELS = join(__dirname, '../read-models');
const CERT_REPO = join(__dirname, '../../catalogue/repositories/certificate.repository.ts');
/** Code only: block comments, line comments (not inside a string's `://`), and SQL `--` comments removed. */
const code = (src: string) => src
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1')
  .replace(/--[^\n`]*/g, '');
const SESSION_DAY = /CURRENT_DATE|current_date|now\(\)::date|::timestamptz::date/;

describe('FOLLOW-2b · no listings read takes the session\'s day', () => {
  const files = readdirSync(READ_MODELS).filter((f) => f.endsWith('.ts'));
  it.each(files)('%s reads no session-zone day', (f) => {
    expect(code(readFileSync(join(READ_MODELS, f), 'utf8'))).not.toMatch(SESSION_DAY);
  });

  it('the guard is not vacuous: it sees the five sites the survey named, each now on the Indian day', () => {
    const src = (f: string) => code(readFileSync(join(READ_MODELS, f), 'utf8'));
    expect(src('listing-purchase.read-model.ts')).toContain("licenceRequiredSql('l', civilDaySql(INDIA_ZONE))");
    expect(src('listing-purchase.read-model.ts')).toContain("bannedRegionSql('l', civilDaySql(INDIA_ZONE), '$3')");
    expect(src('listing-search.read-model.ts')).toContain("licenceRequiredSql('l', civilDaySql(INDIA_ZONE))");
    expect(src('listing-regulated.read-model.ts')).toContain('q.effective_from <= ${civilDaySql(INDIA_ZONE)} AND (q.effective_to IS NULL OR q.effective_to >= ${civilDaySql(INDIA_ZONE)})');
    expect(src('certified.sql.ts')).toContain('kvcert.valid_until >= ${civilDaySql(INDIA_ZONE)}');
    // and the stripper keeps a session-day read it should see
    expect(code("const x = `SELECT CURRENT_DATE`; // CURRENT_DATE")).toMatch(SESSION_DAY);
    expect(code('// CURRENT_DATE only in a comment')).not.toMatch(SESSION_DAY);
  });

  it('the badge fragment compares validity with the Indian day of the database clock', () => {
    expect(COVERED_SQL('l')).toContain("kvcert.valid_until >= (now() AT TIME ZONE 'Asia/Kolkata')::date");
    expect(licenceRequiredSql('l', civilDaySql(INDIA_ZONE))).toContain("kvq.effective_from <= (now() AT TIME ZONE 'Asia/Kolkata')::date::date");
  });

  it('the certificate expiry job moves WITH the badge: the Indian day of asOf, never the session cast', () => {
    const repo = code(readFileSync(CERT_REPO, 'utf8'));
    const fn = repo.slice(repo.indexOf('async findDueToExpire('), repo.indexOf('async isCertType('));
    expect(fn).toContain("valid_until < ${civilDayOfSql('$1')}");
    expect(fn).not.toMatch(SESSION_DAY);
  });

  it('civilDayOfSql is the given instant read in the zone (default India), quotes doubled', () => {
    expect(civilDayOfSql('$1')).toBe("(($1)::timestamptz AT TIME ZONE 'Asia/Kolkata')::date");
    expect(civilDayOfSql('x.at', 'Etc/GMT+12')).toBe("((x.at)::timestamptz AT TIME ZONE 'Etc/GMT+12')::date");
    expect(civilDayOfSql('$1', "a'b")).toBe("(($1)::timestamptz AT TIME ZONE 'a''b')::date");
  });
});
