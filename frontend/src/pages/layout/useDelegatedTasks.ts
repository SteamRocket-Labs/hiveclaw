import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';

import { autonomyApi } from '../../api/domains/autonomy';
import { useOpenConversationLiveStore, type OpenConversation } from '../../stores/openConversationWaiting';
import type { InflightItem } from './shellContext';

/**
 * Work the open conversation handed to colleagues and that is still in hand, one entry per delegated task. The sidebar read names a
 * conversation "running" while any of these runs but cannot say what they are, and the colleagues' own sessions are not in the
 * member's sidebar; GET /agents/{agent}/runtime-tasks answers for the member's own root tasks of one conversation (the server limits it
 * to the requester). In hand = pending, running, suspended (a delegation is queued as suspended until a worker takes it) and resumable.
 * None of these waits for the member: a budget approval is the administrator's, and the member's own decisions come through the
 * conversation's own row. So every task here is 在办.
 */
const IN_HAND = 'pending,running,suspended,resumable';
const REFRESH_MS = 15000; // the sidebar read's pace (useSidebarConversations)

export interface DelegatedTask {
  taskId: string;
  agentId: string;
  agentName: string;
  label: string | null;
  createdAt: string | null;
  /** The colleague's own session for this task (the member's, listed in the sidebar as that colleague's conversation). */
  childSessionId: string | null;
}

interface RuntimeTaskView {
  task_id?: string;
  child_agent_id?: string | null;
  child_agent_name?: string | null;
  label?: string | null;
  created_at?: string | null;
  child_session_id?: string | null;
}

/** Every 15 s while the conversation says it is running or waiting or the last read listed a task; otherwise no timer. */
export function delegatedRefreshMs(status: string | undefined, data: readonly unknown[] | undefined): number | false {
  return status === 'running' || status === 'waiting' || data?.length ? REFRESH_MS : false;
}

/**
 * What refreshes it: opening the member's own conversation (the same store the header publishes to, so it is only read while that
 * conversation is on screen), every 15 s while the conversation says it is running or waiting or the last read listed a task, and a
 * return to the window. A read that failed lists nothing: the bar then says what the sidebar read says, as before.
 */
export function useDelegatedTasks(userId: string | undefined): { open: OpenConversation | null; tasks: DelegatedTask[] } {
  const live = useOpenConversationLiveStore((state) => state.live);
  const agentId = live?.agentId;
  const sessionId = live?.sessionId;
  const open = useMemo(() => (agentId && sessionId ? { agentId, sessionId } : null), [agentId, sessionId]);
  const { data } = useQuery({
    queryKey: ['delegated-inflight', userId, agentId, sessionId],
    queryFn: () => autonomyApi.listRuntimeTasks(agentId!, {
      taskType: 'delegation', status: IN_HAND, rootSessionId: sessionId!, limit: 50,
    }) as Promise<RuntimeTaskView[]>,
    enabled: Boolean(userId && open),
    gcTime: 0, // another conversation's tasks, or this one's from minutes ago, must never flash before the read answers
    refetchOnWindowFocus: true,
    refetchInterval: (query) => delegatedRefreshMs(live?.status, query.state.data),
  });
  const tasks = useMemo<DelegatedTask[]>(() => (open && Array.isArray(data) ? data : []).flatMap((view) => (view?.task_id ? [{
    taskId: view.task_id, agentId: view.child_agent_id || '', agentName: view.child_agent_name || '',
    label: view.label || null, createdAt: view.created_at ?? null, childSessionId: view.child_session_id || null,
  }] : [])), [data, open]);
  return { open, tasks };
}

/**
 * The shell's in-flight items with the open conversation's delegated tasks in them. The sidebar names the conversation running
 * because of these very tasks (sidebar_conversations._running_handoffs), so its own running row is replaced by them and the
 * assistant is not counted beside its own handoffs. A waiting row stays: that is a decision the member owes. A task's own colleague
 * session is also a sidebar row (the member's, listed as that colleague's latest conversation): the task row stands for it (run 62).
 */
export function withDelegatedTasks(items: InflightItem[], tasks: InflightItem[], open: OpenConversation | null): InflightItem[] {
  if (!open || !tasks.length) return items;
  const handedOff = new Set(tasks.map((task) => task.childSessionId).filter(Boolean));
  const rest = items.filter((item) => !(item.state === 'running'
    && ((item.agentId === open.agentId && item.sessionId === open.sessionId) || handedOff.has(item.sessionId))));
  return [...rest, ...tasks];
}
