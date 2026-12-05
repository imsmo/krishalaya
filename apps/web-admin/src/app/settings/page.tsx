// apps/web-admin/src/app/settings/page.tsx · W103 (PC-56 ADMIN-11).
//
// **THE REGISTRY NO SURFACE COULD REACH.** `setting_definitions` has carried a `scope` column with a 'platform' value
// since migration 0002, and nothing in the monorepo could read those rows: the only listing query filters
// `WHERE d.scope = 'tenant'`, the tenant write path refuses a non-tenant scope by design, and there was no admin module,
// no console route and no `settings.read` permission anywhere.
//
// TWO THINGS THIS PAGE SHOWS THAT THE SCHEMA COULD NOT EXPRESS BEFORE 0121:
//   • **the shipped default and the set value, apart.** One column meant "48 because we ship 48" and "48 because
//     somebody chose it in July" were the same fact, and only the second survived a change.
//   • **the risk class.** `scope` says who may override a key; it does not say whether changing it moves money.
//     `order.auto_confirm_hours` and `payments.payout_hold_hours` are both tenant-scoped and only one of them does.
import type { Metadata } from 'next';
import Link from 'next/link';
import { requireAdmin } from '../../lib/admin-auth';
import { adminGet, AdminApiError } from '../../lib/admin-client';
import { getTranslator } from '../../lib/i18n';
import { defineSettingAction } from './actions';
import { Button, Callout, Chip, EmptyState, StatusPill } from '@krishalaya/ui';
import {
  effectiveValue, overridesKey, provenanceTone, provenanceKey, riskTone, riskKey, type SettingRow,
} from '../../features/settings/setting';

export const dynamic = 'force-dynamic';

export function generateMetadata(): Metadata {
  return { title: getTranslator().t('st11.title'), robots: { index: false, follow: false } };
}

interface Meta { nextCursor: string | null; dryRunNote: string; impactSimulationOwner: string }

const show = (v: unknown) => (typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v));

const GROUPS = ['order.', 'listing.', 'payments.', 'security.', 'notification.'] as const;

