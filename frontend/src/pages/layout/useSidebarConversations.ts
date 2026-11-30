import { useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';
import { chatApi, type SidebarConversation } from '../../api/domains/chat';
import {
  useOpenConversationLiveStore,
  useOpenConversationWaitingStore,
  withOpenConversationLive,
  withOpenConversationWaiting,
} from '../../stores/openConversationWaiting';
import { SIDEBAR_CONVERSATIONS_QUERY_KEY } from './sidebarConversationQuery';

/**
 * The sidebar read: each colleague's latest conversation with its run state. The colleague
 * list and the "在办 N · 等你 M" bar share it (same query key, so one request). It polls
 * every 15 s while one of the listed colleagues is running or waiting. The cache holds what the server said; the open
 * conversation's own state (what its header shows) is laid over it for that colleague (stores/openConversationWaiting), so the
 * row, the bar and the list say what the header says in the same render, and every other colleague keeps the server's word.
 */
export function useSidebarConversations(
  user: { id?: string; role?: string; tenant_id?: string | null } | null | undefined,
  currentTenant: string,
  agentIds: ReadonlySet<string>,
) {
  const sidebarTenantId = user?.role === 'platform_admin' ? currentTenant : user?.tenant_id;
  const openConversationWaiting = useOpenConversationWaitingStore((state) => state.waiting);
  const openConversationLive = useOpenConversationLiveStore((state) => state.live);
  const select = useCallback(
    (rows: SidebarConversation[]) => withOpenConversationLive(withOpenConversationWaiting(rows, openConversationWaiting), openConversationLive),
    [openConversationWaiting, openConversationLive],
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
