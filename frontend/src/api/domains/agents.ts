/**
 * Agents domain adapter — CRUD, lifecycle, metrics, permissions.
 */

import { get, post, put, patch } from '../core';
import type { Agent } from '../../types';

export interface AgentCreateParams {
  name: string;
  role_description?: string;
  bio?: string;
  agent_class?: string;
  primary_model_id?: string;
  security_zone?: string;
  execution_mode?: 'standard' | 'coordinator' | 'coordinator_strict';
}

export interface AgentRetirementPending {
  id: string;
  name: string;
  remote_work_count: number;
  local_work_count: number;
  external_execution: 'unknown' | 'tracking_settled';
  inactive_requester_work_count?: number;
  tracking_version?: string;
}



export interface AgentUpdateParams {
  name?: string;
  role_description?: string;
  expected_role_revision?: string;
  bio?: string;
  primary_model_id?: string;
  fallback_model_id?: string;
  max_tokens_per_day?: number;
  max_tokens_per_month?: number;
  context_window_size?: number;
  timezone?: string;
  security_zone?: string;
  default_session_permission_mode?: 'default' | 'auto' | 'bypassPermissions';
}

export interface EmployeeRoleSettings {
  role_description: string;
  role_revision: string;
}

export interface AgentPermissions {
  scope_type: string;
  scope_id?: string;
  scope_ids?: string[];
  scope_names?: Array<{ id: string; name: string }>;
  access_level: string;
  is_owner?: boolean;
  can_manage_permissions?: boolean;
}

export interface AgentOperatorGrant {
  id: string;
  principal_id: string;
  principal_name?: string | null;
  effect: 'allow' | 'deny';
  actions: string[];
  expires_at?: string | null;
  revoked_at?: string | null;
  created_at?: string | null;
  created_by_user_id?: string | null;
  revoked_by_user_id?: string | null;
}

export interface AgentOperatorGrantRequest {
  request_id: string;
  principal_id: string;
  effect: 'allow' | 'deny';
  expires_at?: string | null;
  reason: string;
}

export interface AgentMetrics {
  total_messages: number;
  total_tool_calls: number;
  avg_response_time?: number;
  tasks?: any;
  approvals?: any;
  activity?: any;
  [key: string]: any;
}

export interface AgentRuntimeHealth {
  schema: 'hive.agent.runtime_health.v1';
  agent_id: string;
  status: 'healthy' | 'degraded' | 'needs_attention';
  interrupted_turns: number;
  observed_issues: number;
  retry_available: boolean;
  last_issue_at?: string | null;
}

/** One company rule or automatic check that binds a colleague: plain words, read only. */
export interface CompanyRuleLine {
  name: string;
  description: string;
}

export interface HrAgentInfo {
  id: string;
  name: string;
  status: string;
}

export interface AgentOwnerCandidate {
  id: string;
  display_name: string;
  email: string;
  role: string;
}

export interface AgentOwnerTransferRequest {
  new_owner_id: string;
  expected_owner_id?: string;
  reason: string;
  request_id?: string;
}

export interface AgentOwnerTransferReceipt {
  status: 'transferred' | 'unchanged';
  agent_id: string;
  agent_name: string;
  old_owner_id?: string | null;
  new_owner_id: string;
  new_owner: string;
  request_id?: string | null;
}

export interface AgentCapabilityInstall {
  id: string;
  agent_id?: string;
  kind: 'platform_skill' | 'mcp_server' | 'clawhub_skill' | string;
  source_key?: string | null;
  normalized_key?: string | null;
  display_name?: string | null;
  status: 'pending' | 'installed' | 'failed' | string;
  installed_via?: string | null;
  error_code?: string | null;
  error_message?: string | null;
  metadata?: Record<string, unknown>;
}

export interface AgentChannelCapability {
  channel: string;
  connected: boolean;
  official_api: boolean;
  third_party_transport?: string | null;
  capabilities: {
    live_text: boolean | string;
    inbound_file: boolean | string;
    outbound_file: boolean | string;
    deferred_text: boolean | string;
    deferred_file: boolean | string;
    on_message_current_sender: boolean | string;
    on_message_by_name: boolean | string;
  };
  limitations: string[];
}

