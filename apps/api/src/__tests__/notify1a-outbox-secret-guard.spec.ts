// apps/api/src/__tests__/notify1a-outbox-secret-guard.spec.ts · PC-56 NOTIFY-1a (survey N1-B6) — NO SECRET RIDES THE OUTBOX.
//
// The delivery code sat in plaintext in `outbox_events.payload` from 0007 to 0251 because nothing looked. This guard looks: it parses every
// TypeScript source of the three processes that write the outbox (api, admin-api, worker) and, for every payload OBJECT LITERAL that reaches
// the outbox —
//   (a) the payload of an `<x>.outbox.write(tx, { …, payload: { … } })` call, and
//   (b) the payload of a domain event pushed as `{ type: …, payload: { … } }` (every module's `flush()` writes those to the outbox) —
// it fails on a key named like a secret (a word otp · pin · password · secret · token, or exactly `code`) unless the key is listed in
// ALLOWED below WITH THE REASON it is not a secret. Spreads (`...e.payload`) are not followed: their literal is scanned where it is written.
// POSITIVE CONTROL FIRST: a fake emitter carrying `otp` must be caught, or the guard is proving nothing.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';
import { isSecretShapedKey } from '../modules/communication/domain/payload-allow-list';

const APPS = path.join(__dirname, '..', '..', '..');
const ROOTS = ['api/src', 'admin-api/src', 'worker/src'].map((r) => path.join(APPS, r));

/** `<file relative to apps/>#<key>` → why this key is not a secret. Keep it short and true. */
const ALLOWED: Record<string, string> = {
  'api/src/core/exports-plane/domain/export-job.entity.ts#code': 'the export failure reason code (e.g. too_many_attempts), a vocabulary word',
  'api/src/modules/ai-governance/domain/ai-model.entity.ts#code': 'the AI model\'s registry code (its name in the model catalogue)',
  'api/src/modules/ambassadors/domain/referral.entity.ts#code': 'the referral code an ambassador hands out publicly — a shareable handle, not a credential',
  'api/src/modules/dairy/domain/mcc-centre.entity.ts#code': 'the milk collection centre\'s code (its public short name)',
  'api/src/modules/memberships/services/membership-tier.service.ts#code': 'the membership tier code (catalogue vocabulary)',
  'api/src/modules/payments/domain/payment.entity.ts#code': 'the gateway\'s payment FAILURE code (e.g. BAD_REQUEST_ERROR), not a credential',
  'api/src/modules/tenancy/services/plan.service.ts#code': 'the SaaS plan code (catalogue vocabulary)',
  'api/src/modules/traceability/domain/trace-lot.entity.ts#qrToken': 'the PUBLIC scan token printed on the lot\'s QR label (0013/0028: "public scan token") — published by design',
};

interface Hit { file: string; line: number; key: string; via: 'outbox.write' | 'domain-event' }

function sourceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!['__tests__', 'node_modules', 'test', 'dist'].includes(e.name)) out.push(...sourceFiles(p)); }
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.spec.ts') && !e.name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

const propName = (n: ts.PropertyName | undefined): string | null =>
  !n ? null : ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNumericLiteral(n) ? n.text : null;

/** Every key written in an object literal, recursively (a nested `{ meta: { token } }` is still in the outbox). */
function keysOf(obj: ts.ObjectLiteralExpression, out: Array<{ key: string; node: ts.Node }>): void {
  for (const p of obj.properties) {
    if (ts.isPropertyAssignment(p)) {
      const k = propName(p.name); if (k) out.push({ key: k, node: p });
      if (ts.isObjectLiteralExpression(p.initializer)) keysOf(p.initializer, out);
    } else if (ts.isShorthandPropertyAssignment(p)) out.push({ key: p.name.text, node: p });
  }
}
const payloadOf = (obj: ts.ObjectLiteralExpression): ts.ObjectLiteralExpression | null => {
  for (const p of obj.properties) {
    if (ts.isPropertyAssignment(p) && propName(p.name) === 'payload' && ts.isObjectLiteralExpression(p.initializer)) return p.initializer;
  }
  return null;
};
const hasKey = (obj: ts.ObjectLiteralExpression, k: string) => obj.properties.some((p) => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && propName(p.name) === k);

