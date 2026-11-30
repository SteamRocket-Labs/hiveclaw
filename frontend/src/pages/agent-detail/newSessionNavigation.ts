export interface NewSessionDraftRequest {
  agentId: string;
  requestId: string;
}

export interface NewSessionDraftNavigation {
  to: string;
  state: {
    newSessionDraft: {
      agent_id: string;
      request_id: string;
    };
  };
}

export interface CreateDraftChatSessionInput {
  agentId: string;
  userId?: string;
  permissionMode: string;
  requestId?: string;
}

function recordValue(value: unknown): Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function createRequestId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `new-session:${Date.now()}:${Math.random().toString(36).slice(2)}`;
}

export function buildNewSessionDraftNavigation(agentId: string): NewSessionDraftNavigation {
  return {
    to: `/agents/${encodeURIComponent(agentId)}#chat`,
    state: {
      newSessionDraft: {
        agent_id: agentId,
        request_id: createRequestId(),
      },
    },
  };
}

export function createDraftChatSession({
  agentId,
  userId,
  permissionMode,
  requestId = createRequestId(),
}: CreateDraftChatSessionInput) {
  const draftId = `draft:${requestId}`;
  const now = new Date().toISOString();
  return {
    id: draftId,
    draft_client_id: draftId,
    is_draft: true,
    agent_id: agentId,
    user_id: userId,
    // B5 review: the draft stays untitled so its server-side creation sends no
    // placeholder title and the existing first-message auto-naming still runs.
    // 新对话/New conversation is a display fallback, not a stored title.
    title: '',
    created_at: now,
    updated_at: now,
    source_channel: 'web',
    session_kind: 'human_chat',
    actor_type: 'user',
    runtime_source: 'web_chat',
    visibility_scope: 'direct_user',
    listed_surface: 'chat',
    is_current_user_session: true,
    read_only: false,
    message_count: 0,
    permission_mode: permissionMode,
  };
}

export function readNewSessionDraftRequest(
  state: unknown,
  expectedAgentId: string | null | undefined,
): NewSessionDraftRequest | null {
  const request = recordValue(recordValue(state).newSessionDraft);
  const agentId = typeof request.agent_id === 'string' ? request.agent_id.trim() : '';
  const requestId = typeof request.request_id === 'string' ? request.request_id.trim() : '';
  if (!agentId || !requestId || !expectedAgentId || agentId !== String(expectedAgentId)) return null;
  return { agentId, requestId };
}

/**
 * True from the moment 新建对话 changes the browser location until the page has made the new draft its active
 * conversation (which also clears the request from the history entry). Router location updates are React
 * transitions, so for that moment the previous conversation is still the one in state and on screen, and a send
 * would go to it (run 50: the first message of a new conversation landed in the previous one). The history entry
 * is updated at once, so it is read here instead of React state.
 */
export function newSessionDraftOutstanding(
  agentId: string | null | undefined,
  consumedRequestId: string | null,
): boolean {
  const usr = typeof window === 'undefined' ? null : recordValue(window.history.state).usr;
  const request = readNewSessionDraftRequest(usr, agentId);
  return Boolean(request && request.requestId !== consumedRequestId);
}