export default async function SettingsPage(
  props: {
    searchParams: Promise<{ prefix?: string; riskClass?: string; cursor?: string; ok?: string; error?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  await requireAdmin();
  const t = getTranslator();
  const prefix = (searchParams.prefix ?? '').trim() || undefined;
  const riskClass = ['ordinary', 'money_path', 'security'].includes(searchParams.riskClass ?? '')
    ? searchParams.riskClass : undefined;

  let rows: SettingRow[] = []; let meta: Meta | undefined; let notice: string | undefined;
  try {
    const q = new URLSearchParams();
    if (prefix) q.set('prefix', prefix);
    if (riskClass) q.set('riskClass', riskClass);
    if (searchParams.cursor) q.set('cursor', searchParams.cursor);
    const res = await adminGet<SettingRow[]>(`settings?${q.toString()}`);
    rows = res.data ?? []; meta = res.meta as unknown as Meta;
  } catch (e) {
    notice = e instanceof AdminApiError && e.status === 403 ? 'st11.restricted.settings' : 'st11.error.settings';
  }

  return (
    <main className="kv-page">
      <nav className="kv-breadcrumb" aria-label={t.t('nav.breadcrumb')}>
        <Link href="/dashboard">{t.t('nav.dashboard')}</Link> <span aria-hidden="true">/</span>{' '}
        <span>{t.t('st11.title')}</span>
      </nav>

      <header className="kv-page__head">
        <h1>{t.t('st11.title')}</h1>
        <p className="kv-page__sub">{t.t('st11.sub')}</p>
      </header>

      {notice ? <Callout tone="danger" live="assertive">{t.t(notice)}</Callout> : null}
      {searchParams.ok ? <Callout tone="success" live="polite">{t.t(`st11.ok.${searchParams.ok}`)}</Callout> : null}
      {searchParams.error ? <Callout tone="danger" live="assertive">{t.t(`st11.err.${searchParams.error}`)}</Callout> : null}

      {/* THE TWO RULES THAT GOVERN EVERY ROW BELOW. */}
      <Callout tone="info">{t.t('st11.insertNotMigration')}</Callout>
      <Callout tone="warning">{t.t('st11.checkerRule')}</Callout>

      <nav className="kv-filters" aria-label={t.t('st11.filterGroup')}>
        <Chip as={Link} href="/settings" active={!prefix && !riskClass}>{t.t('common.all')}</Chip>
        {GROUPS.map((g) => (
          <Chip as={Link} key={g} href={`/settings?prefix=${encodeURIComponent(g)}`} active={prefix === g}>{g}*</Chip>
        ))}
        <Chip as={Link} href="/settings?riskClass=money_path" active={riskClass === 'money_path'}>
          {t.t('st11.risk.money_path')}
        </Chip>
        <Chip as={Link} href="/settings?riskClass=security" active={riskClass === 'security'}>
          {t.t('st11.risk.security')}
        </Chip>
      </nav>

      {rows.length === 0 && !notice ? (
        <EmptyState title={t.t('st11.empty.title')} body={t.t('st11.empty.body')} />
      ) : (
        <table className="kv-table">
          <caption className="kv-table__caption">{t.t('st11.caption')}</caption>
          <thead>
            <tr>
              <th scope="col">{t.t('st11.col.key')}</th>
              <th scope="col">{t.t('st11.col.type')}</th>
              <th scope="col">{t.t('st11.col.serving')}</th>
              <th scope="col">{t.t('st11.col.shipped')}</th>
              <th scope="col">{t.t('st11.col.overrides')}</th>
              <th scope="col">{t.t('st11.col.risk')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <td>
                  <Link href={`/settings/${encodeURIComponent(r.key)}`} className="kv-mono">{r.key}</Link>
                  {r.lockNote ? <><br /><small>{r.lockNote}</small></> : null}
                </td>
                <td>{r.valueType}</td>
                <td>
                  {show(effectiveValue(r))}
                  {/* WHERE THIS VALUE CAME FROM. Three states, because a set value that equals the shipped default is
                      still a decision somebody made, and flattening it would erase that a person looked at this key. */}
                  <br /><StatusPill tone={provenanceTone(r)} label={t.t(provenanceKey(r))} />
                </td>
                <td>{show(r.defaultValue)}</td>
                <td>{t.t(overridesKey(r), { n: String(r.overrideCount) })}</td>
                <td><StatusPill tone={riskTone(r.riskClass)} label={t.t(riskKey(r.riskClass))} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {meta?.nextCursor ? (
        <nav className="kv-pager" aria-label={t.t('common.pagination')}>
          <Button as={Link} href={`/settings?${prefix ? `prefix=${encodeURIComponent(prefix)}&` : ''}cursor=${encodeURIComponent(meta.nextCursor)}`}>
            {t.t('common.next')}
          </Button>
        </nav>
      ) : null}

      {/* DEFINE A NEW SETTING — the INSERT that replaces a migration. */}
      <section className="kv-panel" aria-labelledby="st11-define">
        <h2 id="st11-define" className="kv-panel__title">{t.t('st11.define.title')}</h2>
        <Callout tone="info">{t.t('st11.define.note')}</Callout>
        <form action={defineSettingAction}>
          <div className="kv-field">
            <label className="kv-field__label" htmlFor="st11-key">{t.t('st11.col.key')}</label>
            <input className="kv-input" id="st11-key" name="key" required maxLength={80}
              pattern="[a-z][a-z0-9_]*(\.[a-z0-9_]+)+" aria-describedby="st11-key-help" />
            <p className="kv-field__help" id="st11-key-help">{t.t('st11.define.keyHelp')}</p>
          </div>
          <div className="kv-field">
            <label className="kv-field__label" htmlFor="st11-type">{t.t('st11.col.type')}</label>
            <select className="kv-input" id="st11-type" name="valueType" defaultValue="int">
              {['string', 'int', 'decimal', 'bool', 'json'].map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          </div>
          <div className="kv-field">
            <label className="kv-field__label" htmlFor="st11-default">{t.t('st11.col.shipped')}</label>
            <input className="kv-input" id="st11-default" name="defaultValue" required />
            <p className="kv-field__help">{t.t('st11.define.defaultHelp')}</p>
          </div>
          <div className="kv-field">
            <label className="kv-field__label" htmlFor="st11-scope">{t.t('st11.define.scope')}</label>
            <select className="kv-input" id="st11-scope" name="scope" defaultValue="tenant">
              <option value="tenant">{t.t('st11.define.scopeTenant')}</option>
              <option value="platform">{t.t('st11.define.scopePlatform')}</option>
            </select>
          </div>
          <div className="kv-field">
            <label className="kv-field__label" htmlFor="st11-risk">{t.t('st11.col.risk')}</label>
            <select className="kv-input" id="st11-risk" name="riskClass" defaultValue="ordinary">
              <option value="ordinary">{t.t('st11.risk.ordinary')}</option>
              <option value="money_path">{t.t('st11.define.riskMoneyPath')}</option>
              <option value="security">{t.t('st11.define.riskSecurity')}</option>
            </select>
            <p className="kv-field__help">{t.t('st11.define.riskHelp')}</p>
          </div>
          <div className="kv-field">
            <label className="kv-field__label" htmlFor="st11-desc">{t.t('st11.define.description')}</label>
            <input className="kv-input" id="st11-desc" name="description" maxLength={2000} />
          </div>
          <div className="kv-field">
            <label className="kv-field__label" htmlFor="st11-reason">{t.t('st11.col.reason')}</label>
            <input className="kv-input" id="st11-reason" name="reason" required minLength={20} maxLength={2000} />
            <p className="kv-field__help">{t.t('st11.reasonHelp')}</p>
          </div>
          <Button type="submit">{t.t('st11.define.submit')}</Button>
        </form>
      </section>

      {meta ? <Callout tone="info"><small>{meta.dryRunNote} ({meta.impactSimulationOwner})</small></Callout> : null}
    </main>
  );
}