export const agentApi = {
  getHrAgent: () => get<HrAgentInfo>('/agents/system/hr'),
  listPendingRetirement: (tenantId?: string) => get<AgentRetirementPending[]>(
    `/agents/retirement-pending${tenantId ? `?tenant_id=${encodeURIComponent(tenantId)}` : ''}`,
  ),
  endRetirementTracking: (id: string, body: {
    request_id: string;
    expected_user_id: string;
    expected_tenant_id: string;
    expected_tracking_version: string;
    external_execution_remains_unknown: true;
  }) => post<{ receipt_id: string; local_tracking: 'ended'; external_execution: 'unknown' }>(
    `/agents/${id}/retirement-tracking`, body,
  ),
  deactivate: (id: string) => post<void>(`/agents/${id}/deactivate`),
  restore: (id: string) => post<void>(`/agents/${id}/restore`),
  list: (tenantId?: string, options?: { summary?: boolean; includeDeactivated?: boolean }) => {
    const params = new URLSearchParams();
    if (tenantId) params.set('tenant_id', tenantId);
    if (options?.includeDeactivated) params.set('include_deactivated', 'true');
    if (options?.summary !== false) params.set('summary', 'true');
    const query = params.toString();
    return get<Agent[]>(`/agents/${query ? `?${query}` : ''}`);
  },
  getById: (id: string) => get<Agent>(`/agents/${id}`),
  getCapabilityInstalls: (id: string) => get<AgentCapabilityInstall[]>(`/agents/${id}/capability-installs`),
  getChannelCapabilities: (id: string) => get<AgentChannelCapability[]>(`/agents/${id}/channel-capabilities`),
  create: (data: AgentCreateParams) => post<Agent>('/agents/', data),
  update: (id: string, data: AgentUpdateParams) => patch<Agent>(`/agents/${id}`, data),
  start: (id: string) => post<Agent>(`/agents/${id}/start`),
  stop: (id: string) => post<Agent>(`/agents/${id}/stop`),
  getMetrics: (id: string) => get<AgentMetrics>(`/agents/${id}/metrics`),
  getRuntimeHealth: (id: string) => get<AgentRuntimeHealth>(`/agents/${id}/runtime-health`),
  getCompanyRules: (id: string) => get<CompanyRuleLine[]>(`/agents/${id}/company-rules`),
  getPermissions: (id: string) => get<AgentPermissions>(`/agents/${id}/permissions`),
  getOwnerCandidates: (id: string) => get<AgentOwnerCandidate[]>(`/agents/${id}/handover-candidates`),
  transferOwnership: (id: string, data: AgentOwnerTransferRequest) =>
    post<AgentOwnerTransferReceipt>(`/agents/${id}/handover`, data),
  updatePermissions: (id: string, data: { scope_type: string; scope_ids?: string[]; access_level: string }) =>
    put<void>(`/agents/${id}/permissions`, data),
  listOperatorGrants: (id: string) => get<AgentOperatorGrant[]>(`/agents/${id}/operator-grants`),
  listOperatorCandidates: (id: string) =>
    get<AgentOwnerCandidate[]>(`/agents/${id}/operator-candidates`),
  createOperatorGrant: (id: string, data: AgentOperatorGrantRequest) =>
    post<AgentOperatorGrant>(`/agents/${id}/operator-grants`, data),
  revokeOperatorGrant: (id: string, grantId: string, data: { request_id: string; reason: string }) =>
    post<AgentOperatorGrant>(`/agents/${id}/operator-grants/${grantId}/revoke`, data),
  getApprovals: (id: string) => get<unknown[]>(`/agents/${id}/approvals`),
  resolveApproval: (agentId: string, approvalId: string, data: { action: string }) =>
    post<unknown>(`/agents/${agentId}/approvals/${approvalId}/resolve`, data),
};
