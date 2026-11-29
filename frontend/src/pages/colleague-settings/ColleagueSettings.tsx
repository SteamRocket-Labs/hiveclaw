import { useMemo } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { agentApi } from '../../api/domains/agents';
import Avatar from '../../components/ui/Avatar';
import { useAuthStore } from '../../stores';
import { useAssistantAgentId } from '../assistant/assistantScope';
import SettingsPlaceShell, { type PlaceNavEntry } from '../my-settings/SettingsPlaceShell';
import AbilitiesSection from './AbilitiesSection';
import HistorySection from './HistorySection';
import RulesSection from './RulesSection';

export type ColleagueSettingsSectionId = 'abilities' | 'history' | 'rules';

const VALID_SECTIONS = new Set<ColleagueSettingsSectionId>(['abilities', 'history', 'rules']);

export function resolveColleagueSettingsSection(raw?: string): ColleagueSettingsSectionId {
  if (raw && VALID_SECTIONS.has(raw as ColleagueSettingsSectionId)) {
    return raw as ColleagueSettingsSectionId;
  }
  return 'abilities';
}

export default function ColleagueSettings() {
  const { t } = useTranslation();
  const { id = '', section: rawSection } = useParams<{ id: string; section?: string }>();
  const user = useAuthStore((state) => state.user);
  const assistantAgentId = useAssistantAgentId(user);
  const activeSection = resolveColleagueSettingsSection(rawSection);

  const agentQuery = useQuery({
    queryKey: ['agent', id],
    queryFn: () => agentApi.getById(id),
    enabled: Boolean(id),
  });

  const permissionsQuery = useQuery({
    queryKey: ['agent-permissions', id],
    queryFn: () => agentApi.getPermissions(id),
    enabled: Boolean(id),
  });

  const agent = agentQuery.data;
  const permissions = permissionsQuery.data;

  const canManage = Boolean(
    agent?.action_capabilities?.can_manage
    ?? (agent?.access_level === 'manage' || agent?.is_owner || user?.role === 'org_admin' || user?.role === 'platform_admin'),
  );
  const canManagePermissions = Boolean(
    agent?.action_capabilities?.can_manage_permissions
    ?? permissions?.can_manage_permissions
    ?? (user?.role === 'org_admin' || user?.role === 'platform_admin'),
  );

  const isAssistant = Boolean(agent && (agent.id === assistantAgentId || agent.name === '我的助理'));
  const isOwner = Boolean(agent?.is_owner || (agent?.owner_user_id && agent.owner_user_id === user?.id));

  const subtitle = useMemo(() => {
    if (!agent) return undefined;
    const owner = isOwner
      ? t('v3Settings.colleague.ownerYou', '你')
      : t('v3Settings.colleague.ownerOther', '负责人');
    const visibility =
      permissions?.scope_type === 'company'
        ? t('v3Settings.colleague.visibilityCompany', '全公司都能用')
        : t('v3Settings.colleague.visibilityOnlyYou', '只有你能用');
    return t('v3Settings.colleague.ownerSummary', {
      defaultValue: '负责人：{{owner}} · {{visibility}}',
      owner,
      visibility,
    });
  }, [agent, isOwner, permissions?.scope_type, t]);

  const navItems = useMemo<PlaceNavEntry[]>(
    () => [
      {
        kind: 'link',
        key: 'abilities',
        to: `/agents/${id}/settings/abilities`,
        icon: 'zap',
        label: t('v3Settings.colleague.nav.abilities', '它能用什么'),
        active: activeSection === 'abilities',
      },
      {
        kind: 'link',
        key: 'history',
        to: `/agents/${id}/settings/history`,
        icon: 'history',
        label: t('v3Settings.colleague.nav.history', '它做过什么'),
        active: activeSection === 'history',
      },
      {
        kind: 'link',
        key: 'rules',
        to: `/agents/${id}/settings/rules`,
        icon: 'shield',
        label: t('v3Settings.colleague.nav.rules', '规则'),
        active: activeSection === 'rules',
      },
    ],
    [activeSection, id, t],
  );

  const pageTitle = agent
    ? t('v3Settings.colleague.titleSuffix', { defaultValue: '{{name}} · 设置', name: agent.name })
    : t('v3Settings.title', '设置');

  return (
    <SettingsPlaceShell
      ariaLabel={pageTitle}
      backTo={id ? `/agents/${id}` : '/'}
      backLabel={t('v3Settings.backToConversation', '回到对话')}
      lead={agent ? <Avatar id={agent.id} name={agent.name} tone={isAssistant ? 'ink' : undefined} /> : undefined}
      title={pageTitle}
      subtitle={subtitle}
      navLabel={t('v3Settings.colleague.navLabel', '同事设置分区')}
      navItems={navItems}
    >
      {agentQuery.isLoading ? (
        <p className="v3-meta">{t('common.loading', '加载中…')}</p>
      ) : agentQuery.isError ? (
        <div className="v3-banner error" role="alert">
          {t('v3Settings.colleague.loadFailed', '暂时无法加载这位同事的设置。')}
        </div>
      ) : !agent ? (
        <div className="v3-list">
          <p className="v3-li-empty">{t('v3Settings.colleague.notFound', '找不到这位同事。')}</p>
        </div>
      ) : (
        <>
          {activeSection === 'abilities' && <AbilitiesSection agent={agent} canManage={canManage} />}
          {activeSection === 'history' && <HistorySection agent={agent} canManage={canManage} />}
          {activeSection === 'rules' && (
            <RulesSection
              agent={agent}
              permissions={permissions}
              canManage={canManage}
              canManagePermissions={canManagePermissions}
            />
          )}
        </>
      )}
    </SettingsPlaceShell>
  );
}
