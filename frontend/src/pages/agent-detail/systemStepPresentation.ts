import type { TFunction } from 'i18next';
import { runtimeStatusLabel } from './runtimeStatus';
import type { RunStepSnapshot } from './chatDisclosureReducer';
import { memberToolSummarySentence } from './memberToolSummary';
import { approvalContinuationPresentation } from '../../utils/approvalExecution';
import { assistantNameForDisplay } from '../assistant/assistantScope';

export function isKeptResultStep(step: RunStepSnapshot): boolean {
  const event = step.systemEvent;
  return event?.type === 'agent_task_notification'
    && (event.metadata.runtime_result_integration_page === true || event.metadata.task_type === 'runtime_result_integration')
    && ['denied', 'needs_reconciliation'].includes(String(event.metadata.continuation_status))
    && hasKeptResult(event.metadata);
}

function hasKeptResult(metadata: Record<string, unknown>): boolean {
  if (typeof metadata.has_kept_result === 'boolean') return metadata.has_kept_result;
  const manifest = metadata.result_manifest as { items?: Array<{ terminal_status?: string; result_size_bytes?: number; artifact_count?: number }> } | undefined;
  return (manifest?.items || []).some(item => (item.artifact_count || 0) > 0
    || (item.terminal_status === 'completed' && (item.result_size_bytes || 0) > 0));
}

