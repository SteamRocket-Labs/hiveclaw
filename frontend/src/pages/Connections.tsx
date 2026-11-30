import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { vaultApi, type VaultRemoval, type VaultRow } from '../api/domains/vault';
import Modal from '../components/ui/Modal';
import { useAuthStore } from '../stores';
import { useAssistantTenant } from './assistant/assistantScope';
import { SettingsIcon } from './my-settings/settingsIcons';
import './my-settings/settingsPlace.css';
import './Connections.css';

export interface ConnectionsProps {
  embedded?: boolean;
  kinds?: readonly string[];
  variant?: 'vault' | 'connections';
}

function serviceMark(name: string): string {
  const trimmed = name.trim();
  return trimmed ? trimmed.slice(0, 1).toUpperCase() : '?';
}

export default function Connections({ embedded = false, kinds, variant = 'vault' }: ConnectionsProps = {}) {
  const user = useAuthStore((state) => state.user);
  const tenant = useAssistantTenant(user?.tenant_id || null);
  return (
    <VaultList
      key={`${user?.id}:${tenant}`}
      userId={user?.id}
      tenant={tenant}
      embedded={embedded}
      kinds={kinds}
      variant={variant}
    />
  );
}

export function VaultList({
  userId,
  tenant,
  embedded,
  kinds,
  variant = 'vault',
}: {
  userId?: string;
  tenant: string | null;
  embedded: boolean;
  kinds?: readonly string[];
  variant?: 'vault' | 'connections';
}) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const queryKey = ['vault', userId, tenant];
  const rows = useQuery({ queryKey, queryFn: vaultApi.list, enabled: !!userId && !!tenant });
  const [editing, setEditing] = useState<{ row: VaultRow; remove: boolean }>();
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [message, setMessage] = useState('');

  const fieldLabel = (field: VaultRow['fields'][number]) => {
    const labels: Record<string, string> = {
      access_token: 'token',
      bearer_token: 'token',
      api_key: 'apiKey',
      auth_code: 'password',
      basic_password: 'password',
      basic_username: 'username',
      client_secret: 'appSecret',
    };
    return labels[field.key] ? t(`vault.labels.${labels[field.key]}`) : field.label || t('vault.credential');
  };

  const effect = (removal: VaultRemoval, count: number) =>
    (removal.fallback === 'company' && count
      ? t(count === 1 ? 'vault.removal.companySingle' : 'vault.removal.companyMultiple')
      : t(`vault.removal.${removal.fallback}`))
    + (removal.review_required ? ` ${t('vault.reviewRequired')}` : '');

  const close = () => {
    if (!busy) {
      setEditing(undefined);
      setValues({});
      setError(false);
    }
  };

  const open = (row: VaultRow, remove: boolean) => {
    setValues({});
    setError(false);
    setMessage('');
    setEditing({ row, remove });
  };

  const submit = async () => {
    if (!editing || busy) return;
    setBusy(true);
    setError(false);
    try {
      const current =
        rows.data?.find(
          (row) => row.kind === editing.row.kind && row.id === editing.row.id && row.field === editing.row.field,
        ) || editing.row;
      const result = await (editing.remove ? vaultApi.remove(current) : vaultApi.replace(current, values));
      setValues({});
      setEditing(undefined);
      setMessage(
        result.removed
          ? effect(result.removal, editing.row.bots.length)
          : t('vault.saved') + (result.removal.review_required ? ` ${t('vault.reviewRequired')}` : ''),
      );
      await client.invalidateQueries({ queryKey });
    } catch {
      setError(true);
      await client.invalidateQueries({ queryKey });
    } finally {
      setBusy(false);
    }
  };

  const separator = i18n.language.startsWith('zh') ? '、' : ', ';
  const visibleRows = rows.data
    ? (kinds ? rows.data.filter((row) => kinds.includes(row.kind)) : rows.data)
    : undefined;
  const personalRows = (visibleRows ?? []).filter((row) => row.scope === 'personal');
  const companyRows = (visibleRows ?? []).filter((row) => row.scope === 'company');
  const otherRows = (visibleRows ?? []).filter((row) => row.scope !== 'personal' && row.scope !== 'company');

  const renderConnectionRow = (row: VaultRow) => {
    const botsText = row.bots.length
      ? t('v3Settings.connections.usedBy', {
          defaultValue: 'Used by {{bots}}',
          bots: row.bots.map((bot) => bot.name).join(separator),
        })
      : t('v3Settings.connections.unassigned', 'No colleagues using this yet');

    return (
      <div className="v3-li" key={`${row.kind}:${row.id}:${row.field || ''}`}>
        <span className="v3-svc" aria-hidden="true">
          {serviceMark(row.name)}
        </span>
        <span className="v3-li-main">
          <b>{row.name}</b>
          <span>{botsText}</span>
          <span className="v3-meta">
            {row.configured
              ? t('v3Settings.connections.configured', 'Connected')
              : t('v3Settings.connections.notConfigured', 'Needs setup')}
          </span>
        </span>
        <span className="v3-li-end">
          {row.read_only ? (
            <span className="v3-lock">
              <SettingsIcon name="lock" />
              <span>{t('v3Settings.connections.companyLock', 'Company')}</span>
            </span>
          ) : (
            <>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => open(row, true)}>
                {t('v3Settings.connections.disconnect', 'Disconnect')}
              </button>
              <button type="button" className="btn btn-sm btn-secondary" onClick={() => open(row, false)}>
                {t('v3Settings.connections.replace', 'Replace')}
              </button>
            </>
          )}
        </span>
      </div>
    );
  };

  return (
    <section className={embedded ? 'vault-page vault-page--embedded' : 'vault-page'}>
      {!embedded && (
        <header className="v3-pg-title swb-header">
          <h1>{t('vault.title')}</h1>
          <p className="vault-intro">{t('vault.description')}</p>
        </header>
      )}
      {message && (
        <p className="v3-banner ok" role="status">
          {message}
        </p>
      )}
      {(rows.isError || (error && !editing)) && (
        <p className="v3-banner error" role="alert">
          {t('vault.failed')}
        </p>
      )}
      {rows.isPending && <p className="v3-meta">{t('common.loading')}</p>}
      {visibleRows && visibleRows.length === 0 && (
        <div className="v3-list">
          <p className="v3-li-empty">
            {variant === 'connections'
              ? t('v3Settings.connections.empty', 'No connected accounts yet. When a colleague needs an external tool, it will ask in the conversation.')
              : embedded
                ? t('v3Settings.vault.empty', t('vault.empty'))
                : t('vault.empty')}
          </p>
        </div>
      )}
      {visibleRows && visibleRows.length > 0 && variant === 'connections' && (
        <>
          {personalRows.length > 0 && (
            <section className="v3-sec">
              <div className="v3-sec-head">
                <h3>{t('v3Settings.connections.personalSection', 'Your own accounts')}</h3>
              </div>
              <div className="v3-list">{personalRows.map(renderConnectionRow)}</div>
            </section>
          )}
          {companyRows.length > 0 && (
            <section className="v3-sec">
              <div className="v3-sec-head">
                <h3>{t('v3Settings.connections.companySection', 'Connected by your company')}</h3>
                <p>
                  {t('v3Settings.connections.companySectionDesc', 'Managed by company admins. Ask an admin if one needs to be turned off.')}
                </p>
              </div>
              <div className="v3-list">{companyRows.map(renderConnectionRow)}</div>
            </section>
          )}
          {otherRows.length > 0 && (
            <div className="v3-list">{otherRows.map(renderConnectionRow)}</div>
          )}
        </>
      )}
      {visibleRows && visibleRows.length > 0 && variant === 'vault' && (
        <div className="v3-list vault-list">
          {visibleRows.map((row) => (
            <article className="v3-li vault-row" key={`${row.kind}:${row.id}:${row.field || ''}`}>
              <span className="v3-li-ic" aria-hidden="true">
                <SettingsIcon name="key" />
              </span>
              <div className="v3-li-main vault-row-copy">
                <h2>{row.name}</h2>
                {row.field && <span>{fieldLabel(row.fields[0])}</span>}
                <span>
                  {row.bots.length
                    ? row.bots.map((bot) => bot.name).join(separator)
                    : t('vault.unassigned')}
                </span>
                <div className="v3-meta vault-facts">
                  <span>{t(`vault.scope.${row.scope}`)}</span>
                  <span>{t(row.configured ? 'vault.configured' : 'vault.notConfigured')}</span>
                </div>
              </div>
              {!row.read_only ? (
                <div className="v3-li-end vault-actions">
                  <button className="btn btn-sm btn-secondary" type="button" onClick={() => open(row, false)}>
                    {t('vault.replace')}
                  </button>
                  <button
                    className="ui-icon-btn"
                    type="button"
                    aria-label={t('vault.remove')}
                    title={t('vault.remove')}
                    onClick={() => open(row, true)}
                  >
                    <SettingsIcon name="trash" />
                  </button>
                </div>
              ) : (
                <span className="v3-lock">
                  <SettingsIcon name="lock" />
                  <span>{t('v3Settings.connections.companyLock', 'Company')}</span>
                </span>
              )}
            </article>
          ))}
        </div>
      )}
      <Modal
        open={!!editing}
        onClose={close}
        title={t(editing?.remove ? 'vault.removeTitle' : 'vault.replaceTitle')}
        ariaLabel={t(editing?.remove ? 'vault.removeTitle' : 'vault.replaceTitle')}
      >
        {editing && (
          <form
            className="v3-modal-stack"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <p className="vault-dialog-name">{editing.row.name}</p>
            {editing.remove ? (
              <p>
                {editing.row.kind === 'bot'
                  ? t('vault.removeOwnCredential')
                  : effect(editing.row.removal, editing.row.bots.length)}
              </p>
            ) : (
              <>
                <p>{t('vault.secureInput')}</p>
                {editing.row.fields.map((field, index) => (
                  <label className="v3-field vault-field" key={field.key} htmlFor={`vault-secret-${index}`}>
                    <span>{editing.row.fields.length === 1 ? t('vault.credential') : fieldLabel(field)}</span>
                    <input
                      id={`vault-secret-${index}`}
                      className="v3-field-input"
                      type="password"
                      autoComplete="new-password"
                      maxLength={editing.row.kind === 'mcp' ? 16384 : undefined}
                      required
                      disabled={busy}
                      value={values[field.key] || ''}
                      onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))}
                    />
                  </label>
                ))}
              </>
            )}
            {error && (
              <p className="v3-banner error" role="alert">
                {t('vault.failed')}
              </p>
            )}
            <div className="v3-modal-actions vault-dialog-actions">
              <button className="btn btn-secondary" type="button" disabled={busy} onClick={close}>
                {t('common.cancel')}
              </button>
              <button className={`btn ${editing.remove ? 'btn-danger' : 'btn-primary'}`} type="submit" disabled={busy}>
                {busy ? t('common.loading') : t(editing.remove ? 'vault.remove' : 'common.save')}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </section>
  );
}
