import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { IconBuilding, IconKey, IconPlus, IconUserPlus } from '@tabler/icons-react';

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

function LoginMethodsPanel({ selectedTenantId }: { selectedTenantId: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [showFeishuDetail, setShowFeishuDetail] = useState(false);

  const { data: oidcConfig } = useQuery({
    queryKey: ['oidc-config', selectedTenantId],
    queryFn: () => enterpriseApi.getOIDCConfig(),
    retry: false,
  });

  const {
    data: loginSettings,
    isLoading: loginSettingsLoading,
    isError: loginSettingsError,
    refetch: refetchLoginSettings,
  } = useQuery({
    queryKey: ['login-settings', selectedTenantId],
    queryFn: () => enterpriseApi.getLoginSettings(selectedTenantId || undefined),
    retry: false,
  });

  const updateLoginSettings = useMutation({
    mutationFn: (enabled: boolean) =>
      enterpriseApi.updateLoginSettings(
        { invite_code_join_enabled: enabled },
        selectedTenantId || undefined,
      ),
    onSuccess: (next) => {
      qc.setQueryData(['login-settings', selectedTenantId], next);
      showAppToast(t('v3Admin.users.loginInviteCodeSaved', 'Sign-in settings updated'), 'success');
    },
    onError: (err: unknown) => {
      const msg = err instanceof Error
        ? err.message
        : t('v3Admin.users.loginInviteCodeSaveFailed', 'Failed to update sign-in settings');
      showAppToast(msg, 'error');
    },
  });

  const oidcConfigured = Boolean(oidcConfig?.configured);
  const oidcDisplayName = typeof oidcConfig?.display_name === 'string' ? oidcConfig.display_name.trim() : '';
  const oidcIssuerUrl = typeof oidcConfig?.issuer_url === 'string' ? oidcConfig.issuer_url.trim() : '';
  const oidcProviderLabel = oidcDisplayName || oidcIssuerUrl;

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
                ? t('v3Admin.users.loginFeishuHideBtn', 'Hide')
                : t('v3Admin.users.loginFeishuConfigureBtn', 'Configure')}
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
            <b>{t('v3Admin.users.loginOidc', 'Company SSO')}</b>
            <span className="v3a-meta">
              {oidcConfigured
                ? (oidcProviderLabel
                  ? t('v3Admin.users.loginOidcEnabledWithProvider', 'SSO enabled · {{provider}}', {
                    provider: oidcProviderLabel,
                  })
                  : t('v3Admin.users.loginOidcEnabled', 'SSO enabled'))
                : t('v3Admin.users.loginOidcDisabled', 'SSO is not enabled')}
            </span>
          </div>
          <div className="v3a-li-end">
            {oidcConfigured ? (
              <span className="ui-chip ui-chip-success">{t('v3Admin.users.loginOidcEnabled', 'SSO enabled')}</span>
            ) : (
              <span className="v3a-pill-line">{t('v3Admin.users.loginOidcDisabled', 'SSO is not enabled')}</span>
            )}
          </div>
        </div>

        <div className="v3a-li">
          <span className="v3a-li-ic" aria-hidden="true"><IconUserPlus size={16} stroke={1.75} /></span>
          <div className="v3a-li-main">
            <b>{t('v3Admin.users.loginInviteCodeTitle', 'Allow joining with invitation codes')}</b>
            <span className="v3a-meta">
              {t(
                'v3Admin.users.loginInviteCodeDesc',
                'When turned off, invitation codes can no longer be used to join; existing members and SSO are not affected.',
              )}
            </span>
          </div>
          <div className="v3a-li-end">
            {loginSettingsError ? (
              <>
                <span className="v3a-meta" role="alert">
                  {t('v3Admin.users.loginInviteCodeLoadFailed', 'Could not load. Try again later.')}
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void refetchLoginSettings()}
                >
                  {t('common.retry', 'Retry')}
                </button>
              </>
            ) : loginSettingsLoading || loginSettings == null ? (
              <span className="v3a-meta" role="status">
                {t('common.loading', 'Loading...')}
              </span>
            ) : (
              <Switch
                checked={Boolean(loginSettings.invite_code_join_enabled)}
                disabled={updateLoginSettings.isPending}
                onChange={(checked) => updateLoginSettings.mutate(checked)}
                aria-label={t('v3Admin.users.loginInviteCodeTitle', 'Allow joining with invitation codes')}
              />
            )}
          </div>
        </div>
      </div>

      {showFeishuDetail && (
        <div className="card">
          <TenantFeishuSettings selectedTenantId={selectedTenantId} />
        </div>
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
