/**
 * Admin domain adapter — platform-level company management + settings.
 */

import { get, post, put } from '../core';

export interface Company {
  id: string;
  name: string;
  slug: string;
  is_active: boolean;
  user_count?: number;
  agent_count?: number;
  org_admin_email?: string | null;
  created_at: string;
  [key: string]: any;
}

/**
 * The one active-company rule shared by every company-selection surface
 * (sidebar workspace selector, platform-admin company picker): a company is
 * selectable only while the server reports it active. Disabled companies are
 * never offered as a selection or shown as the current workspace.
 */
export const isActiveCompany = (company: { is_active?: boolean }): boolean => company.is_active !== false;

export interface CompanyCreateReceipt {
  company: Company;
  admin_invitation_code: string;
}

export interface PlatformSettings {
  allow_self_registration: boolean;
  default_user_quota: Record<string, unknown>;
}

export interface MetricsLeaderboard {
  top_companies?: unknown[];
  top_agents?: unknown[];
}

export interface RuntimeReconciliationTask {
  task_id: string;
  tenant_id?: string | null;
  task_type?: string | null;
  status: string;
  parent_agent_id?: string | null;
  child_agent_id?: string | null;
  child_agent_name?: string | null;
  trace_id?: string | null;
  parent_session_id?: string | null;
  child_session_id?: string | null;
  reason?: string | null;
  side_effect_risk?: string | null;
  retry_allowed?: boolean;
  tool_effect_reconciliation_required?: boolean;
  unsettled_tool_effect_count?: number;
  supported_actions?: RuntimeReconciliationAction[];
  supported_trigger_dispositions?: RuntimeTriggerDisposition[];
  trigger_disposition_readiness?: RuntimeTriggerDispositionReadiness | null;
  output_artifact?: { schema: 'trigger_output_artifact.v1'; path: string } | null;
  completion_outbox_id?: string | null;
  settlement_audit_ref?: { kind: 'audit_log'; id: string } | null;
  result_summary?: string | null;
  metadata?: Record<string, unknown>;
  created_at?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  input_sources?: RuntimeInputSources;
}

export interface RuntimeInputSources {
  schema: 'hive.runtime_input_sources.v1';
  status: 'available' | 'empty' | 'unavailable';
  source_authority: 'not_evaluated';
  models: Record<string, unknown>[];
  first_dependency_chain: Record<string, unknown>[];
  compiler_witnesses?: Record<string, unknown>;
  reason_code?: string;
  chain_blocker?: string;
}

export type RuntimeReconciliationAction = 'mark_resolved' | 'archive' | 'retry' | 'acknowledge_tool_effect';
export type RuntimeTriggerDisposition = 'confirmed_success' | 'confirmed_failure' | 'release';
export interface RuntimeTriggerDispositionReadiness {
  schema: 'runtime_trigger_disposition_readiness.v1';
  ready: boolean;
  blocker:
    | 'canonical_trigger_settlement_missing'
    | 'canonical_trigger_settlement_mismatch'
    | 'canonical_trigger_hold_missing'
    | 'terminal_projection_missing'
    | 'terminal_projection_pending'
    | 'terminal_projection_mismatch'
    | null;
  terminal_projection_id: string | null;
}

/**
 * Truthful server receipt of POST /admin/runtime-reconciliation/projection-repair.
 * The repair is exact-code and idempotent: it preserves
 * status=needs_reconciliation and never resolves/archives/retries a task, so the
 * receipt (examined candidates + repaired task ids) is the operator-facing
 * result, not a task status change.
 */
export interface RuntimeProjectionRepairReceipt {
  examined: number;
  repaired_task_ids: string[];
}

/**
 * One runtime terminal-boundary outbox row, as returned by
 * GET /runtime-terminal-boundaries. `last_error` is the server-recorded
 * delivery failure summary; it must never embed secret values or raw provider
 * bodies, and the UI renders it verbatim without interpretation.
 */
