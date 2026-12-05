// apps/web-storefront/src/app/layout.tsx · root layout. Sets the document language + direction from the active
// locale (kv_lang cookie → Accept-Language), applies the design-token font/colors via globals.css. Server component.
// PC-56 STORE-1b · C1 (survey F-6): the root no longer renders a header or footer — the PLATFORM's own pages get SiteHeader/SiteFooter
// from `app/(platform)/layout.tsx`, a TENANT store gets its own TenantHeader/TenantFooter from `app/[tenantSlug]/layout.tsx`. So the
// platform's name never sits above a white-label store. The default metadata is keyed (F-16: no English literal) and names the platform
// store from packages/tokens (founder D2).
import type { Metadata } from 'next';
import '../styles/globals.css';
import { env } from '../lib/env';
import { getLanguageDef, getTranslator } from '../lib/i18n';
import { getThemeHtmlAttrs, getSeniorMode, getContrastMode, getCalmMotion } from '../lib/mechanism';
import { PLATFORM_BRAND } from '../features/branding/brand-theme';
import { PLATFORM_BRAND_COLOURS } from '@krishalaya/tokens';
import { PREVIEW_LANGUAGES } from '@krishalaya/i18n';
import { en } from '../i18n/en';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  const store = PLATFORM_BRAND.platformStoreName;
  return {
    // Absolute base for canonical/OpenGraph URLs (the per-page metadata uses relative paths) when the site origin
    // is configured; left unset (relative) otherwise.
    metadataBase: env.siteUrl ? new URL(env.siteUrl) : undefined,
    title: { default: t.t('meta.platformTitle', { store }), template: `%s · ${store}` },
    description: t.t('meta.platformDescription', { platform: t.t('brand.platform') }),
    robots: { index: true, follow: true },
    // PC-24c: installability (manifest served by app/manifest.ts; iOS uses the apple-touch icon).
    icons: { icon: [{ url: '/favicon.svg', type: 'image/svg+xml' }, { url: '/icon-192.png', sizes: '192x192' }], apple: '/apple-touch-icon.png' },
    // PC-56 STORE-6a · D6: the manifest is CONFIG metadata (it was the `app/manifest.ts` file convention, which overrides every layout — a path
    // store linked the platform's manifest); an organisation's layout now replaces it with its own (app/(platform)/manifest.webmanifest/route.ts).
    manifest: '/manifest.webmanifest',
    // PC-56 TENANT-13d: the platform's own name from PLATFORM_BRAND (never a literal); a tenant's routes override all of this from their
    // published brand ([tenantSlug]/layout.tsx — title, manifest, icon, theme colour).
    appleWebApp: { capable: true, statusBarStyle: 'default', title: env.appName },
  };
}

// PC-56 STORE-6a (survey F-16): the platform's theme colour is the token (`#1e6f3f`, the manifest's) — it was a second green literal.
export const viewport = { themeColor: PLATFORM_BRAND_COLOURS.primary };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const lang = await getLanguageDef();
  const t = await getTranslator();
  // DEV-19: theme + senior-mode attrs, resolved server-side from cookies (see lib/mechanism.ts) — same
  // SSR-safe, zero-client-JS convention as web-tenant's own wiring. Density (DELTA-001) deliberately NOT
  // applied here — see lib/mechanism.ts's own header comment (storefront is not an ops/B2B console realm).
  const themeAttrs = await getThemeHtmlAttrs();
  const senior = await getSeniorMode();
  // PC-56 STORE-5a · D4: High contrast and Calm motion per device — one attribute each, so the modes STACK (senior + contrast + motion)
  const contrast = await getContrastMode();
  const calm = await getCalmMotion();
  // PC-56 RTL-1c (founder Q1 "Draft all, opt-in only"): while a PREVIEW language (Arabic — a machine draft nobody has reviewed) is the chosen
  // language, every page says so, in that language AND in English (canon lang-ar/W128 `.md-banner-ar`) — above both chromes (the platform's and
  // a store's) and the session-free shell. Under en/hi/gu nothing is drawn. The English line reads the en catalogue directly.
  const draftBanner = PREVIEW_LANGUAGES.includes(lang.code) ? (
    <div className="kv-md-banner" role="note" data-kv-md-banner={lang.code}>
      <p lang={lang.code} dir={lang.dir}>{t.t('rtl.draftBanner')}</p>
      <p lang="en" dir="ltr">{en['rtl.draftBanner']}</p>
    </div>
  ) : null;
  return (
    <html lang={lang.code} dir={lang.dir} data-theme={themeAttrs['data-theme']} className={themeAttrs.className} data-senior={senior ? 'true' : undefined}
      data-contrast={contrast ? 'true' : undefined} data-motion={calm ? 'calm' : undefined}>
      <body>
        <a href="#main" className="kv-skip">{t.t('common.skipToContent')}</a>
        {draftBanner}
        {children}
        {/* PC-24c: register the conservative offline shell (never caches authed/API responses).
            Progressive enhancement: no SW support (or JS off) → the site works exactly as before.
            PC-56 HOTFIX-8 · D1 (b): the worker is the ROUTE app/sw.js/route.ts (versioned by the build, `Cache-Control: no-cache`), and the
            registration says `updateViaCache: 'none'` — the browser never answers its update check from the HTTP cache.
            PC-56 STORE-6a · D4 (survey F-11): a failed registration is no longer swallowed silently — one console warning (no metric, no
            beacon), and the page keeps working without a worker (Law 12). */}
        <script
          dangerouslySetInnerHTML={{
            __html: "if('serviceWorker' in navigator){window.addEventListener('load',function(){navigator.serviceWorker.register('/sw.js',{updateViaCache:'none'}).catch(function(e){if(window.console&&console.warn)console.warn('[kv-sw] the offline worker could not be registered — the site works without it:',e&&e.message)})})}",
          }}
        />
      </body>
    </html>
  );
}
