// PC-56 FOLLOW-5 S-1 (BUNDLE-1c) · apps/mobile imports NO full-client entry of @krishalaya/sdk-js.
// Metro does not tree-shake: one runtime import of the package ROOT would bundle client.js and all ~70 resource modules again
// (the web consoles' too). So every module specifier in the app that names the SDK must be exactly `@krishalaya/sdk-js/mobile`,
// the app builds its client with `createMobileClient`, and the resolved mobile entry's require graph holds no client.js/index.js.
// Static: reads files, resolves one module path, runs nothing else.
import * as fs from 'fs';
import * as path from 'path';

const APP = path.resolve(__dirname, '../../..');           // apps/mobile
const SKIP = new Set(['node_modules', '.expo', 'dist', 'build', 'android', 'ios', 'coverage']);
const CODE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (CODE.test(e.name)) out.push(p);
  }
  return out;
}

/** Every module specifier in a file that names the SDK: import/export … from, bare import, require(), import(), jest.mock(). */
function sdkSpecifiers(src: string): string[] {
  const out: string[] = [];
  const re = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|\bjest\.(?:mock|requireActual|doMock|unmock)\s*\(\s*)(['"`])(@krishalaya\/sdk-js[^'"`]*)\1/g;
  for (const m of src.matchAll(re)) out.push(m[2]);
  return out;
}

describe('FOLLOW-5 S-1 · apps/mobile uses only the SDK mobile entry', () => {
  // this spec's own fixtures (the forms below) name the root on purpose; every other file in the app is scanned
  const files = walk(APP).filter((f) => path.basename(f) !== 'follow5-mobile-sdk-entry.spec.ts');

  it('every SDK module specifier in apps/mobile is exactly @krishalaya/sdk-js/mobile (no root, no other subpath)', () => {
    const offenders: string[] = [];
    let count = 0;
    const users = new Set<string>();
    for (const f of files) {
      for (const s of sdkSpecifiers(fs.readFileSync(f, 'utf8'))) {
        count++;
        users.add(f);
        if (s !== '@krishalaya/sdk-js/mobile') offenders.push(`${path.relative(APP, f)}: ${s}`);
      }
    }
    expect(offenders).toEqual([]);
    // the scan really scans: ~350 files import the SDK today (types and SdkError mostly); a broken walker can't pass
    expect(users.size).toBeGreaterThan(300);
    expect(count).toBeGreaterThan(users.size);
  });

  it('the scanner sees every form a full-client import could take', () => {
    const forms = [
      `import { createClient } from '@krishalaya/sdk-js';`,
      `import type { Order } from "@krishalaya/sdk-js";`,
      `export { SdkError } from '@krishalaya/sdk-js';`,
      `import '@krishalaya/sdk-js';`,
      `const s = require('@krishalaya/sdk-js');`,
      `type T = import('@krishalaya/sdk-js').Order;`,
      `jest.mock('@krishalaya/sdk-js', () => ({}));`,
      `import { x } from '@krishalaya/sdk-js/dist/client';`,
    ];
    for (const f of forms) expect(sdkSpecifiers(f).filter((s) => s !== '@krishalaya/sdk-js/mobile')).toHaveLength(1);
    expect(sdkSpecifiers(`import { SdkError } from '@krishalaya/sdk-js/mobile';`)).toEqual(['@krishalaya/sdk-js/mobile']);
  });

  it('the app builds its clients with createMobileClient, typed MobileClient — never createClient / KrishalayaClient', () => {
    const client = fs.readFileSync(path.join(APP, 'src/core/api/client.ts'), 'utf8');
    const code = client.replace(/^\s*\/\/.*$/gm, '');
    expect(code).toMatch(/import \{ createMobileClient, MobileClient \} from '@krishalaya\/sdk-js\/mobile';/);
    expect(code.match(/createMobileClient\(\{/g)).toHaveLength(2);            // apiClient() and anonClient()
    expect(code).toMatch(/export function apiClient\(\): MobileClient \{/);
    expect(code).toMatch(/export function anonClient\(\): MobileClient \{/);
    for (const f of files) {
      const src = fs.readFileSync(f, 'utf8').replace(/^\s*\/\/.*$/gm, '');
      expect(`${path.relative(APP, f)}: ${/\b(createClient|KrishalayaClient)\b/.test(src)}`).toBe(`${path.relative(APP, f)}: false`);
    }
  });

  it('the mobile entry resolves to the SDK build, and its require graph holds no client.js / index.js', () => {
    const entry = require.resolve('@krishalaya/sdk-js/mobile', { paths: [APP] });
    expect(entry.replace(/\\/g, '/')).toMatch(/packages\/sdk-js\/dist\/mobile\.js$/);
    const seen = new Set<string>();
    const stack = [entry];
    while (stack.length) {
      const f = stack.pop()!;
      if (seen.has(f)) continue;
      seen.add(f);
      for (const m of fs.readFileSync(f, 'utf8').matchAll(/require\("(\.[^"]+)"\)/g)) {
        const p = path.resolve(path.dirname(f), m[1]);
        stack.push(p.endsWith('.js') ? p : `${p}.js`);
      }
    }
    const names = [...seen].map((f) => path.relative(path.dirname(entry), f).replace(/\\/g, '/'));
    expect(names).not.toContain('client.js');
    expect(names).not.toContain('index.js');
    for (const webOnly of ['cms', 'branding', 'domains', 'webhooks', 'api-keys', 'insights', 'logistics-ops', 'gov', 'partner', 'partner-api',
      'fintech', 'storefront', 'twin', 'land', 'warehousing', 'returns', 'bulk-imports', 'exports-plane', 'onboarding-governance']) {
      expect(names).not.toContain(`resources/${webOnly}.js`);
    }
    expect(names).toContain('mobile-client.js');
    expect(names.filter((n) => n.startsWith('resources/'))).toHaveLength(32);
  });
});
