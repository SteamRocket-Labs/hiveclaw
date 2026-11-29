import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import {
  IconAdjustmentsHorizontal,
  IconBell,
  IconBooks,
  IconBuilding,
  IconChevronDown,
  IconDeviceDesktop,
  IconHexagonFilled,
  IconLogout,
  IconMoon,
  IconSun,
  IconUser,
  IconUsers,
  IconWorld,
  IconSettings,
  IconX,
} from '@tabler/icons-react';
import { type HrAgentInfo } from '../../api/domains/agents';
import { isActiveCompany } from '../../api/domains/admin';
import { Avatar } from '../../components/ui';
import { isManagedEmployeeAgent } from '../../roles';
import { assistantBindingQuery, assistantNameForDisplay, sidebarAgentLink, sortSidebarAgents } from '../assistant/assistantScope';
import { useSidebarConversations } from './useSidebarConversations';
import './AppSidebar.css';

const isLocalAgentRuntimeType = (agent: any): boolean => agent?.agent_type === 'local_agent';

const getAgentBadgeStatus = (agent: any): string | null => {
  if (agent.status === 'error') return 'error';
  if (agent.status === 'creating') return 'creating';
  return null;
};

const getAgentSourceBadge = (agent: any, t: any, user?: any): string | null => {
  if (isLocalAgentRuntimeType(agent)) return t('nav.localBadge', 'Local');
  if (agent.is_owner === false) {
    // PDEC-013: inside an administrator's company inventory a non-owned Agent
    // is a managed employee Agent, not automatically a public one.
    if (isManagedEmployeeAgent(user, agent)) return t('nav.managedBadge', 'Managed');
    return t('nav.publicBadge', 'Public');
  }
  if (agent.visibility_scope === 'public' || agent.is_public) return t('nav.publicBadge', 'Public');
  return null;
};

const getAccountRoleLabel = (user: any, t: any): string => {
  if (user?.role === 'platform_admin') return t('nav.superAdmin', 'Super Admin');
  if (user?.role === 'org_admin') return t('nav.orgAdmin', 'Company Admin');
  return t('nav.member', 'Member');
};

/** The colleagues a member sees: the legacy HR system bot stays outside the list. */
export function visibleSidebarAgents<T extends { agent_class?: string; name?: string }>(agents: T[]): T[] {
  return agents.filter((agent) => agent.agent_class !== 'internal_system' || agent.name !== '__system_hr__');
}

interface AppSidebarProps {
  user: any;
  theme: 'dark' | 'light';
  /** True while the sidebar is a closed panel (phones, or one colleague); false when it is showing. */
  isSidebarCollapsed: boolean;
  /** Closes the panel. Only offered while `overlay` is set. */
  onToggleSidebar: () => void;
  /** The sidebar is a panel over the page (phones, or one colleague), so it gets a close button. */
  overlay?: boolean;
  agents: any[];
  /** The colleague list is still loading: no "nobody here yet" note. */
  agentsLoading?: boolean;
  tenants: { id: string; name: string; is_active?: boolean }[];
  companiesLoaded?: boolean;
  currentTenant: string;
  onSwitchTenant: (tenantId: string) => void;
  isChinese: boolean;
  onToggleTheme: () => void;
  onOpenNotifications: () => void;
  unreadCount: number;
  accountMenuRef: RefObject<HTMLDivElement | null>;
  showAccountMenu: boolean;
  onToggleAccountMenu: () => void;
  onCloseAccountMenu?: () => void;
  onToggleLang: () => void;
  onOpenAccountSettings: () => void;
  onLogout: () => void;
  versionDisplay: ReactNode;
  hrAgent?: HrAgentInfo | null;
}

// v3 (design.html "组件"): the colleague list is 248px; on phones it is a separate full-screen view.
export const COMPACT_SIDEBAR_MAX_WIDTH = 760;

export function isCompactSidebarViewport(width: number): boolean {
  return Number.isFinite(width) && width <= COMPACT_SIDEBAR_MAX_WIDTH;
}