/** Scan one source text. Exported shape for the positive control. */
export function scan(fileName: string, text: string): Hit[] {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const hits: Hit[] = [];
  const collect = (payload: ts.ObjectLiteralExpression, via: Hit['via']) => {
    const keys: Array<{ key: string; node: ts.Node }> = [];
    keysOf(payload, keys);
    for (const k of keys) if (isSecretShapedKey(k.key)) hits.push({ file: fileName, line: sf.getLineAndCharacterOfPosition(k.node.getStart()).line + 1, key: k.key, via });
  };
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'write'
        && /(^|\.)outbox$/i.test(n.expression.expression.getText(sf))) {
      for (const a of n.arguments) if (ts.isObjectLiteralExpression(a)) { const p = payloadOf(a); if (p) collect(p, 'outbox.write'); }
    } else if (ts.isObjectLiteralExpression(n) && hasKey(n, 'type') && hasKey(n, 'payload')) {
      const p = payloadOf(n); if (p) collect(p, 'domain-event');
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return hits;
}

describe('NOTIFY-1a · no secret-shaped key in any outbox payload literal', () => {
  it('POSITIVE CONTROL: a fake emitter with `otp` (and a nested token, and a domain event with a pin) is caught', () => {
    const fake = `
      class X { async go(tx) {
        await this.outbox.write(tx, { tenantId: 't', aggregateType: 'shipment', aggregateId: 'a', eventType: 'x.y', payload: { v: 1, shipmentId: 'a', otp: code } });
        await this.outbox.write(tx, { eventType: 'x.z', payload: { v: 1, meta: { resetToken: t } } });
        this.events.push({ type: 'x.w', payload: { orderId: 'o', pin } });
        await this.outbox.write(tx, { eventType: 'x.ok', payload: { v: 1, reasonCode: 'r', countryCode: 'IN', orderId: 'o' } });
      } }`;
    const hits = scan('fake.ts', fake);
    expect(hits.map((h) => `${h.via}:${h.key}`)).toEqual(['outbox.write:otp', 'outbox.write:resetToken', 'domain-event:pin']);
  });

  it('the shapes the scanner treats as NOT secret are the reference vocabulary (reasonCode, currencyCode, eventCode …)', () => {
    for (const k of ['reasonCode', 'currencyCode', 'countryCode', 'eventCode', 'languageCode', 'orderId', 'tokenHash']) {
      // tokenHash IS secret-shaped by word — listed here to pin the rule: a hash of a token is still named like a token and needs a reason
      expect(isSecretShapedKey(k)).toBe(k === 'tokenHash');
    }
    expect(isSecretShapedKey('otp')).toBe(true);
    expect(isSecretShapedKey('code')).toBe(true);
    expect(isSecretShapedKey('deliveryOtp')).toBe(true);
  });

  it('every outbox emitter in api / admin-api / worker carries no unexplained secret-shaped key', () => {
    const files = ROOTS.flatMap(sourceFiles);
    expect(files.length).toBeGreaterThan(500);   // the scan really ran over the code base
    const hits = files.flatMap((f) => scan(path.relative(APPS, f), fs.readFileSync(f, 'utf8')));
    const unexplained = hits.filter((h) => !ALLOWED[`${h.file}#${h.key}`]).map((h) => `${h.file}:${h.line} ${h.via} key "${h.key}"`);
    expect(unexplained).toEqual([]);
    // a stale allow-list entry (the emitter no longer writes the key) fails too: every reason must still describe real code
    const live = new Set(hits.map((h) => `${h.file}#${h.key}`));
    expect(Object.keys(ALLOWED).filter((k) => !live.has(k))).toEqual([]);
  });

  it('the delivery and pickup code events carry no code (the 1a defect)', () => {
    const svc = fs.readFileSync(path.join(APPS, 'api/src/modules/logistics/services/shipment.service.ts'), 'utf8');
    expect(scan('shipment.service.ts', svc)).toEqual([]);
    expect(svc).not.toMatch(/otp:\s*code/);
  });
});
