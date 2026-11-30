import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { agentApi } from '../../api/domains/agents';
import { assistantApi } from '../../api/domains/assistant';
import { usersApi } from '../../api/domains/users';
import { useAuthStore } from '../../stores';
import type { Agent } from '../../types';
import { agentNameForDisplay } from '../../utils/agentNameForDisplay';
import { localizeMcpAuthStatus, localizeMcpServerStatus } from '../../utils/builtinCatalogDisplay';
import { assistantNameForSharedDisplay } from '../assistant/assistantScope';

import {
  extensionsApi,
  type EnterpriseMcpMetadataTool,
  type McpServerRecord,
} from '../../api/domains/extensions';
import { McpMetadataReviewPanel } from './WorkspaceMcpMetadataReview';
import type { WorkspaceToolsViewProps } from './workspaceToolsModel';

const McpOAuthSettings = lazy(() => import('../../components/McpOAuthSettings'));

const MCP_STATUS_COLORS: Record<string, string> = {
  connected: 'var(--success)',
  pending_review: 'var(--warning)', needs_auth: 'var(--warning)',
  expired: 'var(--warning)',
  failed: 'var(--error)',
  error: 'var(--error)',
  disabled: 'var(--text-tertiary)',
};

export default function WorkspaceMcpServersView({ selectedTenantId }: WorkspaceToolsViewProps) {
  const { t } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const [oauthServerId, setOauthServerId] = useState<string | null>(null);
  const [servers, setServers] = useState<McpServerRecord[]>([]);
  const [agentMetaById, setAgentMetaById] = useState<Map<string, { agentType?: string; ownerName?: string | null }>>(() => new Map());
  const [viewerAssistantId, setViewerAssistantId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [openServerId, setOpenServerId] = useState<string | null>(null);
  const [metadataTools, setMetadataTools] = useState<EnterpriseMcpMetadataTool[]>([]);
  const [metadataLoading, setMetadataLoading] = useState(false);
  const [metadataError, setMetadataError] = useState<string | null>(null);
  const [busyTool, setBusyTool] = useState<string | null>(null);
  const requestVersion = useRef(0);
  const metadataVersion = useRef(0);

  const load = useCallback(async () => {
    const version = ++requestVersion.current;
    try {
      const tenantScope = selectedTenantId || user?.tenant_id || undefined;
      const [data, agents, users, binding] = await Promise.all([
        extensionsApi.listEnterpriseMcpServers(),
        typeof agentApi?.list === 'function'
          ? agentApi.list(tenantScope, { includeDeactivated: true }).catch(() => [] as Agent[])
          : Promise.resolve([] as Agent[]),
        typeof usersApi?.list === 'function'
          ? usersApi.list(tenantScope).catch(() => [])
          : Promise.resolve([]),
        user?.id && tenantScope && typeof assistantApi?.get === 'function'
          ? assistantApi.get({ expected_user_id: user.id, expected_tenant_id: tenantScope }).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (version === requestVersion.current) {
        const userById = new Map<string, { display_name?: string; username?: string; email?: string }>(
          (Array.isArray(users) ? users : []).map((item: any) => [item.id, item]),
        );
        const meta = new Map<string, { agentType?: string; ownerName?: string | null }>();
        for (const item of Array.isArray(agents) ? agents : []) {
          const ownerId = item.owner_user_id || item.creator_id;
          const owner = ownerId ? userById.get(ownerId) : undefined;
          meta.set(item.id, {
            agentType: item.agent_type,
            ownerName: owner?.display_name || owner?.username || owner?.email || null,
          });
        }
        setAgentMetaById(meta);
        setViewerAssistantId(binding?.agent?.id ?? null);
        setServers(data);
      }
    } catch {
      if (version === requestVersion.current) setServers([]);
    } finally {
      if (version === requestVersion.current) setLoaded(true);
    }
  }, [selectedTenantId, user?.id, user?.tenant_id]);

  useEffect(() => {
    setOauthServerId(null);
    setLoaded(false);
    void load();
    return () => {
      requestVersion.current += 1;
      metadataVersion.current += 1;
    };
  }, [load]);

  const toggleMetadata = useCallback(async (serverId: string) => {
    if (openServerId === serverId) {
      metadataVersion.current += 1;
      setOpenServerId(null);
      return;
    }
    const version = ++metadataVersion.current;
    setOpenServerId(serverId);
    setMetadataTools([]);
    setMetadataError(null);
    setMetadataLoading(true);
    try {
      const tools = await extensionsApi.listEnterpriseMcpServerTools(serverId);
      if (version === metadataVersion.current) setMetadataTools(tools);
    } catch (error) {
      if (version === metadataVersion.current) {
        setMetadataError(error instanceof Error ? error.message : 'Failed to load MCP metadata.');
      }
    } finally {
      if (version === metadataVersion.current) setMetadataLoading(false);
    }
  }, [openServerId]);

  const reviewMetadata = useCallback(async (
    tool: EnterpriseMcpMetadataTool,
    decision: 'approve' | 'reject',
    canonicalDescription: string,
  ): Promise<boolean> => {
    if (!openServerId) return false;
    setBusyTool(tool.tool_id);
    setMetadataError(null);
    try {
      await extensionsApi.reviewEnterpriseMcpServerToolMetadata(openServerId, tool.tool_name, {
        decision,
        expected_fingerprint: tool.metadata_fingerprint,
        ...(decision === 'approve' && (canonicalDescription.trim() !== tool.canonical_description.trim() || tool.trust_tier === 'admin_approved') ? { canonical_description: canonicalDescription.trim() } : {}),
      });
      setMetadataTools(await extensionsApi.listEnterpriseMcpServerTools(openServerId)); await load(); return true;
    } catch (error) {
      setMetadataError(error instanceof Error ? error.message : 'Failed to review MCP metadata.'); return false;
    } finally {
      setBusyTool(null);
    }
  }, [load, openServerId]);

  return (
    <div>
      <p className="ws-tools-hint">
        {t('enterprise.tools.mcpServersHint', 'External services connected to your company. Each connection can provide multiple capabilities for digital employees.')}
      </p>
      {!loaded ? (
        <div className="ws-tools-empty">{t('common.loading', 'Loading...')}</div>
      ) : servers.length === 0 ? (
        <div className="ws-tools-empty">{t('enterprise.tools.noMcpServers', 'No connected services yet. Add one from Available connections.')}</div>
      ) : (
        <div className="ws-tools-list">
          {servers.map((server) => {
            const isLocalComputer = (agent: McpServerRecord['agents'][number]) =>
              (agent as { agent_type?: string }).agent_type === 'local_agent'
              || agentMetaById.get(agent.id)?.agentType === 'local_agent';
            const employeeChips = server.agents.filter((agent) => !isLocalComputer(agent));
            const hiddenEnabledCount = server.agents.filter((agent) => isLocalComputer(agent) && agent.enabled).length;
            const visibleEmployeeCount = Math.max(0, server.agent_count - hiddenEnabledCount);
            const chipLabel = (agent: McpServerRecord['agents'][number]) => assistantNameForSharedDisplay({
              name: agentNameForDisplay(agent.name, t),
              isAgent: true,
              authorAgentId: agent.id,
              viewerAssistantId,
              ownerName: (agent as { owner_name?: string | null }).owner_name ?? agentMetaById.get(agent.id)?.ownerName ?? null,
              t,
            });
            return (
            <div key={server.id} className="card ws-tools-card-pad">
              <div className="ws-tools-row-between">
                <div className="ws-tools-row-10-min">
                  <span className="ws-tools-emoji">🔌</span>
                  <div className="ws-tools-min0">
                    <div className="ws-tools-row-6">
                      <span className="ws-tools-title-13">{server.name}</span>
                    </div>
                    <div className="ws-tools-meta-row">
                      <span className="ws-tools-inline-4">
                        <span className="ws-tools-status-dot" style={{ background: MCP_STATUS_COLORS[server.status] || 'var(--text-tertiary)' }} />
                        {localizeMcpServerStatus(server.status, t)}
                      </span>
                      <span>·</span>
                      <span>{localizeMcpAuthStatus(server.auth_status, t)}</span>
                      <span>·</span>
                      <span>{t('v3Settings.colleague.abilities.toolsCount', { count: server.tool_count, defaultValue: '{{count}} capabilities' })}</span>
                    </div>
                  </div>
                </div>
                <span className="ws-tools-meta-shrink">{t('enterprise.tools.usedByAgents', { count: visibleEmployeeCount, defaultValue: '{{count}} agents' })}</span>
              </div>
              {employeeChips.length > 0 ? (
                <div className="ws-tools-agent-wrap">
                  {employeeChips.map((agent) => (
                    <span key={agent.id} className={`ws-tools-agent-chip ${agent.enabled ? 'enabled' : 'disabled'}`}>{chipLabel(agent)}</span>
                  ))}
                </div>
              ) : null}
              <div className="ws-mcp-server-actions">
                {server.auth_status !== 'none' || server.oauth_configured || !['connected', 'pending_review'].includes(server.status) ? <button type="button" className="btn btn-secondary btn-sm" aria-expanded={oauthServerId === server.id} onClick={() => setOauthServerId(oauthServerId === server.id ? null : server.id)}>
                  {oauthServerId === server.id ? t('agent.mcpOAuth.close') : t('agent.mcpOAuth.title')}
                </button> : null}
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => void toggleMetadata(server.id)}>
                  {openServerId === server.id
                    ? t('common.close', 'Close')
                    : t('enterprise.tools.reviewMcpMetadata', 'Review capabilities')}
                </button>
              </div>
              {oauthServerId === server.id && <Suspense fallback={null}><McpOAuthSettings key={`${selectedTenantId}:${server.id}`} serverId={server.id} onReviewed={() => void load()} /></Suspense>}
              {openServerId === server.id ? (
                metadataLoading ? (
                  <div className="ws-tools-empty">{t('common.loading', 'Loading...')}</div>
                ) : (
                  <>
                    {metadataError ? <div className="ws-mcp-review-error" role="alert">{metadataError}</div> : null}
                    <McpMetadataReviewPanel
                      serverName={server.name}
                      tools={metadataTools}
                      busyTool={busyTool}
                      onReview={(tool, decision, canonical) => reviewMetadata(tool, decision, canonical)}
                    />
                  </>
                )
              ) : null}
            </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
