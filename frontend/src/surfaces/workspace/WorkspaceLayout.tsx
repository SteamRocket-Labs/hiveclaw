import type { ReactNode } from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  IconBook,
  IconBuilding,
  IconChevronLeft,
  IconCpu,
  IconList,
  IconPlugConnected,
  IconRobot,
  IconShieldCheck,
  IconUsers,
} from '@tabler/icons-react';

import { agentApi } from '../../api/domains/agents';
import { companyKnowledgeApi } from '../../api/domains/companyKnowledge';
import { enterpriseApi } from '../../api/domains/enterprise';
import { extensionsApi } from '../../api/domains/extensions';
import { usersApi } from '../../api/domains/users';
import { CountBadge } from '../../components/ui';
import { useAuthStore } from '../../stores';
import { workspaceNavItemsForRole, type WorkspaceNavTab } from './sections';

import './WorkspaceLayout.css';

const NAV_ICONS: Record<WorkspaceNavTab, ReactNode> = {
  users: <IconUsers size={16} stroke={1.75} />,
  digital_employees: <IconRobot size={16} stroke={1.75} />,
  llm: <IconCpu size={16} stroke={1.75} />,
  extensions: <IconPlugConnected size={16} stroke={1.75} />,
  knowledge: <IconBook size={16} stroke={1.75} />,
  approvals: <IconShieldCheck size={16} stroke={1.75} />,
  audit: <IconList size={16} stroke={1.75} />,
  info: <IconBuilding size={16} stroke={1.75} />,
};

const PENDING_REVIEW_STATUSES = new Set([
  'submitted',
  'in_review',
  'changes_requested',
  'publish_failed',
]);

function readSelectedTenantId(fallback?: string | null): string {
  try {
    if (typeof localStorage?.getItem === 'function') {
      const stored = localStorage.getItem('current_tenant_id');
      if (stored) return stored;
    }
  } catch {
    // SSR or restricted storage
  }
  return fallback || '';
}

