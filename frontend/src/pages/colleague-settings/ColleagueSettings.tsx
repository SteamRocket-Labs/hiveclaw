import { useMemo } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { agentApi } from '../../api/domains/agents';
import Avatar from '../../components/ui/Avatar';
import { isAdministratorRole, isScopedBusinessAdminForAgent } from '../../roles';
import { useAuthStore } from '../../stores';
import { assistantNameForDisplay, useAssistantAgentId } from '../assistant/assistantScope';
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

  const isAdmin = isAdministratorRole(user?.role);
  const canManage = Boolean(
    agent?.action_capabilities?.can_manage
    ?? (agent?.access_level === 'manage' || agent?.is_owner || isAdmin),
  );
  const canChangeModel = isScopedBusinessAdminForAgent(user, agent);
  const canManagePermissions = Boolean(
    agent?.action_capabilities?.can_manage_permissions
    ?? permissions?.can_manage_permissions
    ?? isAdmin,
  );

  const isAssistant = Boolean(agent && assistantAgentId && String(agent.id) === String(assistantAgentId));
  const isOwner = Boolean(agent?.is_owner || (agent?.owner_user_id && agent.owner_user_id === user?.id));
  const displayName = agent
    ? assistantNameForDisplay(agent.name, t('assistant.title', 'My Assistant'))
    : '';

  const subtitle = useMemo(() => {
    if (!agent) return undefined;
    const apiOwnerName = (
      (agent as typeof agent & { owner_display_name?: string | null; owner_username?: string | null }).owner_display_name
      || (agent as typeof agent & { owner_username?: string | null }).owner_username
      || ''
    ).trim();
    const owner = isOwner
      ? t('v3Settings.colleague.ownerYou', 'You')
      : apiOwnerName || null;

    let visibility: string | null = null;
    if (permissions?.scope_type === 'company') {
      visibility = t('v3Settings.colleague.visibilityCompany', 'Whole company');
    } else if (permissions?.scope_type === 'user') {
      const sharedCount = permissions.scope_ids?.length ?? 0;
      visibility = sharedCount > 0
        ? t('v3Settings.colleague.visibilitySpecificUsers', {
            defaultValue: 'Shared with {{count}} people',
            count: sharedCount,
          })
        : t('v3Settings.colleague.visibilityOnlyYou', 'Only you');
    }

    const parts: string[] = [];
    if (owner) {
      parts.push(t('v3Settings.colleague.ownerPart', { defaultValue: 'Owner: {{owner}}', owner }));
    }
    if (visibility) {
      parts.push(visibility);
    }
    return parts.length > 0 ? parts.join(' · ') : undefined;
  }, [agent, isOwner, permissions?.scope_ids, permissions?.scope_type, t]);

  const navItems = useMemo<PlaceNavEntry[]>(
    () => [
      {
        kind: 'link',
        key: 'abilities',
        to: `/agents/${id}/settings/abilities`,
        icon: 'zap',
        label: t('v3Settings.colleague.nav.abilities', 'What it can use'),
        active: activeSection === 'abilities',
      },
      {
        kind: 'link',
        key: 'history',
        to: `/agents/${id}/settings/history`,
        icon: 'history',
        label: t('v3Settings.colleague.nav.history', 'What it has done'),
        active: activeSection === 'history',
      },
      {
        kind: 'link',
        key: 'rules',
        to: `/agents/${id}/settings/rules`,
        icon: 'shield',
        label: t('v3Settings.colleague.nav.rules', 'Rules'),
        active: activeSection === 'rules',
      },
    ],
    [activeSection, id, t],
  );

  const pageTitle = agent
    ? t('v3Settings.colleague.titleSuffix', { defaultValue: '{{name}} · Settings', name: displayName })
    : t('v3Settings.title', 'Settings');

  return (
    <SettingsPlaceShell
      ariaLabel={pageTitle}
      backTo={id ? `/agents/${id}` : '/'}
      backLabel={t('v3Settings.backToConversation', 'Back to conversation')}
      lead={agent ? <Avatar id={agent.id} name={displayName} tone={isAssistant ? 'ink' : undefined} /> : undefined}
      title={pageTitle}
      subtitle={subtitle}
      navLabel={t('v3Settings.colleague.navLabel', 'Colleague settings sections')}
      navItems={navItems}
    >
      {agentQuery.isLoading ? (
        <p className="v3-meta">{t('common.loading', 'Loading...')}</p>
      ) : agentQuery.isError ? (
        <div className="v3-banner error" role="alert">
          {t('v3Settings.colleague.loadFailed', 'Could not load settings for this colleague.')}
        </div>
      ) : !agent ? (
        <div className="v3-list">
          <p className="v3-li-empty">{t('v3Settings.colleague.notFound', 'Colleague not found.')}</p>
        </div>
      ) : (
        <>
          {activeSection === 'abilities' && (
            <AbilitiesSection agent={agent} canManage={canManage} canChangeModel={canChangeModel} />
          )}
          {activeSection === 'history' && <HistorySection agent={agent} />}
          {activeSection === 'rules' && (
            <RulesSection
              agent={agent}
              permissions={permissions}
              permissionsStatus={
                permissionsQuery.isError
                  ? 'error'
                  : permissionsQuery.isPending || permissionsQuery.isLoading
                    ? 'loading'
                    : 'ready'
              }
              canManage={canManage}
              canManagePermissions={canManagePermissions}
            />
          )}
        </>
      )}
    </SettingsPlaceShell>
  );
}
