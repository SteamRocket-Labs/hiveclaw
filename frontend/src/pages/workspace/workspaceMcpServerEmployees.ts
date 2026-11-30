import { agentApi } from '../../api/domains/agents';
import { assistantApi } from '../../api/domains/assistant';
import type { McpServerRecord } from '../../api/domains/extensions';
import { usersApi } from '../../api/domains/users';
import type { Agent } from '../../types';
import { agentNameForDisplay } from '../../utils/agentNameForDisplay';
import { assistantNameForSharedDisplay } from '../assistant/assistantScope';

export const MCP_STATUS_COLORS: Record<string, string> = {
  connected: 'var(--success)',
  pending_review: 'var(--warning)',
  needs_auth: 'var(--warning)',
  expired: 'var(--warning)',
  failed: 'var(--error)',
  error: 'var(--error)',
  disabled: 'var(--text-tertiary)',
};

export interface McpEmployeeMeta {
  agentType?: string;
  ownerName?: string | null;
}

export interface McpEmployeeLookup {
  metaById: Map<string, McpEmployeeMeta>;
  viewerAssistantId: string | null;
}

export async function loadMcpEmployeeLookup(
  tenantScope: string | undefined,
  userId?: string | null,
): Promise<McpEmployeeLookup> {
  const [agents, users, binding] = await Promise.all([
    typeof agentApi?.list === 'function'
      ? agentApi.list(tenantScope, { includeDeactivated: true }).catch(() => [] as Agent[])
      : Promise.resolve([] as Agent[]),
    typeof usersApi?.list === 'function'
      ? usersApi.list(tenantScope).catch(() => [])
      : Promise.resolve([]),
    userId && tenantScope && typeof assistantApi?.get === 'function'
      ? assistantApi.get({ expected_user_id: userId, expected_tenant_id: tenantScope }).catch(() => null)
      : Promise.resolve(null),
  ]);
  const userById = new Map<string, { display_name?: string; username?: string; email?: string }>(
    (Array.isArray(users) ? users : []).map((item: any) => [item.id, item]),
  );
  const metaById = new Map<string, McpEmployeeMeta>();
  for (const item of Array.isArray(agents) ? agents : []) {
    const ownerId = item.owner_user_id || item.creator_id;
    const owner = ownerId ? userById.get(ownerId) : undefined;
    metaById.set(item.id, {
      agentType: item.agent_type,
      ownerName: owner?.display_name || owner?.username || owner?.email || null,
    });
  }
  return { metaById, viewerAssistantId: binding?.agent?.id ?? null };
}

export function visibleMcpServerEmployees(
  server: McpServerRecord,
  lookup: McpEmployeeLookup,
  t: (key: string, fallback: string, values?: Record<string, unknown>) => string,
) {
  const isLocal = (agent: McpServerRecord['agents'][number]) =>
    (agent as { agent_type?: string }).agent_type === 'local_agent'
    || lookup.metaById.get(agent.id)?.agentType === 'local_agent';
  const chips = server.agents
    .filter((agent) => !isLocal(agent))
    .map((agent) => ({
      ...agent,
      label: assistantNameForSharedDisplay({
        name: agentNameForDisplay(agent.name, t),
        isAgent: true,
        authorAgentId: agent.id,
        viewerAssistantId: lookup.viewerAssistantId,
        ownerName: (agent as { owner_name?: string | null }).owner_name ?? lookup.metaById.get(agent.id)?.ownerName ?? null,
        t,
      }),
    }));
  const hiddenEnabled = server.agents.filter((agent) => isLocal(agent) && agent.enabled).length;
  return { chips, count: Math.max(0, server.agent_count - hiddenEnabled) };
}
