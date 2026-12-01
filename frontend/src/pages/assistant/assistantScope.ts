/** Compare the scope captured before a request with the scope after it returns. */

import { createContext, useContext, useSyncExternalStore } from 'react';
import * as ReactQuery from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { assistantApi } from '../../api/domains/assistant';
import { useAuthStore } from '../../stores';

const EMPTY_QUERY_CLIENT_CONTEXT = createContext<ReactQuery.QueryClient | undefined>(undefined);
let fallbackQueryClient: ReactQuery.QueryClient | undefined;
function getOptionalQueryClientContext(): React.Context<ReactQuery.QueryClient | undefined> | undefined {
  try {
    return ReactQuery.QueryClientContext;
  } catch {
    return undefined;
  }
}
function getFallbackQueryClient(): ReactQuery.QueryClient | undefined {
  if (!fallbackQueryClient) {
    try {
      if (typeof ReactQuery.QueryClient === 'function') {
        fallbackQueryClient = new ReactQuery.QueryClient({ defaultOptions: { queries: { retry: false } } });
      }
    } catch {
      return undefined;
    }
  }
  return fallbackQueryClient;
}

/** Localize the platform default before the binding request has resolved. */
export function assistantNameForDisplay(name: string, assistantLabel: string): string {
  return name === 'My Assistant' ? assistantLabel : name;
}

/** Whether a colleague wears 我的助理's face (the ink hexagon). A known binding decides. Without one (still loading, or
 * none), the face follows the name the page already shows (assistantNameForDisplay), so a slow binding never puts
 * another colleague's glyph next to 「我的助理」 (v3 w8, run 56 report-s1 on a phone). */
export function wearsAssistantFace(agentId: string | null | undefined, assistantAgentId: string | null | undefined, storedName: string | null | undefined): boolean {
  if (!agentId) return false;
  if (assistantAgentId) return String(agentId) === String(assistantAgentId);
  return storedName === 'My Assistant';
}

/** A colleague's name for the signed-in viewer on the member surfaces (roster, conversation header, composer, directory).
 * Only the viewer's own bound assistant is 「我的助理」 (the same decision as wearsAssistantFace). Another bot that still
 * carries the stored default name, such as an assistant handed over by offboarding, reads 「助理」: the agent list does not
 * carry the previous owner's name, so the owner-named form assistantNameForSharedDisplay uses (「离职测试 L的助理」 in the
 * offboarding preview and the handover notice, whose payloads name the owner) cannot be built here. */
export function assistantNameForViewer(input: {
  name: string;
  agentId: string | null | undefined;
  assistantAgentId: string | null | undefined;
  t: (key: string, fallback: string) => string;
}): string {
  const { name, agentId, assistantAgentId, t } = input;
  if (name !== 'My Assistant') return name;
  return wearsAssistantFace(agentId, assistantAgentId, name)
    ? t('assistant.title', 'My Assistant')
    : t('assistant.neutralLabel', 'Assistant');
}

/**
 * Name a default assistant on a surface other viewers also read.
 * The viewer's own bound assistant keeps the possessive label; someone else's
 * default assistant gets the owner's label (or a neutral one); a human author
 * is never relabeled.
 */
export function assistantNameForSharedDisplay(input: {
  name: string;
  isAgent: boolean;
  authorAgentId?: string | null;
  viewerAssistantId?: string | null;
  ownerName?: string | null;
  t: (key: string, fallback: string, values?: Record<string, unknown>) => string;
}): string {
  const { name, isAgent, authorAgentId, viewerAssistantId, ownerName, t } = input;
  if (!isAgent || name !== 'My Assistant') return name;
  if (authorAgentId && viewerAssistantId && String(authorAgentId) === String(viewerAssistantId)) {
    return t('assistant.title', 'My Assistant');
  }
  return ownerName
    ? t('assistant.ownerLabel', "{{owner}}'s assistant", { owner: ownerName })
    : t('assistant.neutralLabel', 'Assistant');
}

/**
 * For company-wide surfaces (admin pages): names a stored "My Assistant" the way assistantNameForSharedDisplay does,
 * for the signed-in viewer. The stored row keeps its English default; only the display changes.
 */
export function useSharedAssistantName(company?: string) {
  const { t } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const viewerAssistantId = useAssistantAgentId(user, company);
  return (name: string, agentId?: string | null, ownerName?: string | null) => assistantNameForSharedDisplay({
    name, isAgent: true, authorAgentId: agentId, viewerAssistantId, ownerName, t,
  });
}

