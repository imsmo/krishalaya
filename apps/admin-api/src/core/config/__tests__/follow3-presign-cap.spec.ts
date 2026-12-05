// src/core/config/__tests__/follow3-presign-cap.spec.ts · PC-56 FOLLOW-3 G-6 — MEDIA_PRESIGN_EXPIRY_SEC is at most one hour.
// FOLLOW-2b capped the api's S3_PRESIGN_EXPIRY_SEC at 3600 (it had allowed 7 days) and left admin-api's uncapped. Same bound now, refused at
// boot in every environment, and the shipped .env.example stays inside it.
import * as fs from 'fs';
import * as path from 'path';
import { AdminConfig, MEDIA_PRESIGN_EXPIRY_MAX_SEC } from '../admin-config';

const dev = (v?: string) => () => new AdminConfig({ NODE_ENV: 'development', ...(v === undefined ? {} : { MEDIA_PRESIGN_EXPIRY_SEC: v }) });
const msgOf = (fn: () => unknown) => { try { fn(); return ''; } catch (e) { return (e as Error).message; } };

describe('FOLLOW-3 G-6 · admin-api MEDIA_PRESIGN_EXPIRY_SEC ≤ 3600', () => {
  it('the ceiling is the api\'s: one hour', () => {
    expect(MEDIA_PRESIGN_EXPIRY_MAX_SEC).toBe(3600);
  });
  it('the default (120), the bounds 1 and 3600, and a value between are accepted — and read as given', () => {
    expect(dev()().env.MEDIA_PRESIGN_EXPIRY_SEC).toBe(120);
    expect(dev('')().env.MEDIA_PRESIGN_EXPIRY_SEC).toBe(120);
    for (const v of ['1', '900', '3600']) expect(dev(v)().env.MEDIA_PRESIGN_EXPIRY_SEC).toBe(Number(v));
  });
  it.each(['3601', '604800', '0', '-5', '1.5', 'abc', 'Infinity'])('refuses %s, by name, in development too', (v) => {
    expect(msgOf(dev(v))).toMatch(/^FATAL: admin-api MEDIA_PRESIGN_EXPIRY_SEC -> must be a whole number of seconds from 1 to 3600/);
  });
  it('refuses above the cap in production as well', () => {
    expect(msgOf(() => new AdminConfig({ NODE_ENV: 'production', MEDIA_PRESIGN_EXPIRY_SEC: '7200' }))).toMatch(/MEDIA_PRESIGN_EXPIRY_SEC -> must be a whole number of seconds from 1 to 3600/);
  });
  it('the shipped .env.example is inside the cap', () => {
    const ex = fs.readFileSync(path.join(__dirname, '../../../../.env.example'), 'utf8');
    const m = /^MEDIA_PRESIGN_EXPIRY_SEC=(\d+)/m.exec(ex);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBeGreaterThanOrEqual(1);
    expect(Number(m![1])).toBeLessThanOrEqual(3600);
  });
});
