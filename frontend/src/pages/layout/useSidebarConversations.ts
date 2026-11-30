import { useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';
import { chatApi, type SidebarConversation } from '../../api/domains/chat';
import { useOpenConversationWaitingStore, withOpenConversationWaiting } from '../../stores/openConversationWaiting';
import { SIDEBAR_CONVERSATIONS_QUERY_KEY } from './sidebarConversationQuery';

/**
 * The sidebar read: each colleague's latest conversation with its run state. The colleague
 * list and the "在办 N · 等你 M" bar share it (same query key, so one request). It polls
 * every 15 s while one of the listed colleagues is running or waiting. The cache holds what the server said; the colleague
 * whose open conversation is waiting for the member right now is laid over it as waiting (stores/openConversationWaiting).
 */
export function useSidebarConversations(
  user: { id?: string; role?: string; tenant_id?: string | null } | null | undefined,
  currentTenant: string,
  agentIds: ReadonlySet<string>,
) {
  const sidebarTenantId = user?.role === 'platform_admin' ? currentTenant : user?.tenant_id;
  const openConversationWaiting = useOpenConversationWaitingStore((state) => state.waiting);
  const select = useCallback(
    (rows: SidebarConversation[]) => withOpenConversationWaiting(rows, openConversationWaiting),
    [openConversationWaiting],
  );
  return useQuery({
    queryKey: [...SIDEBAR_CONVERSATIONS_QUERY_KEY, user?.id, sidebarTenantId],
    queryFn: ({ signal }) => chatApi.listSidebarConversations({ signal }),
    select,
    enabled: Boolean(user?.id && sidebarTenantId && (!currentTenant || currentTenant === sidebarTenantId) && agentIds.size),
    refetchOnWindowFocus: true,
    refetchInterval: query => query.state.data?.some(row => agentIds.has(row.agent_id)
      && (row.state === 'running' || row.state === 'waiting')) ? 15000 : false,
  });
}
