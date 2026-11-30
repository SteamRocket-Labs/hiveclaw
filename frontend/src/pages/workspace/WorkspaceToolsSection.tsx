import { lazy, Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';

import './WorkspaceToolsSection.css';

export {
  ToolConfigSecretListField,
  countToolConfigListValues,
  getWorkspaceProviderAuthDisplay,
  getWorkspaceToolGovernanceState,
  isExtensionOrAddonTool,
  normalizeToolConfigListValue,
  resolveWorkspaceToolCapability,
  sortWorkspaceToolsForDisplay,
} from './workspaceToolsModel';

const WorkspaceGlobalToolsView = lazy(() => import('./WorkspaceGlobalToolsView'));
const WorkspaceMcpServersView = lazy(() => import('./WorkspaceMcpServersView'));
const WorkspaceCustomApiView = lazy(() => import('./WorkspaceCustomApiView'));
const WorkspaceAgentInstalledToolsView = lazy(() => import('./WorkspaceAgentInstalledToolsView'));

type WorkspaceToolsView = 'global' | 'mcp-servers' | 'custom-api' | 'agent-installed';

export default function WorkspaceToolsSection({
  selectedTenantId,
  defaultView = 'global',
}: {
  selectedTenantId: string;
  defaultView?: WorkspaceToolsView;
}) {
  const { t } = useTranslation();
  const [activeView, setActiveView] = useState<WorkspaceToolsView>(defaultView);
  const [mcpImportVersion, setMcpImportVersion] = useState(0);
  const tabs: Array<[WorkspaceToolsView, string]> = [
    ['global', t('v3Admin.connections.subtabCatalog', 'Available connections')],
    ['mcp-servers', t('v3Admin.connections.subtabConnected', 'Connected services')],
    ['custom-api', t('v3Admin.connections.subtabCustomApi', 'Custom connectors')],
    ['agent-installed', t('enterprise.tools.agentInstalled', 'Employee-Added')],
  ];

  return (
    <div>
      <div className="ws-tools-tabs">
        {tabs.map(([key, label]) => (
          <button key={key} type="button" onClick={() => setActiveView(key)} className={`ws-tools-tab ${activeView === key ? 'active' : ''}`}>
            {label}
          </button>
        ))}
      </div>
      <Suspense fallback={<div className="ws-tools-empty" role="status">{t('common.loading', 'Loading...')}</div>}>
        {activeView === 'global' ? <WorkspaceGlobalToolsView selectedTenantId={selectedTenantId} onMcpImported={() => {
          setMcpImportVersion((version) => version + 1);
          setActiveView('mcp-servers');
        }} /> : null}
        {activeView === 'mcp-servers' ? <WorkspaceMcpServersView key={mcpImportVersion} selectedTenantId={selectedTenantId} /> : null}
        {activeView === 'custom-api' ? <WorkspaceCustomApiView selectedTenantId={selectedTenantId} /> : null}
        {activeView === 'agent-installed' ? <WorkspaceAgentInstalledToolsView selectedTenantId={selectedTenantId} /> : null}
      </Suspense>
    </div>
  );
}
