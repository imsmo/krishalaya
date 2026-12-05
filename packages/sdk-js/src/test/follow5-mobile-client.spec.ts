// PC-56 FOLLOW-5 S-1 (BUNDLE-1c) · the MOBILE entry carries only the resources apps/mobile calls, and never the full client.
//   A · the mobile client's fields are exactly the 44 the app calls, each the SAME type (compile time) and the SAME class
//       (run time) as the full client's field of that name; its escape hatch and a resource call go through the same HttpClient.
//   B · statically, src/mobile.ts reaches (through its VALUE imports, followed file by file) no './client', no './index' and
//       none of the web-console resource modules — so Metro, which does not tree-shake, cannot bundle them.
//   C · the package exports `./mobile` → dist/mobile.{js,d.ts}; the root entry and `createClient` are unchanged.
import * as fs from 'fs';
import * as path from 'path';
import { createClient, KrishalayaClient } from '../client';
import { createMobileClient, MobileClient } from '../mobile-client';
import * as mobileEntry from '../mobile';

const SRC = path.resolve(__dirname, '..');
const PKG = path.resolve(SRC, '..');

// the fields apps/mobile calls (derived by mobile tsc: removing any one of these is a TS2339 in apps/mobile — see the wave notes)
const MOBILE_FIELDS = [
  'addresses', 'ambassadors', 'assistant', 'auctions', 'auth', 'autopay', 'bankAccounts', 'buyer', 'cart', 'catalogue', 'checkout',
  'conversations', 'courses', 'dairy', 'disputes', 'enrollments', 'equipment', 'kyc', 'labour', 'listings', 'livestock', 'lookups',
  'market', 'maskedCalls', 'media', 'notifications', 'offers', 'onboarding', 'orders', 'parcels', 'payments', 'payouts', 'privacy',
  'rbac', 'resources', 'reviews', 'schemes', 'search', 'shipments', 'support', 'tenancy', 'users', 'wallet', 'weather',
];
// the resource modules those fields live in (the only resource modules the mobile entry may reach)
const MOBILE_MODULES = [
  'admin', 'ambassadors', 'assistant', 'auctions', 'auth', 'buyer', 'catalogue', 'commerce', 'dairy', 'education', 'equipment',
  'identity', 'labour', 'listings', 'livestock', 'logistics', 'lookups', 'market', 'media', 'messaging', 'notifications', 'offers',
  'onboarding', 'orders', 'parcels', 'payments', 'privacy', 'reviews', 'schemes', 'search', 'support', 'tenancy',
];

// ---- compile time: every MobileClient field exists on KrishalayaClient with an assignable type (ts-jest type-checks this file).
// `Pick<KrishalayaClient, keyof MobileClient>` fails to compile if MobileClient has a field the full client lacks; the assignment
// fails if any field's type differs.
const _sameShape = (m: MobileClient): Pick<KrishalayaClient, keyof MobileClient> => m;
void _sameShape;

type Call = { url: string; init: RequestInit };
function fakeFetch(body: unknown) {
  const calls: Call[] = [];
  const fn = (async (url: any, init: any) => {
    calls.push({ url: String(url), init: init ?? {} });
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body) } as any;
  }) as unknown as typeof fetch;
  return { fn, calls };
}

describe('FOLLOW-5 S-1 · A · the mobile client', () => {
  const cfg = { baseUrl: 'https://api.test', fetchImpl: (async () => { throw new Error('no network'); }) as unknown as typeof fetch };
  const mobile = createMobileClient(cfg);
  const full = createClient(cfg);
  const fields = (o: object) => Object.keys(o).filter((k) => k !== 'http').sort();

  it('builds exactly the 44 resources apps/mobile calls — and none of the web-console ones', () => {
    expect(fields(mobile)).toEqual([...MOBILE_FIELDS].sort());
    expect(MOBILE_FIELDS).toHaveLength(44);
    for (const webOnly of ['admin', 'cms', 'branding', 'domains', 'webhooks', 'apiKeys', 'insights', 'carriers', 'gov', 'partner', 'partnerApi',
      'fintech', 'storefront', 'twin', 'cropSeasons', 'warehousing', 'returns', 'bulkImports', 'exportsPlane', 'orgOnboarding', 'members']) {
      expect(mobile).not.toHaveProperty(webOnly);
    }
    expect(fields(full).length).toBeGreaterThan(100);   // the full client is untouched
  });

  it('each field is an instance of the same resource class the full client uses for that name', () => {
    for (const k of MOBILE_FIELDS) {
      const m = (mobile as any)[k];
      const f = (full as any)[k];
      expect(m).toBeDefined();
      expect(f).toBeDefined();
      expect(m.constructor).toBe(f.constructor);
    }
  });

  it('a resource call and the request() escape hatch go through the same HttpClient contract (URL, method, envelope)', async () => {
    const { fn, calls } = fakeFetch({ data: [], meta: { nextCursor: null } });
    const m = createMobileClient({ baseUrl: 'https://api.test', fetchImpl: fn, tenantSlug: 'acme', getToken: () => 'tok' });
    const page = await m.listings.browse({ q: 'tomato', limit: 5 });
    expect(calls[0].url).toBe('https://api.test/v1/listings?q=tomato&limit=5');
    expect(page.items).toEqual([]);
    const env = await m.request<{ ok: boolean }>('GET', '/insurance/products');
    expect(calls[1].url).toBe('https://api.test/v1/insurance/products');
    expect(calls[1].init.method).toBe('GET');
    expect(env).toBeDefined();
    // browse is an anonymous read (no bearer); the escape hatch is authenticated — same rules as the full client
    expect((calls[0].init.headers as Record<string, string>).authorization).toBeUndefined();
    expect((calls[1].init.headers as Record<string, string>).authorization).toBe('Bearer tok');
    expect((calls[1].init.headers as Record<string, string>)['x-tenant-slug']).toBe('acme');
  });

  it('the mobile entry exports the mobile client and the error classes as values — and nothing else', () => {
    expect(Object.keys(mobileEntry).sort()).toEqual(['MobileClient', 'SdkError', 'SdkNetworkError', 'SdkTimeoutError', 'createMobileClient']);
    expect(mobileEntry.createMobileClient).toBe(createMobileClient);
  });
});

