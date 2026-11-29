import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { IconDeviceLaptop } from '@tabler/icons-react';

import { extensionsApi } from '../../api/domains/extensions';
import { localBridgeApi } from '../../api/domains/localBridge';
import TenantFeishuSettings from '../../components/TenantFeishuSettings';
import { CountBadge, Tabs } from '../../components/ui';
import WorkspaceAIAssetsSection from './WorkspaceAIAssetsSection';
import WorkspaceCapabilityFactorsSection from './WorkspaceCapabilityFactorsSection';
import WorkspaceExtensionCatalogSection from './WorkspaceExtensionCatalogSection';
import WorkspaceSkillsSection from './WorkspaceSkillsSection';
import WorkspaceSubagentsSection from './WorkspaceSubagentsSection';
import WorkspaceToolsSection from './WorkspaceToolsSection';
import './WorkspaceExtensionsSection.css';

type WorkspaceExtensionsSectionProps = {
  selectedTenantId: string;
};

type PrimaryConnectionTab = 'mcp' | 'catalog' | 'skills' | 'chat' | 'local';
type LegacySubview = 'assets' | 'subagents' | 'factors';
type WorkspaceExtensionSubview = PrimaryConnectionTab | LegacySubview;

const VALID_SUBVIEWS = new Set<string>([
  'mcp',
  'catalog',
  'skills',
  'chat',
  'local',
  'assets',
  'subagents',
  'factors',
]);

function serviceMark(name: string): string {
  const trimmed = name.trim();
  return trimmed ? trimmed.slice(0, 1).toUpperCase() : '?';
}

