// apps/web-tenant/src/app/settings/page.tsx · tenant self-config console: commission rules, delivery zones,
// branding + storefront languages. Server-first, requireSession-gated; every section loads independently and
// degrades on its own (Law 12). All writes go through Server Actions → the audited, RBAC-gated API (which is the
// authority for money + privilege — Law 2/11; platform-default commission rows render read-only). Money via
// formatMoneyMinor (Law 2); all copy via i18n; noindex.
import type { Metadata } from 'next';
import Link from 'next/link';
import { requireSession } from '../../lib/session';
import { tenantClient } from '../../lib/api-client';
import { DataTable } from '../../components/DataTable';
import { getTranslator, getLang } from '../../lib/i18n';
import { getThemePreference, getSeniorMode } from '../../lib/mechanism';
import { moneyText } from '../../components/Bidi';
import { formatBps } from '../../features/settings/config';
import type { CommissionRule, DeliveryZone } from '@krishalaya/sdk-js';
import { DirArrow } from '../../components/DirArrow'; // PC-56 RTL-1b-1: the arrow flips under dir="rtl"

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslator()).t('settings.title'), robots: { index: false, follow: false } };
}

const OK = new Set(['commission', 'commission.off', 'zone', 'zone.on', 'zone.off', 'branding', 'languages']);