/** The VALUE imports of a TS source (import … from / export … from / require / import()), minus `import type` / `export type`. */
function valueSpecifiers(file: string): string[] {
  const src = fs.readFileSync(file, 'utf8').replace(/^\s*\/\/.*$/gm, '');
  const out: string[] = [];
  for (const m of src.matchAll(/^\s*(import|export)\s+(type\s+)?[^'";]*?\bfrom\s*['"]([^'"]+)['"]/gm)) if (!m[2]) out.push(m[3]);
  for (const m of src.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)) out.push(m[1]);
  for (const m of src.matchAll(/\b(?:require|import)\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) out.push(m[1]);
  return out;
}
function closure(entry: string): string[] {
  const seen = new Set<string>();
  const stack = [entry];
  while (stack.length) {
    const f = stack.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    for (const s of valueSpecifiers(f)) {
      if (!s.startsWith('.')) continue;
      const base = path.resolve(path.dirname(f), s);
      const file = [`${base}.ts`, path.join(base, 'index.ts')].find((p) => fs.existsSync(p));
      if (!file) throw new Error(`unresolved ${s} from ${f}`);
      stack.push(file);
    }
  }
  return [...seen].map((f) => path.relative(SRC, f).replace(/\\/g, '/').replace(/\.ts$/, '')).sort();
}

describe('FOLLOW-5 S-1 · B · what the mobile entry can pull in (static)', () => {
  it('src/mobile.ts reaches only the mobile client, its 32 resource modules, the HTTP core and types — never client or index', () => {
    const reached = closure(path.join(SRC, 'mobile.ts'));
    expect(reached).not.toContain('client');
    expect(reached).not.toContain('index');
    expect(reached).toEqual([
      'config', 'errors', 'http', 'mobile', 'mobile-client',
      ...MOBILE_MODULES.map((m) => `resources/${m}`),
      'types',   // reached in SOURCE (resources import their types without `import type`); tsc elides it — dist/mobile.js never requires it
    ].sort());
  });

  it('the full entry still reaches every resource module (the comparison above is not vacuous)', () => {
    const reached = closure(path.join(SRC, 'index.ts'));
    const all = fs.readdirSync(path.join(SRC, 'resources')).filter((f) => f.endsWith('.ts')).map((f) => `resources/${f.replace(/\.ts$/, '')}`);
    expect(reached).toEqual(expect.arrayContaining(['client', ...all]));
    expect(all.length - MOBILE_MODULES.length).toBeGreaterThanOrEqual(30);   // the web-console modules the phone no longer carries
  });

  it('neither mobile source file names the full client, even in a type import', () => {
    for (const f of ['mobile.ts', 'mobile-client.ts']) {
      const code = fs.readFileSync(path.join(SRC, f), 'utf8').replace(/^\s*\/\/.*$/gm, '');
      expect(code).not.toMatch(/from\s*['"]\.\/(client|index)['"]/);
      expect(code).not.toMatch(/\b(createClient|KrishalayaClient)\b/);
    }
  });
});

describe('FOLLOW-5 S-1 · C · the package exports', () => {
  it('`./mobile` maps to dist/mobile; the root entry is unchanged', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(PKG, 'package.json'), 'utf8'));
    expect(pkg.exports['.']).toEqual({ types: './dist/index.d.ts', default: './dist/index.js' });
    expect(pkg.exports['./mobile']).toEqual({ types: './dist/mobile.d.ts', default: './dist/mobile.js' });
    expect(pkg.main).toBe('dist/index.js');
  });
});