export default function WorkspaceLayout() {
  const { t } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const role = user?.role;
  const selectedTenantId = readSelectedTenantId(user?.tenant_id);
  const isAdmin = role === 'org_admin' || role === 'platform_admin';

  const { data: stats } = useQuery({
    queryKey: ['enterprise-stats', selectedTenantId],
    queryFn: () => enterpriseApi.getStats(selectedTenantId || undefined),
    enabled: isAdmin,
    retry: false,
  });

  const { data: users = [] } = useQuery({
    queryKey: ['v3-admin-nav-users', selectedTenantId],
    queryFn: () => usersApi.list(selectedTenantId || undefined),
    enabled: isAdmin,
    retry: false,
  });

  const { data: pendingRetirements = [] } = useQuery({
    queryKey: ['agent-retirement-pending', selectedTenantId],
    queryFn: () => agentApi.listPendingRetirement(selectedTenantId || undefined),
    enabled: isAdmin,
    retry: false,
  });

  const { data: knowledgeReviews = [] } = useQuery({
    queryKey: ['v3-admin-nav-knowledge-reviews', selectedTenantId],
    queryFn: () => companyKnowledgeApi.listReviews(),
    enabled: isAdmin,
    retry: false,
  });

  const { data: extReviews = [] } = useQuery({
    queryKey: ['v3-admin-nav-ext-reviews', selectedTenantId],
    queryFn: () => extensionsApi.listExternalCapabilityReviews(),
    enabled: isAdmin,
    retry: false,
  });

  const pendingOffboardingCount = Array.isArray(users)
    ? users.filter((u) => !u.is_active && (u.agents_count ?? 0) > 0).length
    : 0;
  const pendingRetirementCount = Array.isArray(pendingRetirements) ? pendingRetirements.length : 0;
  const pendingConnectionsCount = Array.isArray(extReviews)
    ? extReviews.filter((r) => r.status === 'pending' || r.status === 'staged').length
    : 0;
  const pendingKnowledgeCount = Array.isArray(knowledgeReviews)
    ? knowledgeReviews.filter((r) => PENDING_REVIEW_STATUSES.has(r.status)).length
    : 0;
  const pendingRulesCount = typeof stats?.pending_approvals === 'number' ? stats.pending_approvals : 0;

  const badgeCounts: Partial<Record<WorkspaceNavTab, number>> = {
    users: pendingOffboardingCount,
    digital_employees: pendingRetirementCount,
    extensions: pendingConnectionsCount,
    knowledge: pendingKnowledgeCount,
    approvals: pendingRulesCount,
  };

  const navItems = workspaceNavItemsForRole(role);
  const topNavItems = navItems.filter((item) => !item.bottom);
  const bottomNavItems = navItems.filter((item) => item.bottom);

  const navLabelForTab = (tab: WorkspaceNavTab): string => {
    switch (tab) {
      case 'users': return t('v3Admin.nav.users', 'Members & Login');
      case 'digital_employees': return t('v3Admin.nav.digitalEmployees', 'Digital Employees');
      case 'llm': return t('v3Admin.nav.modelsAndBudget', 'Models & Budget');
      case 'extensions': return t('v3Admin.nav.connections', 'Company Connections');
      case 'knowledge': return t('v3Admin.nav.knowledge', 'Company Knowledge');
      case 'approvals': return t('v3Admin.nav.rules', 'Rules');
      case 'audit': return t('v3Admin.nav.audit', 'Audit Log');
      case 'info': return t('v3Admin.nav.companyInfo', 'Company Info');
    }
  };

  const memberCount = stats?.total_users ?? (Array.isArray(users) && users.length > 0 ? users.length : null);
  const roleSubtitle = role === 'platform_admin'
    ? t('v3Admin.shell.rolePlatformAdmin', 'You are a platform admin')
    : t('v3Admin.shell.roleAdmin', 'You are an admin');
  const subtitleParts = [
    user?.tenant_name || '',
    memberCount != null ? t('v3Admin.shell.memberCount', '{{count}} members', { count: memberCount }) : '',
    roleSubtitle,
  ].filter(Boolean);

  return (
    <div className="v3a-shell">
      <header className="v3a-head">
        <span className="v3a-brand" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 2.4 20.3 7.2v9.6L12 21.6 3.7 16.8V7.2L12 2.4z" />
          </svg>
        </span>
        <span className="v3a-title">
          <b>{t('v3Admin.shell.title', 'Company Console')}</b>
          <span className="v3a-meta">{subtitleParts.join(' · ')}</span>
        </span>
        <span className="v3a-tools">
          <Link to="/" className="btn btn-ghost btn-sm" data-label-key="nav.backToApp">
            <IconChevronLeft size={15} stroke={1.75} />
            {t('v3Admin.shell.backToChat', 'Back to chat')}
          </Link>
        </span>
      </header>

      <div className="v3a-body">
        <nav className="v3a-nav" aria-label={t('v3Admin.shell.navLabel', 'Company console sections')}>
          {topNavItems.map((item) => {
            const count = badgeCounts[item.tab] ?? 0;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) => `v3a-nav-link${isActive ? ' active' : ''}`}
                data-label-key={item.labelKey}
              >
                <span className="v3a-nav-icon" aria-hidden="true">{NAV_ICONS[item.tab]}</span>
                <span>{navLabelForTab(item.tab)}</span>
                <CountBadge count={count} className="v3a-nav-badge" />
              </NavLink>
            );
          })}
          {bottomNavItems.length > 0 && <span className="v3a-nav-gap" aria-hidden="true" />}
          {bottomNavItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) => `v3a-nav-link${isActive ? ' active' : ''}`}
              data-label-key={item.labelKey}
            >
              <span className="v3a-nav-icon" aria-hidden="true">{NAV_ICONS[item.tab]}</span>
              <span>{navLabelForTab(item.tab)}</span>
            </NavLink>
          ))}
        </nav>

        <main className="v3a-main main-content">
          <div className="v3a-col">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