const ACTIVE_AGENT_RE = /^\/agents\/([^/?#]+)/;

function getActiveAgentId(pathname: string): string | null {
  const match = pathname.match(ACTIVE_AGENT_RE);
  const value = match?.[1];
  if (!value || value === 'new') return null;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function sidebarTime(timestamp: string, yesterday: string): string {
  const messageDate = new Date(timestamp);
  if (!Number.isFinite(messageDate.getTime())) return '';
  const now = new Date();
  if (messageDate.toDateString() === now.toDateString()) {
    return `${String(messageDate.getHours()).padStart(2, '0')}:${String(messageDate.getMinutes()).padStart(2, '0')}`;
  }
  now.setDate(now.getDate() - 1);
  return messageDate.toDateString() === now.toDateString() ? yesterday : `${messageDate.getMonth() + 1}-${messageDate.getDate()}`;
}

/** Rows that need the member float to the top, then failed, then running (design.html rosterPane). */
const STATE_RANK = { waiting: 0, failed: 1, running: 2 } as const;

export default function AppSidebar({
  user,
  theme,
  isSidebarCollapsed,
  onToggleSidebar,
  overlay = false,
  agents,
  agentsLoading = false,
  tenants,
  companiesLoaded,
  currentTenant,
  onSwitchTenant,
  isChinese,
  onToggleTheme,
  onOpenNotifications,
  unreadCount,
  accountMenuRef,
  showAccountMenu,
  onToggleAccountMenu,
  onCloseAccountMenu,
  onToggleLang,
  onOpenAccountSettings,
  onLogout,
  versionDisplay,
}: AppSidebarProps) {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const activeAgentId = getActiveAgentId(location.pathname);

  // The bot is the way in (B3): My Assistant's own binding decides which bot
  // leads the list. The read shares the assistant cache the entry route uses,
  // so it adds no request once that page has loaded.
  const assistantTenantId = currentTenant || (user?.role === 'platform_admin' ? '' : user?.tenant_id) || '';
  const { data: assistantBinding, isLoading: isAssistantLoading } = useQuery({
    ...assistantBindingQuery(user?.id || null, assistantTenantId || null, user?.role || null),
    enabled: Boolean(user?.id && assistantTenantId),
  });
  const assistantAgentId = assistantBinding?.agent?.id || null;

  // Creation uses an ordinary conversation; the legacy HR system bot stays
  // outside the member's bot list.
  const orderedAgents = sortSidebarAgents(visibleSidebarAgents(agents), assistantAgentId);
  const sidebarAgentIds = new Set(orderedAgents.map(agent => String(agent.id)));
  const { data: conversations } = useSidebarConversations(user, currentTenant, sidebarAgentIds);
  const conversationByAgent = new Map(conversations?.map(row => [row.agent_id, row]));
  const rankOf = (agent: any) => {
    const state = isSidebarCollapsed ? null : conversationByAgent.get(String(agent.id))?.state;
    return state ? STATE_RANK[state] : 3;
  };
  const sortedAgents = orderedAgents
    .map((agent, index) => ({ agent, index, rank: rankOf(agent) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ agent }) => agent);
  const stateLabels = {
    running: t('v3Shell.state.running', 'Working'),
    waiting: t('v3Shell.state.waiting', 'Needs your decision'),
    failed: t('v3Shell.state.failed', 'Not finished'),
  };

  // Only active companies may ever be selected or shown as the current
  // workspace; a disabled selected company is simply not a valid selection.
  const activeTenants = tenants.filter((tenant) => isActiveCompany(tenant));
  const hasSelectedCompany = Boolean(currentTenant) && activeTenants.some((tenant) => tenant.id === currentTenant);
  const activeTenantName = activeTenants.find((tenant) => tenant.id === currentTenant)?.name
    // A platform admin with no company selected keeps that honest state: it
    // wins over the admin's own tenant_name (B2 r2). tenant_name is the label
    // only for the member's own company (members never load the inventory).
    || (user?.role === 'platform_admin' && !currentTenant
      ? t('layout.noCompanySelected', 'No company selected')
      : (user as { tenant_name?: string } | null)?.tenant_name
        || t('layout.myCompany', 'My Company'));

  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const onCloseAccountMenuRef = useRef(onCloseAccountMenu);
  useEffect(() => {
    onCloseAccountMenuRef.current = onCloseAccountMenu;
  });
  const accountMenuLocationRef = useRef<string | null>(null);
  const accountMenuLocationKey = `${location.pathname}${location.search}${location.hash}`;

  // Opening the account menu moves focus to its first action so keyboard users
  // Tab straight through it; Escape closes and returns focus to the trigger.
  useEffect(() => {
    if (!showAccountMenu || !onCloseAccountMenuRef.current) return;
    const firstItem = accountMenuRef.current?.querySelector<HTMLElement>('.account-dropdown-item');
    firstItem?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onCloseAccountMenuRef.current?.();
      menuTriggerRef.current?.focus();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [showAccountMenu, accountMenuRef]);

  // A route change (including browser history navigation, which carries no
  // outside mousedown) closes the menu instead of leaving it over a new page.
  useEffect(() => {
    if (accountMenuLocationRef.current === null) {
      accountMenuLocationRef.current = accountMenuLocationKey;
      return;
    }
    if (accountMenuLocationRef.current === accountMenuLocationKey) return;
    accountMenuLocationRef.current = accountMenuLocationKey;
    if (showAccountMenu) onCloseAccountMenuRef.current?.();
  }, [accountMenuLocationKey, showAccountMenu]);

  // An open panel (phones, one colleague, nobody) is a modal dialog: focus moves in when it opens and
  // Escape closes it. While the account menu is open, Escape belongs to the menu first.
  const panelOpen = overlay && !isSidebarCollapsed;
  const panelRef = useRef<HTMLDivElement | null>(null);
  const onClosePanelRef = useRef(onToggleSidebar);
  useEffect(() => {
    onClosePanelRef.current = onToggleSidebar;
  });
  useEffect(() => {
    if (panelOpen) panelRef.current?.focus();
  }, [panelOpen]);
  useEffect(() => {
    if (!panelOpen || showAccountMenu) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onClosePanelRef.current();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [panelOpen, showAccountMenu]);
  // Choosing the colleague you are already on does not change the location, so the panel closes on the click itself.
  const closePanelOnChoose = overlay ? onToggleSidebar : undefined;

  const footLink = ({ isActive }: { isActive: boolean }) => `v3-roster-foot-item${isActive ? ' active' : ''}`;

  return (
    <div
      ref={panelRef}
      className={`v3-roster${isSidebarCollapsed ? ' collapsed' : ''}${overlay ? ' is-overlay' : ''}`}
      role={panelOpen ? 'dialog' : 'navigation'}
      aria-modal={panelOpen ? true : undefined}
      aria-label={t('v3Shell.rosterLabel', 'Colleagues')}
      tabIndex={panelOpen ? -1 : undefined}
    >
      <div className="v3-roster-top">
        <div ref={accountMenuRef} className="v3-roster-brand-wrap">
          {showAccountMenu && (
            <div className="account-dropdown v3-roster-menu">
              <div className="account-dropdown-identity">
                <div className="v3-roster-menu-avatar"><IconUser size={16} stroke={1.75} /></div>
                <div className="account-dropdown-identity-copy">
                  <div className="account-dropdown-name">{user?.display_name || user?.email || t('nav.account', 'Account')}</div>
                  <div className="account-dropdown-role">{getAccountRoleLabel(user, t)}</div>
                </div>
              </div>
              <div className="account-dropdown-separator" />
              <button className="account-dropdown-item" onClick={onOpenAccountSettings}>
                <IconUser size={15} stroke={1.75} />
                <span>{isChinese ? '账户设置' : 'Account Settings'}</span>
              </button>
              {/* Kept where they are today until 我的设置 (settings slice) hosts them; the footer stays 资料, 新同事, 设置. */}
              <NavLink to="/local-agents" className="account-dropdown-item">
                <IconDeviceDesktop size={15} stroke={1.75} />
                <span>{t('nav.bridge', 'Local connection')}</span>
              </NavLink>
              <NavLink to="/connections" className="account-dropdown-item">
                <IconWorld size={15} stroke={1.75} />
                <span>{t('vault.title')}</span>
              </NavLink>
              <NavLink to="/scheduled-work" className="account-dropdown-item">
                <IconBell size={15} stroke={1.75} />
                <span>{t('memberSettings.schedules')}</span>
              </NavLink>
              {user && ['platform_admin', 'org_admin'].includes(user.role) && (
                <NavLink to="/enterprise/users" className="account-dropdown-item">
                  <IconBuilding size={15} stroke={1.75} />
                  <span>{t('nav.enterprise', 'Company Admin')}</span>
                </NavLink>
              )}
              {user?.role === 'platform_admin' && (
                <NavLink to="/admin/platform-settings" className="account-dropdown-item">
                  <IconSettings size={15} stroke={1.75} />
                  <span>{t('nav.platformSettings', 'Platform Settings')}</span>
                </NavLink>
              )}
              <button className="account-dropdown-item" onClick={onOpenNotifications}>
                <IconBell size={15} stroke={1.75} />
                <span>{t('nav.notifications', 'Notifications')}</span>
                {unreadCount > 0 && <span className="account-dropdown-count">{unreadCount > 99 ? '99+' : unreadCount}</span>}
              </button>
              <button className="account-dropdown-item" onClick={onToggleLang}>
                <IconWorld size={15} stroke={1.75} />
                <span>{isChinese ? 'English' : '中文'}</span>
              </button>
              {/* Stays here until 我的设置 › 显示 (settings slice) offers the theme choice. */}
              <button className="account-dropdown-item" onClick={onToggleTheme}>
                {theme === 'dark' ? <IconSun size={15} stroke={1.75} /> : <IconMoon size={15} stroke={1.75} />}
                <span>{t('nav.theme', 'Theme')}</span>
              </button>
              <div className="account-dropdown-separator" />
              <button className="account-dropdown-item account-dropdown-danger" onClick={onLogout}>
                <IconLogout size={15} stroke={1.75} />
                <span>{t('layout.logout', 'Logout')}</span>
              </button>
              {versionDisplay && (
                <>
                  <div className="account-dropdown-separator" />
                  <div className="account-dropdown-version">{versionDisplay}</div>
                </>
              )}
            </div>
          )}
          <button
            type="button"
            className="v3-roster-brand"
            onClick={onToggleAccountMenu}
            ref={menuTriggerRef}
            aria-expanded={showAccountMenu}
            aria-haspopup="menu"
            title={t('nav.account', 'Account')}
          >
            <span className="v3-roster-mark" aria-hidden="true"><IconHexagonFilled size={14} /></span>
            <span className="v3-roster-brand-name">HiveClaw</span>
            {unreadCount > 0 && <span className="v3-roster-unread" aria-hidden="true" />}
            <IconChevronDown size={14} stroke={1.75} className="v3-roster-brand-chevron" aria-hidden="true" />
          </button>
        </div>
        {overlay && (
          <button
            type="button"
            className="ui-icon-btn v3-roster-close"
            onClick={onToggleSidebar}
            aria-label={t('v3Shell.closeRoster', 'Close')}
          >
            <IconX size={17} stroke={1.75} aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="v3-roster-workspace">
        <span className="v3-sr-only">{t('nav.currentWorkspace', 'Workspace')}</span>
        {user?.role === 'platform_admin' && activeTenants.length === 0 && (tenants.length > 0 || companiesLoaded) ? (
          // The inventory answered and nothing is active — zero companies
          // returned, or every known company disabled: say so plainly. The
          // account menu's Platform Settings entry stays reachable for
          // reactivation.
          <span className="v3-roster-workspace-name">{t('layout.noActiveCompany', 'No active company available')}</span>
        ) : user?.role === 'platform_admin' && (activeTenants.length > 1 || !hasSelectedCompany) && activeTenants.length > 0 ? (
          <select
            value={hasSelectedCompany ? currentTenant : ''}
            onChange={e => onSwitchTenant(e.target.value)}
            aria-label={t('layout.switchTenant', 'Switch company')}
            className="sidebar-workspace-select v3-roster-workspace-select"
          >
            {!hasSelectedCompany && (
              <option value="" disabled>{t('layout.selectCompanyPlaceholder', 'Select a company…')}</option>
            )}
            {activeTenants.map(tn => (
              <option key={tn.id} value={tn.id}>{tn.name}</option>
            ))}
          </select>
        ) : (
          <span className="v3-roster-workspace-name">{activeTenantName}</span>
        )}
      </div>

      <div className="v3-roster-label">{t('v3Shell.rosterLabel', 'Colleagues')}</div>
      <div className="v3-roster-list">
        {sortedAgents.map((agent) => {
          const badge = getAgentBadgeStatus(agent);
          const sourceBadge = getAgentSourceBadge(agent, t, user);
          const conversation = isSidebarCollapsed ? undefined : conversationByAgent.get(String(agent.id));
          const state = conversation?.state;
          const secondLine = state ? stateLabels[state] : conversation?.preview;
          const time = conversation?.last_message_at
            ? sidebarTime(conversation.last_message_at, t('layout.sidebarConversation.yesterday', 'Yesterday')) : '';
          const previewId = secondLine ? `sidebar-agent-preview-${agent.id}` : undefined;
          const isAssistant = String(agent.id) === assistantAgentId;
          const name = isAssistant
            ? assistantNameForDisplay(agent.name, t('assistant.title')) || t('assistant.title')
            : assistantNameForDisplay(agent.name, t('assistant.title', 'My Assistant'));
          const avatarChar = (name.replace(/^(?:\s*\[[^\]]*\])+/, '').match(/[\p{L}\p{N}]/u)?.[0] || '?').toUpperCase();
          const isAgentRowActive = String(activeAgentId || '') === String(agent.id);
          // B5: opening a bot opens its conversation (#chat is the workbench),
          // or a fresh one when it has none. Operator-only bots keep their
          // managed entry; local-runtime bots keep the management landing
          // (their channel does not use chat sessions).
          const botEntry = sidebarAgentLink(agent);
          // A single row cannot change order; hold a larger list until its binding settles.
          return (
            <NavLink
              key={agent.id}
              to={botEntry}
              className={() => `v3-roster-row${isAgentRowActive ? ' on' : ''}`}
              title={name}
              aria-label={t('layout.openNamed', 'Open {{name}}', { name })}
              aria-describedby={previewId}
              onClick={closePanelOnChoose}
              style={{ visibility: isAssistantLoading && orderedAgents.length > 1 ? 'hidden' : undefined }}
            >
              <span className="v3-roster-avatar">
                <Avatar id={String(agent.id)} name={avatarChar} tone={isAssistant ? 'ink' : undefined} />
                {badge && <span className={`v3-roster-avatar-badge ${badge}`} />}
              </span>
              <span className="v3-roster-main">
                <span className="v3-roster-top-line">
                  <span className="v3-roster-name">{name}</span>
                  {sourceBadge && <span className="v3-roster-source">{sourceBadge}</span>}
                  {time && <time className="v3-roster-time" dateTime={conversation?.last_message_at ?? undefined}>{time}</time>}
                </span>
                {secondLine && (
                  <span id={previewId} className="v3-roster-sub" data-state={state ?? undefined}>
                    {state === 'running' && <i className="v3-dot is-run ui-breathe" aria-hidden="true" />}
                    {state === 'waiting' && <i className="v3-dot is-honey" aria-hidden="true" />}
                    {secondLine}
                  </span>
                )}
              </span>
            </NavLink>
          );
        })}
        {agents.length === 0 && !agentsLoading && (
          <div className="v3-roster-empty">{t('nav.noEmployees', 'No digital employees yet')}</div>
        )}
      </div>

      <div className="v3-roster-foot">
        <NavLink to="/knowledge" className={footLink} onClick={closePanelOnChoose}>
          <IconBooks size={16} stroke={1.75} aria-hidden="true" />
          <span>{t('v3Shell.library', 'Library')}</span>
        </NavLink>
        {user && (
          <div data-testid="sidebar-create-agent-block" className="v3-roster-foot-block">
            <button
              type="button"
              className="v3-roster-foot-item"
              title={t('v3Shell.newColleagueTitle', 'Create a new colleague')}
              onClick={() => {
                closePanelOnChoose?.();
                navigate('/');
              }}
            >
              <IconUsers size={16} stroke={1.75} aria-hidden="true" />
              <span>{t('v3Shell.newColleague', 'New colleague')}</span>
            </button>
          </div>
        )}
        <NavLink to="/settings" className={footLink} onClick={closePanelOnChoose}>
          <IconAdjustmentsHorizontal size={16} stroke={1.75} aria-hidden="true" />
          <span>{t('nav.settings', 'Settings')}</span>
        </NavLink>
      </div>
    </div>
  );
}
