import { Navigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

import { useAuthStore } from '../stores';
import {
  canRoleAccessWorkspaceSection,
  WORKSPACE_DEFAULT_PATH,
  type WorkspaceSettingsSectionTab,
} from '../surfaces/workspace/sections';
import EnterpriseSettings from './EnterpriseSettings';

type ControlPlaneTab = WorkspaceSettingsSectionTab;

interface ControlPlaneProps {
  tab: ControlPlaneTab;
}

// Page header copy for the sections that are not v3-native; the v3-native ones
// (V3_NATIVE_TABS) own their title inside EnterpriseSettings.
const SECTION_COPY: Partial<Record<ControlPlaneTab, { title: string; description: string }>> = {
  hr: {
    title: 'Agent Governance',
    description: 'HR Agent setup and employee creation policy.',
  },
  memory: {
    title: 'Memory Governance',
    description: 'Agent memory retention, hygiene, and governed writes.',
  },
  guard_policy: {
    title: 'Action Guardrails',
    description: 'Business-level company backstops for employee actions and outbound effects.',
  },
  org: {
    title: 'Organization Structure',
    description: 'Departments, members, Feishu runtime readiness, and company directory shape.',
  },
  quotas: {
    title: 'Quotas',
    description: 'Default employee token quotas, trigger caps, and company-level usage boundaries.',
  },
  runtime_budgets: {
    title: 'Runtime Protection',
    description: 'Company-level limits that take priority over the platform defaults.',
  },
  invites: {
    title: 'Invitation Codes',
    description: 'Company invites and controlled onboarding into this tenant.',
  },
};

const V3_NATIVE_TABS = new Set<ControlPlaneTab>([
  'users',
  'digital_employees',
  'llm',
  'extensions',
  'approvals',
  'audit',
  'info',
]);

export default function ControlPlane({ tab }: ControlPlaneProps) {
  const { t } = useTranslation();
  const role = useAuthStore((state) => state.user?.role);
  const section = SECTION_COPY[tab];

  if (!canRoleAccessWorkspaceSection(role, tab)) {
    return <Navigate to={WORKSPACE_DEFAULT_PATH} replace />;
  }

  if (V3_NATIVE_TABS.has(tab)) {
    return (
      <div className="v3a-section-host">
        <EnterpriseSettings forcedTab={tab} hideTabs chrome="embedded" />
      </div>
    );
  }

  if (!section) return <Navigate to={WORKSPACE_DEFAULT_PATH} replace />;

  return (
    <div className="workbench-page control-plane-page">
      <div className="workbench-hero compact">
        <div>
          <h1 className="page-title">{t(`controlPlane.sections.${tab}.title`, section.title)}</h1>
          <p className="page-subtitle">{t(`controlPlane.sections.${tab}.description`, section.description)}</p>
        </div>
      </div>
      <section className="workbench-panel control-plane-section-panel">
        <EnterpriseSettings forcedTab={tab} hideTabs chrome="embedded" />
      </section>
    </div>
  );
}