export interface RuntimeTerminalBoundary {
  id: string;
  runtime_task_id: string;
  agent_id: string;
  session_id: string;
  event_kind: string;
  terminal_status: string;
  authority_ref: string;
  authority_id: string;
  status: string;
  attempt_count: number;
  last_error: string | null;
  available_at: string;
  delivered_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface RuntimeResultPage {
  id: string;
  parent_session_id: string;
  parent_agent_id: string;
  integration_epoch: number;
  delivery_mode: string;
  item_count: number;
  bound_item_count?: number | null;
  manifest_sha256: string;
  status: string;
  attempt_count: number;
  last_error: string | null;
  delivered_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AdminPendingCounts {
  members: number;
  digital_employees: number;
  connections: number;
  knowledge: number;
  rules: number;
}

export const adminApi = {
  getPendingCounts: (tenantId?: string) =>
    get<AdminPendingCounts>(`/admin/pending-counts${tenantId ? `?tenant_id=${encodeURIComponent(tenantId)}` : ''}`),
  listRuntimeResultPages: (params: { tenantId: string; parentSessionId: string }) => {
    const query = new URLSearchParams({
      tenant_id: params.tenantId,
      parent_session_id: params.parentSessionId,
      limit: '100',
    });
    return get<RuntimeResultPage[]>(`/runtime-result-pages?${query.toString()}`);
  },
  redriveRuntimeResultPage: (pageId: string, params: { tenantId: string; reason: string }) =>
    post<RuntimeResultPage>(
      `/runtime-result-pages/${encodeURIComponent(pageId)}/redrive?tenant_id=${encodeURIComponent(params.tenantId)}`,
      { reason: params.reason },
    ),
  listCompanies: () => get<Company[]>('/admin/companies'),
  createCompany: (data: { name: string; slug?: string }) => post<CompanyCreateReceipt>('/admin/companies', data),
  toggleCompany: (id: string) => put<void>(`/admin/companies/${id}/toggle`),
  assignUserToTenant: (tenantId: string, data: { email: string; role: 'org_admin' | 'member' }) =>
    put<{
      status: 'ok' | 'already_assigned';
      user_id: string;
      tenant_id: string;
      role: string;
      membership_committed: boolean;
      client_token_refresh_required: boolean;
    }>(
      `/tenants/${encodeURIComponent(tenantId)}/assign-user`,
      data,
    ),
  getPlatformSettings: () => get<PlatformSettings>('/admin/platform-settings'),
  updatePlatformSettings: (data: Partial<PlatformSettings>) => put<PlatformSettings>('/admin/platform-settings', data),
  getMetricsTimeseries: (params: { startDate: string; endDate: string }) =>
    get<unknown[]>(`/admin/metrics/timeseries?start_date=${encodeURIComponent(params.startDate)}&end_date=${encodeURIComponent(params.endDate)}`),
  getMetricsLeaderboards: () => get<MetricsLeaderboard>('/admin/metrics/leaderboards'),
  listRuntimeReconciliation: (params: {
    tenantId: string;
    status?: string;
    limit?: number;
    agentId?: string;
  }) => {
    const query = new URLSearchParams({
      tenant_id: params.tenantId,
      status: params.status || 'needs_reconciliation',
      limit: String(params.limit || 50),
    });
    if (params.agentId) query.set('agent_id', params.agentId);
    return get<RuntimeReconciliationTask[]>(`/admin/runtime-reconciliation?${query.toString()}`);
  },
  getRuntimeReconciliation: (taskId: string, params: { tenantId: string; includeInputSources?: boolean }) =>
    get<RuntimeReconciliationTask>(`/admin/runtime-reconciliation/${taskId}?tenant_id=${encodeURIComponent(params.tenantId)}${params.includeInputSources ? '&include_input_sources=true' : ''}`),
  applyRuntimeReconciliationAction: (
    taskId: string,
    params: {
      tenantId: string;
      action: RuntimeReconciliationAction;
      reason: string;
      triggerDisposition?: RuntimeTriggerDisposition;
    },
  ) =>
    post<RuntimeReconciliationTask>(
      `/admin/runtime-reconciliation/${taskId}/action?tenant_id=${encodeURIComponent(params.tenantId)}`,
      {
        action: params.action,
        reason: params.reason,
        ...(params.triggerDisposition ? { trigger_disposition: params.triggerDisposition } : {}),
      },
    ),
  repairRuntimeReconciliationProjections: (params: { tenantId: string; limit?: number }) => {
    const query = new URLSearchParams({
      tenant_id: params.tenantId,
      limit: String(params.limit ?? 100),
    });
    // The endpoint takes no request body; the core post helper omits the body
    // when it is undefined.
    return post<RuntimeProjectionRepairReceipt>(`/admin/runtime-reconciliation/projection-repair?${query.toString()}`);
  },
  listRuntimeTerminalBoundaries: (params: {
    tenantId: string;
    status?: string;
    limit?: number;
  }) => {
    const query = new URLSearchParams({
      tenant_id: params.tenantId,
      limit: String(params.limit || 100),
    });
    if (params.status) query.set('status', params.status);
    return get<RuntimeTerminalBoundary[]>(`/runtime-terminal-boundaries?${query.toString()}`);
  },
  // One explicit operator recovery of one exact dead-letter boundary. The
  // tenant_id query parameter is only the selected-company echo; the server
  // re-resolves and enforces it. summary_disposition is sent only when the
  // operator explicitly opted into summary recomputation.
  redriveRuntimeTerminalBoundary: (
    outboxId: string,
    params: {
      tenantId: string;
      reason: string;
      summaryDisposition?: 'retry';
    },
  ) =>
    post<RuntimeTerminalBoundary>(
      `/runtime-terminal-boundaries/${encodeURIComponent(outboxId)}/redrive?tenant_id=${encodeURIComponent(params.tenantId)}`,
      {
        reason: params.reason,
        ...(params.summaryDisposition ? { summary_disposition: params.summaryDisposition } : {}),
      },
    ),
};