/** The stored platform default for a provisioned assistant's description
 * (`backend/app/services/assistant_binding.py` ASSISTANT_ROLE). Display layers
 * map this sentinel to a localized label; stored rows keep the exact bytes. */
export const PLATFORM_ASSISTANT_ROLE = "The user's assistant";

export function assistantRoleForDisplay(role: string, assistantRoleLabel: string): string {
  return role === PLATFORM_ASSISTANT_ROLE ? assistantRoleLabel : role;
}

export function sidebarAgentLink(agent: { id: string; access_level?: string; agent_type?: string }): string {
  return agent.access_level === 'operator' ? `/agents/${agent.id}?manage=true#chat`
    : agent.agent_type === 'local_agent' ? `/agents/${agent.id}` : `/agents/${agent.id}#chat`;
}

export function assistantBindingQuery(userId: string | null, tenantId: string | null, role: string | null) {
  return {
    queryKey: ['assistant', userId || '', tenantId || '', role || ''],
    queryFn: ({ signal }: { signal: AbortSignal }) => assistantApi.get({
      expected_user_id: userId || undefined, expected_tenant_id: tenantId || undefined,
    }, { signal }),
    staleTime: 30_000,
    retry: false as const,
  };
}

export function useAssistantAgentId(user: { id?: string; tenant_id?: string | null; role?: string } | null, company?: string) {
  const homeTenant = useAssistantTenant(user?.role === 'platform_admin' ? null : user?.tenant_id ?? null);
  const tenantId = company ?? homeTenant;
  const queryClientContext = getOptionalQueryClientContext();
  const existingClient = useContext(queryClientContext ?? EMPTY_QUERY_CLIENT_CONTEXT);
  const hasProvider = Boolean(existingClient) || !queryClientContext;
  const { data } = useQuery(
    {
      ...assistantBindingQuery(user?.id || null, tenantId || null, user?.role || null),
      enabled: Boolean(user?.id && tenantId && hasProvider),
    },
    existingClient ?? (queryClientContext ? getFallbackQueryClient() : undefined),
  );
  return data?.agent?.id || null;
}

/** Shared by the sidebar and the landing fallback. Keep their ordering identical. */
export function sortSidebarAgents<T extends { id: string; created_at?: string; last_active_at?: string | null }>(
  agents: T[], assistantAgentId?: string | null,
): T[] {
  return [...agents].sort((a, b) => {
    if (assistantAgentId) {
      if (String(a.id) === assistantAgentId) return -1;
      if (String(b.id) === assistantAgentId) return 1;
    }
    const aTime = a.last_active_at ? new Date(a.last_active_at).getTime() : (a.created_at ? new Date(a.created_at).getTime() : 0);
    const bTime = b.last_active_at ? new Date(b.last_active_at).getTime() : (b.created_at ? new Date(b.created_at).getTime() : 0);
    return bTime - aTime;
  });
}

function subscribeCompany(onChange: () => void) {
  const changed = (event: StorageEvent) => {
    if (event.key === 'current_tenant_id' || event.key === null) onChange();
  };
  window.addEventListener('storage', changed);
  return () => window.removeEventListener('storage', changed);
}

export function useAssistantTenant(homeTenant: string | null) {
  return useSyncExternalStore(
    subscribeCompany,
    () => localStorage.getItem('current_tenant_id') || homeTenant || '',
    () => homeTenant || '',
  );
}

export interface AssistantScopeSnapshot {
  startedUserId: string | null;
  startedTenantId: string | null;
  currentUserId: string | null;
  currentTenantId: string | null;
  payloadUserId?: string | null;
  payloadTenantId?: string | null;
}

export function assistantScopeStillCurrent(input: AssistantScopeSnapshot): boolean {
  if (!input.startedUserId || !input.startedTenantId) return false;
  if (input.currentUserId !== input.startedUserId) return false;
  if (input.currentTenantId !== input.startedTenantId) return false;
  if (input.payloadUserId && input.payloadUserId !== input.startedUserId) return false;
  if (input.payloadTenantId && input.payloadTenantId !== input.startedTenantId) return false;
  return true;
}

export function entryShouldNavigate(entry: { kind?: string; path?: string } | null | undefined): boolean {
  if (!entry) return false;
  if (entry.kind !== 'session' && entry.kind !== 'employee') return false;
  return typeof entry.path === 'string' && entry.path.startsWith('/agents/');
}
