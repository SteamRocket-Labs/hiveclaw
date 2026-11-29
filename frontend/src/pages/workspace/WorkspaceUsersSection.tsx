import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { IconBuilding, IconKey, IconPlus } from '@tabler/icons-react';

import { enterpriseApi } from '../../api/domains/enterprise';
import { showAppToast } from '../../components/AppDialogs';
import { Switch, Tabs } from '../../components/ui';
import TenantFeishuSettings from '../../components/TenantFeishuSettings';
import InvitationCodes from '../InvitationCodes';
import UserManagement from '../UserManagement';
import WorkspaceOrgSection from './WorkspaceOrgSection';

interface WorkspaceUsersSectionProps {
  selectedTenantId: string;
}

type UsersSubTab = 'members' | 'invites' | 'login' | 'departments';

interface OidcFormState {
  issuer_url: string;
  client_id: string;
  client_secret: string;
  display_name: string;
  scopes: string;
  auto_provision: boolean;
}

function LoginMethodsPanel({ selectedTenantId }: { selectedTenantId: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [showOidcForm, setShowOidcForm] = useState(false);
  const [showFeishuDetail, setShowFeishuDetail] = useState(false);
  const [form, setForm] = useState<OidcFormState>({
    issuer_url: '',
    client_id: '',
    client_secret: '',
    display_name: 'SSO',
    scopes: 'openid profile email',
    auto_provision: true,
  });

  const { data: oidcConfig } = useQuery({
    queryKey: ['oidc-config', selectedTenantId],
    queryFn: () => enterpriseApi.getOIDCConfig(),
    retry: false,
  });

  useEffect(() => {
    if (!oidcConfig) return;
    setForm((prev) => ({
      ...prev,
      issuer_url: typeof oidcConfig.issuer_url === 'string' ? oidcConfig.issuer_url : prev.issuer_url,
      client_id: typeof oidcConfig.client_id === 'string' ? oidcConfig.client_id : prev.client_id,
      display_name: typeof oidcConfig.display_name === 'string' ? oidcConfig.display_name : prev.display_name,
      scopes: typeof oidcConfig.scopes === 'string' ? oidcConfig.scopes : prev.scopes,
      auto_provision: typeof oidcConfig.auto_provision === 'boolean' ? oidcConfig.auto_provision : prev.auto_provision,
    }));
  }, [oidcConfig]);

  const saveOidc = useMutation({
    mutationFn: () => {
      const payload: Record<string, unknown> = {
        issuer_url: form.issuer_url.trim(),
        client_id: form.client_id.trim(),
        display_name: form.display_name.trim() || 'SSO',
        scopes: form.scopes.trim() || 'openid profile email',
        auto_provision: form.auto_provision,
      };
      if (form.client_secret.trim()) {
        payload.client_secret = form.client_secret.trim();
      }
      return enterpriseApi.updateOIDCConfig(payload);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['oidc-config', selectedTenantId] });
      setForm((prev) => ({ ...prev, client_secret: '' }));
      setShowOidcForm(false);
      showAppToast(t('v3Admin.users.oidcSaved', 'OIDC SSO configuration saved'), 'success');
    },
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : t('v3Admin.users.oidcSaveFailed', 'Failed to save OIDC SSO configuration');
      showAppToast(msg, 'error');
    },
  });

  const oidcConfigured = Boolean(oidcConfig?.configured);
  const oidcSecretSet = Boolean(oidcConfig?.client_secret_set);

  return (
    <div className="v3a-sec">
      <div className="v3a-list">
        <div className="v3a-li">
          <span className="v3a-svc" aria-hidden="true">飞</span>
          <div className="v3a-li-main">
            <b>{t('v3Admin.users.loginFeishu', 'Feishu QR Sign-in')}</b>
            <span className="v3a-meta">{t('v3Admin.users.loginFeishuDesc', 'Sign in with company Feishu accounts')}</span>
          </div>
          <div className="v3a-li-end">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setShowFeishuDetail((open) => !open)}
            >
              {showFeishuDetail
                ? t('v3Admin.users.loginOidcHideBtn', 'Hide')
                : t('v3Admin.users.loginOidcConfigureBtn', 'Configure')}
            </button>
          </div>
        </div>

        <div className="v3a-li">
          <span className="v3a-li-ic" aria-hidden="true"><IconKey size={16} stroke={1.75} /></span>
          <div className="v3a-li-main">
            <b>{t('v3Admin.users.loginPassword', 'Email & Password')}</b>
            <span className="v3a-meta">{t('v3Admin.users.loginPasswordDesc', 'Sign in with username/email and password')}</span>
          </div>
          <div className="v3a-li-end">
            <span className="ui-chip ui-chip-success">{t('v3Admin.connections.statusOk', 'Active')}</span>
          </div>
        </div>

        <div className="v3a-li">
          <span className="v3a-li-ic" aria-hidden="true"><IconBuilding size={16} stroke={1.75} /></span>
          <div className="v3a-li-main">
            <b>{t('v3Admin.users.loginOidc', 'Company SSO (OIDC)')}</b>
            <span className="v3a-meta">
              {oidcConfigured
                ? t('v3Admin.users.loginOidcConfigured', 'Configured · {{name}}', {
                  name: String(oidcConfig?.display_name || 'SSO'),
                })
                : t('v3Admin.users.loginOidcUnconfigured', 'Not configured yet')}
            </span>
          </div>
          <div className="v3a-li-end">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setShowOidcForm((open) => !open)}
            >
              {showOidcForm
                ? t('v3Admin.users.loginOidcHideBtn', 'Hide')
                : t('v3Admin.users.loginOidcConfigureBtn', 'Configure')}
            </button>
          </div>
        </div>
      </div>

      {showFeishuDetail && (
        <div className="card">
          <TenantFeishuSettings selectedTenantId={selectedTenantId} />
        </div>
      )}

      {showOidcForm && (
        <form
          className="card"
          style={{ display: 'grid', gap: 12 }}
          onSubmit={(event) => {
            event.preventDefault();
            if (!form.issuer_url.trim() || !form.client_id.trim()) return;
            saveOidc.mutate();
          }}
        >
          <div className="form-group">
            <label className="form-label" htmlFor="v3a-oidc-issuer">
              {t('v3Admin.users.oidcIssuer', 'Identity Provider Issuer URL')}
            </label>
            <input
              id="v3a-oidc-issuer"
              className="form-input"
              type="url"
              required
              placeholder="https://idp.company.com"
              value={form.issuer_url}
              onChange={(event) => setForm({ ...form, issuer_url: event.target.value })}
            />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="v3a-oidc-client-id">
              {t('v3Admin.users.oidcClientId', 'Client ID')}
            </label>
            <input
              id="v3a-oidc-client-id"
              className="form-input"
              required
              value={form.client_id}
              onChange={(event) => setForm({ ...form, client_id: event.target.value })}
            />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="v3a-oidc-client-secret">
              {t('v3Admin.users.oidcClientSecret', 'Client Secret')}
            </label>
            <input
              id="v3a-oidc-client-secret"
              className="form-input"
              type="password"
              placeholder={oidcSecretSet ? t('v3Admin.users.oidcClientSecretHint', 'Secret already set; leave blank to keep current value') : ''}
              value={form.client_secret}
              onChange={(event) => setForm({ ...form, client_secret: event.target.value })}
            />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(12rem, 1fr))', gap: 12 }}>
            <div className="form-group">
              <label className="form-label" htmlFor="v3a-oidc-display-name">
                {t('v3Admin.users.oidcDisplayName', 'Sign-in button label')}
              </label>
              <input
                id="v3a-oidc-display-name"
                className="form-input"
                value={form.display_name}
                onChange={(event) => setForm({ ...form, display_name: event.target.value })}
              />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="v3a-oidc-scopes">
                {t('v3Admin.users.oidcScopes', 'Scopes')}
              </label>
              <input
                id="v3a-oidc-scopes"
                className="form-input"
                value={form.scopes}
                onChange={(event) => setForm({ ...form, scopes: event.target.value })}
              />
            </div>
          </div>
          <div className="v3a-li" style={{ padding: '8px 0', borderTop: '1px solid var(--rule)' }}>
            <div className="v3a-li-main">
              <b>{t('v3Admin.users.oidcAutoProvision', 'Automatically create member accounts on first SSO sign-in')}</b>
            </div>
            <Switch
              checked={form.auto_provision}
              onChange={(checked) => setForm({ ...form, auto_provision: checked })}
              aria-label={t('v3Admin.users.oidcAutoProvision', 'Automatically create member accounts on first SSO sign-in')}
            />
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn btn-sm" onClick={() => setShowOidcForm(false)}>
              {t('common.cancel', 'Cancel')}
            </button>
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={saveOidc.isPending || !form.issuer_url.trim() || !form.client_id.trim()}
            >
              {saveOidc.isPending ? t('common.saving', 'Saving...') : t('v3Admin.users.oidcSave', 'Save SSO settings')}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

export default function WorkspaceUsersSection({
  selectedTenantId,
}: WorkspaceUsersSectionProps) {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<UsersSubTab>('members');

  const tabItems = [
    { value: 'members' as const, label: t('v3Admin.users.tabMembers', 'Members') },
    { value: 'invites' as const, label: t('v3Admin.users.tabInvites', 'Invites') },
    { value: 'login' as const, label: t('v3Admin.users.tabLogin', 'Sign-in Methods') },
    { value: 'departments' as const, label: t('v3Admin.users.tabDepartments', 'Departments') },
  ];

  return (
    <div className="v3a-sec" style={{ gap: 18 }}>
      <div className="v3a-pg-title">
        <h2>{t('v3Admin.users.title', 'Members & Login')}</h2>
        <p>{t('v3Admin.users.subtitle', 'Who can join, how they sign in, and which department they belong to. Offboarding lives here too.')}</p>
      </div>

      <div className="v3a-tab-row">
        <Tabs
          items={tabItems}
          value={activeTab}
          onChange={setActiveTab}
          aria-label={t('v3Admin.users.title', 'Members & Login')}
        />
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => setActiveTab('invites')}
        >
          <IconPlus size={14} stroke={2} />
          {t('v3Admin.users.inviteButton', 'Invite members')}
        </button>
      </div>

      {activeTab === 'members' && <UserManagement key={selectedTenantId} />}
      {activeTab === 'invites' && <InvitationCodes key={`invites-${selectedTenantId}`} />}
      {activeTab === 'login' && <LoginMethodsPanel selectedTenantId={selectedTenantId} />}
      {activeTab === 'departments' && <WorkspaceOrgSection selectedTenantId={selectedTenantId} />}
    </div>
  );
}