// Typed producer facts localize platform copy without reading model prose.
// Legacy templates below keep unmatched sentences and result bodies as stored.
export function presentSystemStep(step: RunStepSnapshot, t: TFunction): RunStepSnapshot {
  const event = step.systemEvent;
  if (!event) return step;
  const metadata = event.metadata;
  const text = typeof step.details === 'string' ? step.details : step.summary || '';
  const display = (title: string, summary?: string): RunStepSnapshot => ({ ...step, title, titleIsLocalized: true, summary, details: summary });
  const failureCode = metadata.reason;
  const failedDelegation = step.status === 'failed' && typeof failureCode === 'string'
    && (metadata.action_kind === 'a2a_delegation' || event.type === 'child_session');
  const assistantLabel = t('assistant.title', 'My Assistant');
  const displayAgentName = (raw: string) => assistantNameForDisplay(raw.trim(), assistantLabel);
  const delegationFailure = (sentence: string): RunStepSnapshot => {
    const rawName = metadata.target_agent_name || metadata.to_agent_name;
    const name = typeof rawName === 'string' && rawName.trim() ? displayAgentName(rawName) : '';
    const summary = name
      ? t('agent.chat.disclosure.system.delegationFailure', '{{name}}: {{reason}}', { name, reason: sentence }) : sentence;
    return { ...step, summary, details: summary };
  };
  if (failedDelegation) {
    const sentence = failureCode === 'delegation_instruction_source_access_denied'
      ? t('agent.chat.toolResults.memberSummary.delegationMaterialsDenied', 'The colleague could not use the materials needed for this task and did not continue.')
      : failureCode === 'delegation_instruction_source_unavailable'
        ? t('agent.chat.toolResults.memberSummary.delegationMaterialsUnavailable', 'The colleague could not read the materials needed for this task and did not continue.')
        : null;
    if (sentence) return delegationFailure(sentence);
  }
  if (step.status === 'failed') {
    const actor = metadata.target_agent_name;
    const prefix = event.type === 'runtime_action_failed' && metadata.action_kind === 'a2a_delegation'
      && typeof actor === 'string' && text.startsWith(`${actor} 的委派任务失败：`)
      ? `${actor} 的委派任务失败：` : '';
    const reason = text.slice(prefix.length);
    const localized = /^\[Runtime Limit\] This turn stopped because the configured token budget was exhausted \(\d+\/\d+ tokens used\)\.$/.test(reason)
      ? t('agent.chat.disclosure.failure.tokenBudget', 'This turn used up its usage budget and did not finish.')
      : /^I reached the configured tool-round limit \(\d+\) before I could finish\. The current state has been saved; continue the task to resume from here, or raise max_tool_rounds for this agent\.$/.test(reason)
        ? t('agent.chat.disclosure.failure.toolRound', 'This turn reached its round limit and did not finish. Retry to continue.') : null;
    if (localized) return failedDelegation ? delegationFailure(localized)
      : { ...step, summary: prefix + localized, details: prefix + localized };
  }
  if (failedDelegation) return delegationFailure(t('agent.chat.toolResults.memberSummary.delegationFailed', 'The colleague did not finish this work.'));
  const delegation = metadata.action_kind === 'a2a_delegation' || (event.type === 'child_session' && String(metadata.reason || '').startsWith('delegation_'));
  if (delegation && (['killed', 'cancelled'].includes(String(metadata.status))
    || (event.type === 'runtime_action_started' && ['completed', 'failed', 'error', 'blocked', 'skipped'].includes(String(metadata.status))))) {
    const status = String(metadata.status);
    const sentence = memberToolSummarySentence({ kind: 'delegation', status: status === 'killed' ? 'cancelled' : status,
      state: status === 'completed' ? 'done' : 'not_done' }, t)!;
    return event.type === 'child_session' ? { ...step, summary: sentence, details: sentence }
      : display(t('agent.chat.disclosure.toolTitle.delegateWork', 'Delegate work'), sentence);
  }
  // A delegation that is under way (running, or still pending, queued or in progress) reads as one plain sentence (v3 w4).
  if (event.type === 'runtime_action_started' && metadata.action_kind === 'a2a_delegation'
    && ['running', 'pending', 'queued', 'in_progress'].includes(String(metadata.status)) && typeof metadata.target_agent_name === 'string') {
    const sentence = t('agent.chat.disclosure.system.delegationStarted', 'Delegated to {{name}}; running in the background.',
      { name: displayAgentName(metadata.target_agent_name) });
    return { ...step, summary: sentence, details: sentence };
  }
  if (event.type.startsWith('runtime_action_') && metadata.runtime_action_from_result_integration === true) {
    const status = String(metadata.status);
    if (metadata.action_kind === 'hr_provisioning' && metadata.notification_source === 'employee_creation'
      && ['completed', 'done'].includes(status)) {
      const name = typeof metadata.target_agent_name === 'string'
        ? assistantNameForDisplay(metadata.target_agent_name.trim(), t('assistant.title', 'My Assistant')) : '';
      return display(t('agent.chat.disclosure.system.employeeCreatedTitle', 'Digital employee created'), name
        ? t('agent.chat.disclosure.system.employeeCreatedNamed', 'Created the digital employee “{{name}}”.', { name })
        : t('agent.chat.disclosure.system.employeeCreated', 'Created a digital employee.'));
    }
    const sentence = ['completed', 'done'].includes(status) ? t('agent.chat.toolResults.stepCompleted', 'Completed')
      : ['failed', 'error'].includes(status) ? t('approvalExecution.failed', 'Failed')
      : ['killed', 'cancelled'].includes(status) ? t('agent.chat.disclosure.stoppedMarker', 'Stopped')
      : status === 'needs_reconciliation' ? t('agent.businessTasks.status.needs_reconciliation', 'Review required')
      : t('agent.status.needsAttention', 'Needs attention');
    return { ...step, summary: sentence, details: sentence };
  }
  const approvalItems = (metadata.result_manifest as { items?: Array<{ source_kind?: string }> } | undefined)?.items || [];
  if (event.type === 'agent_task_notification' && metadata.runtime_result_integration_page === true
    && approvalItems.length > 0 && approvalItems.every(item => item.source_kind === 'approval')
    && ['delivered', 'needs_reconciliation'].includes(String(metadata.continuation_status))) {
    const reason = typeof metadata.continuation_reason === 'string' ? metadata.continuation_reason : '';
    const known = ['requester_inactive', 'agent_execute_denied', 'user_prompt_submit_blocked', 'user_prompt_submit_prevented',
      'admission_refused', 'approval_return_admission_refused', 'origin_run_not_suspended', 'approval_origin_unavailable',
      'approval_return_unavailable', 'origin_session_authority_unresolved'].includes(reason);
    const continuation = approvalContinuationPresentation({ execution_receipt: {
      continuation_status: String(metadata.continuation_status), continuation_reason: reason,
    } });
    const sentence = known && continuation?.reasonKey ? t(`approvalContinuation.${continuation.reasonKey}`, continuation.label)
      : reason ? t('agent.chat.disclosure.system.approvalResultKept', 'The approval result is kept; this conversation did not continue.')
      : t('agent.chat.disclosure.system.approvalResultReturned', 'The approval result has returned.');
    return { ...step, summary: sentence, details: sentence };
  }
  const statusLabel = (status: unknown) => status === 'needs_reconciliation'
    ? t('agent.businessTasks.status.needs_reconciliation', 'Review required')
    : runtimeStatusLabel(status, t);
  if (event.type === 'agent_task_notification' && (
    metadata.runtime_result_integration_page === true || metadata.task_type === 'runtime_result_integration'
  ) && /^\d+ runtime result\(s\) ready in integration epoch \d+ \(terminal=\d+\/expected=\d+\)\.(?: Parent continuation denied: .+)?$/.test(text)) {
    const count = metadata.item_count;
    const stopped = ['denied', 'needs_reconciliation'].includes(String(metadata.continuation_status));
    const noResult = metadata.has_kept_result === false && !stopped;
    const title = noResult ? t('agent.chat.disclosure.system.colleagueNoResult', 'The colleague ended without returning a result.')
      : stopped && !hasKeptResult(metadata)
      ? t('agent.chat.disclosure.system.colleagueEnded', 'The colleague task has ended')
      : typeof count === 'number' && Number.isInteger(count) && count >= 0
      ? t('agent.chat.disclosure.system.resultsReceived', 'Received {{count}} task results', { count })
      : t('agent.chat.disclosure.system.resultsAvailable', 'Task results received');
    const review = stopped ? hasKeptResult(metadata)
      ? t('agent.chat.disclosure.system.resultsKept', 'Results are kept for review; this conversation did not continue.')
      : t('agent.chat.disclosure.system.noResultKept', 'There is no result to view; this conversation did not continue.') : undefined;
    const items = (metadata.result_manifest as { items?: Array<{ terminal_status?: string }> } | undefined)?.items || [];
    const cancelled = items.length > 0 && items.every(item => ['killed', 'cancelled', 'canceled'].includes(String(item.terminal_status)));
    return { ...display(title, review), ...(cancelled ? { status: 'cancelled' as const } : {}) };
  }
  if (event.type === 'team_member' && typeof metadata.member_name === 'string'
    && text === `Team member created: ${metadata.member_name}`) {
    return display(t('agent.chat.disclosure.system.coworkerAdded', 'Digital employee added: {{name}}', { name: metadata.member_name }));
  }
  if (event.type === 'file_changes' && text === 'file_changes' && typeof metadata.file_change_count === 'number') {
    return display(t('agent.chat.disclosure.system.filesUpdated', 'Updated {{count}} files', { count: metadata.file_change_count }));
  }
  if (['tool_group_activation', 'pack_activation', 'deferred_tools_delta'].includes(event.type)
    && (text === 'Activated MCP runtime tool group.' || text === 'Activated runtime tool groups for this task.'
      || /^Discovered deferred tools: [^\n]+$/.test(text))) {
    return display(t('agent.chat.disclosure.system.toolsReady', 'Tools ready'));
  }
  if ((event.type === 'workflow_run' || event.type === 'workflow_step' || metadata.action_kind === 'workflow')
    && text === `Workflow ${metadata.workflow_step_id ? `step ${metadata.workflow_step_id}` : 'run'} ${metadata.status}`) {
    return display(t('agent.chat.disclosure.system.taskProgress', 'Task update'), statusLabel(metadata.status));
  }
  if (event.type === 'schedule_fire' && typeof metadata.trigger_name === 'string'
    && text === `Workflow trigger fired: ${metadata.trigger_name}`) {
    return display(t('agent.chat.disclosure.system.scheduledTask', 'Scheduled task: {{name}}', { name: metadata.trigger_name }));
  }
  if (event.type === 'runtime_action_started' && typeof metadata.target_agent_name === 'string'
    && text === `Subagent ${metadata.target_agent_name} is running in the background.`) {
    return display(t('agent.chat.disclosure.system.subagentRunning', '{{name}} is working in the background.', { name: displayAgentName(metadata.target_agent_name) }));
  }
  if (event.type === 'goal' && typeof metadata.objective === 'string'
    && [`Goal started: ${metadata.objective}`, `Goal updated: ${metadata.objective}`, `Goal ${metadata.status}: ${metadata.objective}`].includes(text)) {
    return display(t('agent.chat.disclosure.system.taskProgress', 'Task update'), metadata.objective);
  }
  if (event.type === 'agent_task_notification' && typeof metadata.summary === 'string') {
    const childName = typeof metadata.child_agent_name === 'string' ? metadata.child_agent_name : undefined;
    const actor = childName || 'Background task';
    const status = metadata.status || 'completed';
    const summary = metadata.summary.trim();
    const clipped = summary.length > 240 ? `${summary.slice(0, 237).trimEnd()}...` : summary;
    if (text === `${actor} ${status}${clipped ? `: ${clipped}` : ''}`) {
      const name = childName ? displayAgentName(childName) : t('agent.chat.disclosure.system.taskProgress', 'Task update');
      return display(`${name} · ${statusLabel(status)}`, metadata.summary);
    }
  }
  return step;
}
