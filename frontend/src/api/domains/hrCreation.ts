import { del, get, post } from '../core';
import type { SessionPermissionRequest } from '../../pages/agent-detail/chatRuntime';

export interface HrFirstTaskPermission {
  session_id: string;
  can_resolve: boolean;
  request: SessionPermissionRequest;
}

export interface HrCreationRecovery {
  task_status?: string | null;
  can_resume: boolean;
  can_retry: boolean;
  can_abandon: boolean;
  requires_operator: boolean;
  reason?: string | null;
}

export interface HrCreationDraft {
  status?: 'preview';
  blueprint_id: string;
  blueprint_version: number;
  blueprint_hash: string;
  draft_status: string;
  blueprint: Record<string, unknown>;
  risk_class?: string | null;
  missing_gates?: string[];
  summary?: Record<string, unknown>;
  ready_now?: string[];
  will_install?: string[];
  knowledge_debt?: unknown[];
  confirmation_requirements?: unknown[];
  warnings?: string[];
  creation_authorization?: { mode: 'policy_direct'; first_task?: string } | null;
  manual_steps?: string[];
  confirmed_by_user_id?: string | null;
  confirmed_at?: string | null;
  planned_agent_id?: string | null;
  created_agent_id?: string | null;
  provisioning_task_id?: string | null;
  provisioning?: Record<string, unknown>;
  first_task_work?: {
    runtime_task_id: string;
    agent_id: string;
    session_id: string;
    status: string;
    can_answer: boolean;
    question: { item_id: string; payload: Record<string, unknown> } | null;
    permissions?: HrFirstTaskPermission[];
    progress?: { model_result_id: string; event_id: string; text: string } | null;
  } | null;
  provisioning_steps?: Array<{
    step_key: string;
    step_kind: string;
    required: boolean;
    status: string;
    attempt_count: number;
    source_key?: string | null;
    error_code?: string | null;
    error_message?: string | null;
  }>;
  creation_state?: string | null;
  failure?: Record<string, unknown> | null;
  hr_agent_id?: string | null;
  session_id?: string | null;
  requested_by_user_id?: string | null;
  expires_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  recovery?: HrCreationRecovery;
}

export interface HrCreationConfirmInput {
  blueprint_version: number;
}

function draftPath(agentId: string, draftId: string): string {
  return `/agents/${encodeURIComponent(agentId)}/hr-creation-drafts/${encodeURIComponent(draftId)}`;
}

export const hrCreationApi = {
  listMine: () => get<HrCreationDraft[]>('/agents/hr-creation-drafts/mine'),
  get: (agentId: string, draftId: string) => get<HrCreationDraft>(draftPath(agentId, draftId)),
  confirm: (agentId: string, draftId: string, input: HrCreationConfirmInput) => (
    post<HrCreationDraft>(`${draftPath(agentId, draftId)}/confirm`, input)
  ),
  reject: (agentId: string, draftId: string) => (
    post<HrCreationDraft>(`${draftPath(agentId, draftId)}/reject`, {})
  ),
  retry: (agentId: string, draftId: string) => (
    post<HrCreationDraft>(`${draftPath(agentId, draftId)}/retry`, {})
  ),
  cancel: (agentId: string, draftId: string) => (
    post<HrCreationDraft>(`${draftPath(agentId, draftId)}/cancel`, {})
  ),
  listRecoverable: (agentId: string) => (
    get<HrCreationDraft[]>(`/agents/${encodeURIComponent(agentId)}/hr-creation-drafts`)
  ),
  abandon: (agentId: string, draftId: string) => (
    del<HrCreationDraft>(draftPath(agentId, draftId))
  ),
};
