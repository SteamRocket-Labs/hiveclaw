
export interface RuntimeBudgetState {
  schema: 'hive.runtime_budget_binding.v1';
  status: string;
  reason?: string;
  retryable: boolean;
  interactive?: boolean;
  workAmplifyingToolsDisabled: boolean;
}

export interface ProjectedSessionRunState {
  runId: string;
  status: string;
  runtimeBudget?: RuntimeBudgetState;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? value as Record<string, unknown> : null;
}

export function normalizeRuntimeBudgetState(value: unknown): RuntimeBudgetState | undefined {
  const record = asRecord(value);
  if (!record || record.schema !== 'hive.runtime_budget_binding.v1' || typeof record.status !== 'string') {
    return undefined;
  }
  return {
    schema: 'hive.runtime_budget_binding.v1',
    status: record.status,
    ...(typeof record.reason === 'string' ? { reason: record.reason } : {}),
    retryable: record.retryable === true,
    ...(typeof record.interactive === 'boolean' ? { interactive: record.interactive } : {}),
    workAmplifyingToolsDisabled: record.work_amplifying_tools_disabled === true,
  };
}

export function sessionRunStateFromPayload(value: unknown): ProjectedSessionRunState {
  const record = asRecord(value) || {};
  const runtimeBudget = normalizeRuntimeBudgetState(record.runtime_budget);
  return {
    runId: String(record.run_id || ''),
    status: String(record.status || 'running'),
    ...(runtimeBudget ? { runtimeBudget } : {}),
  };
}

export function submittedSessionRunState(value: unknown): ProjectedSessionRunState | null {
  let record = asRecord(value);
  if (record?.schema === 'hive.human_input_receipt') record = asRecord(record.run);
  return record && typeof record.run_id === 'string' && record.run_id.trim()
    ? sessionRunStateFromPayload(record) : null;
}

export function submittedSessionInputIssue(value: unknown): 'refused' | 'queued' | null {
  const record = asRecord(value);
  if (record?.schema !== 'hive.human_input_receipt') return null;
  const dispatch = asRecord(record.dispatch);
  if (['rejected', 'cancelled', 'needs_reconciliation'].includes(String(record.admission_state))
    || ['rejected', 'cancelled', 'needs_reconciliation'].includes(String(record.status))
    || dispatch?.kind === 'rejected' || dispatch?.kind === 'refused') return 'refused';
  if (submittedSessionRunState(value) || !dispatch) return null;
  return dispatch.kind === 'successor'
    || (dispatch.kind === 'deferred'
      && (dispatch.code === 'terminal_boundary_ack_pending' || dispatch.code === 'active_turn_busy_after_admission'))
    ? 'queued' : null;
}
