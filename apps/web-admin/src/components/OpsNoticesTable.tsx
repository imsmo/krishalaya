// apps/web-admin/src/components/OpsNoticesTable.tsx · PC-56 FOLLOW-2b — the open ops notices, one row each: kind, whose ("Platform" when
// no tenant), the PII-free summary, the age, and an acknowledge form (a reason is required; admin-api audits it and asks for step-up).
// Presentational only: the translator and the server action come in as props, so it renders under react-dom/server in a test.
import type { ReactNode } from 'react';
import { ageParts, kindKey, ownerLabel, summaryLines, type OpsNotice } from '../features/ops-notices/ops-notices';

type T = (key: string, vars?: Record<string, string | number>) => string;

export function OpsNoticesTable(props: { notices: readonly OpsNotice[]; t: T; ackAction: unknown; canAck?: boolean }): ReactNode {
  const { notices, t } = props;
  if (notices.length === 0) return <p className="kv-empty" role="status">{t('opsn.empty')}</p>;
  return (
    <table className="kv-table">
      <caption className="kv-table__caption">{t('opsn.caption')}</caption>
      <thead><tr>
        <th scope="col">{t('opsn.col.kind')}</th><th scope="col">{t('opsn.col.owner')}</th>
        <th scope="col">{t('opsn.col.summary')}</th><th scope="col">{t('opsn.col.age')}</th><th scope="col">{t('opsn.col.action')}</th>
      </tr></thead>
      <tbody>
        {notices.map((n) => {
          const k = kindKey(n.kind); const owner = ownerLabel(n); const age = ageParts(n.ageSeconds); const lines = summaryLines(n.summary);
          return (
            <tr key={n.id} data-notice-id={n.id} data-scope={n.scope}>
              <td>{k ? t(k) : <span className="kv-mono">{n.kind}</span>}</td>
              <td>{'key' in owner ? <strong>{t(owner.key)}</strong> : owner.text}</td>
              <td>
                {lines.length === 0 ? t('common.dash') : (
                  <dl className="kv-dl kv-dl--compact">
                    {lines.map((l) => <div key={l.key}><dt>{t(l.labelKey)}</dt><dd className="kv-mono">{l.value}</dd></div>)}
                  </dl>
                )}
              </td>
              <td><time dateTime={n.createdAt} title={n.createdAt}>{t(age.key, { n: age.n })}</time></td>
              <td>
                {props.canAck === false ? t('common.dash') : (
                  <form action={props.ackAction as never} className="kv-inline-form">
                    <input type="hidden" name="id" value={n.id} />
                    <label>
                      <span className="kv-visually-hidden">{t('opsn.ack.reasonLabel')}</span>
                      <input name="reason" required minLength={3} maxLength={300} placeholder={t('opsn.ack.reasonPlaceholder')} />
                    </label>
                    <button type="submit" className="kv-button">{t('opsn.ack.submit')}</button>
                  </form>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