export default async function SettingsPage(props: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const searchParams = await props.searchParams;
  await requireSession('/settings');
  const t = await getTranslator();
  const lang = await getLang();

  let rules: CommissionRule[] = []; let zones: DeliveryZone[] = [];
  let rulesFailed = false; let zonesFailed = false;
  // (PC-56 TENANT-13d: the settings read fed only the old branding form, which moved to /settings/branding)
  const [rRes, zRes] = await Promise.allSettled([
    tenantClient().tenantConfig.commissionRules({ activeOnly: false, includePlatformDefaults: true, limit: 100 }),
    tenantClient().tenantConfig.deliveryZones({ activeOnly: false, limit: 100 }),
  ]);
  if (rRes.status === 'fulfilled') rules = rRes.value.items; else rulesFailed = true;
  if (zRes.status === 'fulfilled') zones = zRes.value.items; else zonesFailed = true;

  const okKey = searchParams.ok && OK.has(searchParams.ok) ? searchParams.ok : null;
  const errorKey = searchParams.error || null;

  const themePref = await getThemePreference();
  const seniorOn = await getSeniorMode();

  return (
    <section>
      <h1>{t.t('settings.title')}</h1>
      <p className="kv-muted">{t.t('settings.subtitle')} · <Link href="/settings/integrations">{t.t('integrations.title')} <DirArrow /></Link> · <Link href="/settings/developers/webhooks">{t.t('webhooks.title')} <DirArrow /></Link> · <Link href="/settings/senders">{t.t('senders.title')} <DirArrow /></Link></p>
      {okKey && <p className="kv-success" role="status">{t.t('settings.ok')}</p>}
      {errorKey && <p className="kv-error" role="alert">{t.t('settings.error')}: {errorKey}</p>}

      {/* ---- display preferences (DEV-19: dark mode / senior mode mechanism) ----
          No-JS form, mirrors LocaleSwitcher's own convention: posts to /api/mechanism, which sets the
          kvt_theme/kvt_senior cookies (read server-side by layout.tsx's getThemeHtmlAttrs/getSeniorMode) and
          redirects back here via the Referer header — a real page reload, not a live client-side toggle (see
          apps/web-tenant/src/app/api/mechanism/route.ts's own header comment for why). Canon shows no
          topbar/header theme-toggle affordance for the console realm (grep-verified against web-screens/ —
          0 hits for a theme-toggle control) — placed in the settings surface per this batch's own brief. */}
      <h2 className="kv-section-title">{t.t('settings.display.title')}</h2>
      <p className="kv-muted">{t.t('settings.display.help')}</p>
      <form action="/api/mechanism" method="post" className="kv-form kv-form--grid">
        <fieldset className="kv-fieldset">
          <legend>{t.t('settings.display.theme.label')}</legend>
          <label className="kv-check">
            <input type="radio" name="theme" value="light" defaultChecked={themePref === 'light'} />
            {t.t('settings.display.theme.light')}
          </label>
          <label className="kv-check">
            <input type="radio" name="theme" value="dark" defaultChecked={themePref === 'dark'} />
            {t.t('settings.display.theme.dark')}
          </label>
          <label className="kv-check">
            <input type="radio" name="theme" value="system" defaultChecked={themePref === 'system'} />
            {t.t('settings.display.theme.system')}
          </label>
        </fieldset>
        <fieldset className="kv-fieldset">
          <legend>{t.t('settings.display.senior.label')}</legend>
          <p className="kv-muted">{t.t('settings.display.senior.help')}</p>
          <label className="kv-check">
            <input type="radio" name="senior" value="on" defaultChecked={seniorOn} />
            {t.t('settings.display.senior.on')}
          </label>
          <label className="kv-check">
            <input type="radio" name="senior" value="off" defaultChecked={!seniorOn} />
            {t.t('settings.display.senior.off')}
          </label>
        </fieldset>
        <button type="submit" className="kv-btn">{t.t('settings.display.save')}</button>
      </form>

      {/* ---- commission rules ---- */}
      <h2 className="kv-section-title">{t.t('settings.commission.title')}</h2>
      <p className="kv-muted">{t.t('settings.commission.help')}</p>
      {rulesFailed ? <p className="kv-error" role="alert">{t.t('settings.loadError')}</p> : (
        <DataTable
          rows={rules}
          empty={t.t('settings.commission.empty')}
          columns={[
            { header: t.t('settings.commission.scope'), cell: (r) => <span className="kv-badge">{t.t(`settings.scope.${r.scope}`)}</span> },
            { header: t.t('settings.commission.source'), cell: (r) => r.source ? t.t(`settings.source.${r.source}`) : t.t('settings.commission.anySource') },
            { header: t.t('settings.commission.rate'), cell: (r) => formatBps(r.rateBps) },
            { header: t.t('settings.commission.platformShare'), cell: (r) => formatBps(r.platformShareBps) },
            { header: t.t('settings.commission.fixed'), cell: (r) => moneyText(r.fixedMinor, 'INR', lang) },
            { header: t.t('settings.commission.chargedTo'), cell: (r) => t.t(`settings.chargedTo.${r.chargedTo}`) },
            { header: t.t('settings.status'), cell: (r) => r.isActive ? t.t('settings.active') : t.t('settings.inactive') },
            { header: '', cell: (r) => (r.scope === 'tenant' && r.isActive)
              ? <Link href={`/money/commission/act?act=deactivate&id=${r.id}`} className="kv-btn--link">{t.t('settings.commission.deactivate')}</Link>
              : <span className="kv-muted">{r.scope === 'platform' ? t.t('settings.commission.inherited') : t.t('common.dash')}</span> },
          ]}
        />
      )}
      <p className="kv-card">{t.t('settings.commission.moved')} <Link href="/money/commission" className="kv-btn kv-btn--primary">{t.t('settings.commission.open')}</Link></p>

      {/* ---- delivery zones ---- */}
      <h2 className="kv-section-title">{t.t('settings.zone.title')}</h2>
      <p className="kv-muted">{t.t('settings.zone.help')}</p>
      {zonesFailed ? <p className="kv-error" role="alert">{t.t('settings.loadError')}</p> : (
        <DataTable
          rows={zones}
          empty={t.t('settings.zone.empty')}
          columns={[
            { header: t.t('settings.zone.name'), cell: (z) => z.defaultName },
            { header: t.t('settings.zone.pincodes'), cell: (z) => z.pincodes.length ? `${z.pincodes.length}` : t.t('common.dash') },
            { header: t.t('settings.zone.regions'), cell: (z) => z.regionIds.length ? `${z.regionIds.length}` : t.t('common.dash') },
            { header: t.t('settings.status'), cell: (z) => z.isActive ? t.t('settings.active') : t.t('settings.inactive') },
            { header: '', cell: (z) => <Link href={`/ops/logistics/zones/act?act=${z.isActive ? 'deactivate' : 'activate'}&id=${z.id}`} className="kv-btn--link">{z.isActive ? t.t('settings.zone.disable') : t.t('settings.zone.enable')}</Link> },
          ]}
        />
      )}
      <p className="kv-card">{t.t('settings.zone.moved')} <Link href="/ops/logistics/zones" className="kv-btn kv-btn--primary">{t.t('settings.zone.open')}</Link></p>

      {/* ---- branding (PC-56 TENANT-13d) ----
          The four `branding.*` settings this form wrote were read by nothing (F-13) and are deprecated by 0194; their values were copied
          into the draft brand. The brand — name, short name, logo UPLOAD, four colours under the contrast law, publish with a second
          administrator, history — lives at /settings/branding (W191), and domains at /settings/branding/domains (W192). */}
      <h2 className="kv-section-title">{t.t('settings.branding.title')}</h2>
      <div className="kv-card">
        <p>{t.t('settings.branding.moved')}</p>
        <p><Link href="/settings/branding" className="kv-btn kv-btn--primary">{t.t('settings.branding.open')}</Link>{' · '}
          <Link href="/settings/branding/domains" className="kv-btn--link">{t.t('settings.branding.domains')}</Link></p>
      </div>

      {/* ---- languages + organisation settings + desks (PC-56 TENANT-13b) ----
          The languages panel moved to /settings/org: it writes tenant_languages, the store every consumer reads (F-14) — the old
          form here wrote two settings nothing read. The typed registry (W186) and desks (W185) live on their canon routes. */}
      <h2 className="kv-section-title">{t.t('settings.languages.title')}</h2>
      <p className="kv-muted">{t.t('settings.moved.languages')} <Link href="/settings/org#languages">{t.t('os.title')} <DirArrow /></Link></p>
      <p className="kv-muted">{t.t('settings.moved.org')} <Link href="/settings/org">{t.t('os.title')} <DirArrow /></Link> · <Link href="/settings/team/desks">{t.t('dk.title')} <DirArrow /></Link></p>
    </section>
  );
}