export default function WorkspaceExtensionsSection({ selectedTenantId }: WorkspaceExtensionsSectionProps) {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const initialSubview = searchParams.get('view') ?? 'mcp';
  const [activeSubview, setActiveSubview] = useState<WorkspaceExtensionSubview>(
    VALID_SUBVIEWS.has(initialSubview) ? (initialSubview as WorkspaceExtensionSubview) : 'mcp',
  );

  const { data: extReviews = [] } = useQuery({
    queryKey: ['v3-admin-ext-reviews', selectedTenantId],
    queryFn: () => extensionsApi.listExternalCapabilityReviews(),
    retry: false,
  });

  const { data: mcpServers = [] } = useQuery({
    queryKey: ['v3-admin-mcp-servers', selectedTenantId],
    queryFn: () => extensionsApi.listEnterpriseMcpServers(),
    enabled: activeSubview === 'mcp',
    retry: false,
  });

  const { data: localConnData } = useQuery({
    queryKey: ['v3-admin-local-connections', selectedTenantId],
    queryFn: () => localBridgeApi.listConnections(),
    enabled: activeSubview === 'local',
    retry: false,
  });

  const pendingReviewsCount = Array.isArray(extReviews)
    ? extReviews.filter((r) => r.status === 'pending' || r.status === 'staged').length
    : 0;
  const localConnections = localConnData?.connections ?? [];

  const primaryTabs = [
    { value: 'mcp' as const, label: t('v3Admin.connections.tabConnections', 'Connections') },
    {
      value: 'catalog' as const,
      label: (
        <>
          {t('v3Admin.connections.tabPending', 'Pending Review')}
          <CountBadge count={pendingReviewsCount} />
        </>
      ),
    },
    { value: 'skills' as const, label: t('v3Admin.connections.tabSkills', 'Skills') },
    { value: 'chat' as const, label: t('v3Admin.connections.tabChat', 'Chat Apps') },
    { value: 'local' as const, label: t('v3Admin.connections.tabLocal', 'Local Bridge') },
  ];

  const isLegacyView = activeSubview === 'assets' || activeSubview === 'subagents' || activeSubview === 'factors';

  return (
    <section className="v3a-sec workspace-extensions-section" style={{ gap: 18 }} data-testid="workspace-extensions-section">
      <div className="v3a-pg-title">
        <h2>{t('v3Admin.connections.title', 'Company Connections')}</h2>
        <p>{t('v3Admin.connections.subtitle', 'External systems connected to your company. Company accounts are available to all digital employees unless turned off per employee.')}</p>
      </div>

      <div className="v3a-tab-row">
        <Tabs
          items={primaryTabs}
          value={isLegacyView ? 'mcp' : activeSubview}
          onChange={(next) => setActiveSubview(next)}
          aria-label={t('v3Admin.connections.title', 'Company Connections')}
        />
      </div>

      <div className="workspace-extensions-body">
        {activeSubview === 'mcp' && (
          <div className="v3a-sec" style={{ gap: 18 }} data-testid="workspace-extensions-mcp-view">
            {Array.isArray(mcpServers) && mcpServers.length > 0 && (
              <div className="v3a-table-wrap">
                <table className="ui-table">
                  <thead>
                    <tr>
                      <th>{t('v3Admin.connections.colConnection', 'Connection')}</th>
                      <th>{t('v3Admin.connections.colTransport', 'Transport')}</th>
                      <th>{t('v3Admin.connections.colAgents', 'Enabled employees')}</th>
                      <th>{t('v3Admin.connections.colTools', 'Tools')}</th>
                      <th>{t('v3Admin.connections.colStatus', 'Status')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {mcpServers.map((server) => {
                      const isPending = server.status === 'pending' || server.auth_status === 'pending';
                      return (
                        <tr key={server.id}>
                          <td>
                            <span className="v3a-person">
                              <span className="v3a-svc" aria-hidden="true">{serviceMark(server.name)}</span>
                              <b>{server.name}</b>
                            </span>
                          </td>
                          <td><span className="v3a-meta">{server.transport || '—'}</span></td>
                          <td><span className="v3a-meta">{server.agent_count}</span></td>
                          <td><span className="v3a-meta">{server.tool_count}</span></td>
                          <td>
                            <span className={`ui-chip ${isPending ? 'ui-chip-warning' : 'ui-chip-success'}`}>
                              {isPending
                                ? t('v3Admin.connections.statusPending', 'Needs review')
                                : t('v3Admin.connections.statusOk', 'Active')}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <WorkspaceToolsSection selectedTenantId={selectedTenantId} />
          </div>
        )}

        {activeSubview === 'catalog' && (
          <div className="v3a-sec" data-testid="workspace-extensions-catalog-view">
            <p className="v3a-meta">{t('v3Admin.connections.pendingIntro', 'Member connection requests and imported skills/extensions require your approval before use.')}</p>
            <WorkspaceExtensionCatalogSection />
          </div>
        )}

        {activeSubview === 'skills' && (
          <div data-testid="workspace-extensions-skills-view">
            <WorkspaceSkillsSection />
          </div>
        )}

        {activeSubview === 'chat' && (
          <div className="v3a-sec" data-testid="workspace-extensions-chat-view">
            <p className="v3a-meta">{t('v3Admin.connections.chatIntro', 'Configure Feishu and other chat integrations so members can reach digital employees there.')}</p>
            <TenantFeishuSettings selectedTenantId={selectedTenantId} />
          </div>
        )}

        {activeSubview === 'local' && (
          <div className="v3a-sec" data-testid="workspace-extensions-local-view">
            <div className="v3a-list">
              <div className="v3a-li top">
                <span className="v3a-li-ic" aria-hidden="true"><IconDeviceLaptop size={16} stroke={1.75} /></span>
                <div className="v3a-li-main">
                  <b>{t('v3Admin.connections.localTitle', 'Connected local computers')}</b>
                  <span className="v3a-meta">
                    {t('v3Admin.connections.localDesc', 'Members can delegate tasks to Claude Code or Codex on their computer via Hive Connect. A company-wide toggle API is not available yet; connected devices are shown below.')}
                  </span>
                </div>
                <div className="v3a-li-end">
                  <Link to="/local-agents" className="btn btn-sm">
                    {t('v3Admin.connections.localOpenPage', 'Open Local Agents')}
                  </Link>
                </div>
              </div>
              {localConnections.length === 0 ? (
                <div className="v3a-li-empty">{t('v3Admin.connections.localEmpty', 'No local devices are connected yet.')}</div>
              ) : (
                localConnections.map((conn) => {
                  const online = conn.presence_status === 'online';
                  return (
                    <div key={conn.id} className="v3a-li">
                      <span className="v3a-li-ic" aria-hidden="true"><IconDeviceLaptop size={16} stroke={1.75} /></span>
                      <div className="v3a-li-main">
                        <b>{conn.device_name || conn.client_kind}</b>
                        <span className="v3a-meta">{conn.runtime_kind || conn.client_kind}</span>
                      </div>
                      <div className="v3a-li-end">
                        <span className={`ui-presence${online ? ' on' : ''}`}>
                          <i aria-hidden="true" />
                          {online
                            ? t('v3Admin.connections.localOnline', 'Online')
                            : t('v3Admin.connections.localOffline', 'Offline')}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {activeSubview === 'assets' && (
          <div data-testid="workspace-extensions-assets-view">
            <WorkspaceAIAssetsSection selectedTenantId={selectedTenantId} />
          </div>
        )}

        {activeSubview === 'subagents' && (
          <div data-testid="workspace-extensions-subagents-view">
            <WorkspaceSubagentsSection />
          </div>
        )}

        {activeSubview === 'factors' && (
          <div data-testid="workspace-extensions-factors-view">
            <WorkspaceCapabilityFactorsSection />
          </div>
        )}
      </div>
    </section>
  );
}
