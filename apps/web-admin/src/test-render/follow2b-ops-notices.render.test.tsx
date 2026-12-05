// apps/web-admin/src/test-render/follow2b-ops-notices.render.test.tsx · PC-56 FOLLOW-2b — the ops-notices table renders every open
// notice with its kind, whose it is ("Platform" for a tenant-less notice), its PII-free summary, its age and an acknowledge form that
// requires a reason. Rendered with the REAL catalogue (i18n/en.ts) through the shared Translator.
import { renderToStaticMarkup } from 'react-dom/server';
import { Translator } from '@krishalaya/i18n';
import { en } from '../i18n/en';
import { OpsNoticesTable } from '../components/OpsNoticesTable';
import type { OpsNotice } from '../features/ops-notices/ops-notices';

const tr = new Translator('en').register('en', en);
const t = (k: string, v?: Record<string, string | number>) => tr.t(k, v);

const platform: OpsNotice = { id: 'n-plat', kind: 'sms_budget_100', scope: 'platform', tenantId: null, organisation: null, refId: 'r1',
  summary: { day: '2026-12-05', spentPaise: 100000, capPaise: 100000, thresholdPct: 100 }, createdAt: '2026-12-05T04:00:00.000Z', ageSeconds: 3 * 3600 };
const dispute: OpsNotice = { id: 'n-disp', kind: 'order_dispute_unpausable', scope: 'platform', tenantId: null, organisation: null, refId: 'r2',
  summary: { orderId: 'o-1', disputeId: 'd-1', orderStatus: 'delivered' }, createdAt: '2026-12-02T04:00:00.000Z', ageSeconds: 3 * 86400 };
const tenantN: OpsNotice = { id: 'n-ten', kind: 'setup_call_requested', scope: 'tenant', tenantId: 't-1', organisation: 'Sabarkantha FPO', refId: 'r3',
  summary: { language: 'gu', phoneMasked: '••••1234' }, createdAt: '2026-12-05T06:50:00.000Z', ageSeconds: 600 };

describe('FOLLOW-2b · OpsNoticesTable', () => {
  const html = renderToStaticMarkup(<OpsNoticesTable notices={[platform, dispute, tenantN]} t={t} ackAction="/ops/notices" />);

  it('one row per notice, platform notices marked as the platform\'s', () => {
    expect(html.match(/<tr data-notice-id=/g)).toHaveLength(3);
    expect(html).toContain('data-notice-id="n-plat" data-scope="platform"');
    expect(html).toContain('data-notice-id="n-ten" data-scope="tenant"');
    expect(html).toContain('<strong>Platform</strong>');
    expect(html).toContain('Sabarkantha FPO');
  });

  it('kinds, summaries and ages print from the catalogue — no raw key, no brace', () => {
    expect(html).toContain('SMS budget used up');
    expect(html).toContain('Dispute on an order that could not be paused');
    expect(html).toContain('Setup call requested');
    expect(html).toContain('Spent (paise)');
    expect(html).toContain('<dd class="kv-mono">delivered</dd>');
    expect(html).toContain('3 h');
    expect(html).toContain('3 days');
    expect(html).toContain('10 min');
    expect(html).not.toMatch(/opsn\./);
    expect(html).not.toMatch(/\{n\}/);
  });

  it('each row acknowledges ITS notice, with a required reason', () => {
    for (const id of ['n-plat', 'n-disp', 'n-ten']) expect(html).toContain(`<input type="hidden" name="id" value="${id}"/>`);
    expect(html.match(/<input name="reason" required="" minLength="3" maxLength="300"/g)).toHaveLength(3);
    expect(html.match(/<button type="submit" class="kv-button">Acknowledge<\/button>/g)).toHaveLength(3);
  });

  it('no notices → an honest empty state, no table', () => {
    const empty = renderToStaticMarkup(<OpsNoticesTable notices={[]} t={t} ackAction="/ops/notices" />);
    expect(empty).toContain('No open notices.');
    expect(empty).not.toContain('<table');
  });

  it('an unknown kind prints its code rather than a missing label', () => {
    const odd = renderToStaticMarkup(<OpsNoticesTable notices={[{ ...platform, id: 'x', kind: 'future_kind' }]} t={t} ackAction="/ops/notices" />);
    expect(odd).toContain('<span class="kv-mono">future_kind</span>');
  });
});
