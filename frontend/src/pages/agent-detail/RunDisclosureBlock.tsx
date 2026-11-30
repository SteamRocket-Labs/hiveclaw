import { Link } from 'react-router-dom';
import { QueryClientContext, useQueryClient } from '@tanstack/react-query';
import { runtimeStatusLabel } from './runtimeStatus';
import { normalizeSessionRunId } from './chatRuntime';
import React from 'react';
import { useTranslation } from 'react-i18next';
import ReactMarkdown from 'react-markdown';
import i18n, { type TFunction } from 'i18next';
import {
  IconChevronRight,
  IconCircleCheck,
  IconCircleX,
  IconClock,
  IconExternalLink,
  IconPlayerStop,
  IconAlertCircle,
  IconBookmark,
  IconFileText,
  IconHelp,
  IconLoader2,
  IconSearch,
  IconTerminal2,
  IconTool,
} from '@tabler/icons-react';

import MarkdownRenderer from '../../components/MarkdownRenderer';
import { assistantReplyForDisplay } from './CanonicalCardAssistantSupplement';
import { toolStepLabel as localizedToolName } from './toolStepLabel';
import { fileReadFailureForDisplay, toolFailureForDisplay, toolOutputForDisplay } from './toolFailurePresentation';
import { memberFilename, memberToolSummaryFromRecord, memberToolSummarySentence, memberSummaryWithArgs } from './memberToolSummary';
import { commandExecutionOutcome, stepDelegationStillInProgress, stepFileAction } from './chatDisclosureReducer';
import { openDetailedRecord } from './DetailedRecordDrawer';
import { useAuthStore } from '../../stores';
import { useShowProcessDetail } from '../../utils/processDetailPreference';
import { PastedCredentialText } from '../session-workbench/PastedCredentialNotice';
import { isKeptResultStep, presentSystemStep } from './systemStepPresentation';
import type {
  RunStepKind,
  RunStepPresentation,
  RunAggregateSummary,
  RunStepSnapshot,
  RunTimelineSnapshot,
} from './chatDisclosureReducer';

// One Session turn owns one process block. Running work shows one live line; a
// finished turn folds into one activity-summary line (failed work opens itself).

export function getRunStepPresentation(step: RunStepSnapshot): RunStepPresentation {
  if (step.presentation) return step.presentation;
  if (step.status === 'failed' || step.status === 'blocked' || step.status === 'cancelled') return 'surface';
  if (
    step.kind === 'reasoning'
    || step.kind === 'commentary'
    || step.kind === 'prose'
    || step.kind === 'compaction'
  ) return 'process';
  if (step.kind === 'tool' || step.kind === 'search' || step.kind === 'file') return 'tool_history';
  return 'surface';
}

function formatDuration(durationMs?: number): string {
  if (!durationMs || durationMs < 1000) return '';
  const seconds = Math.round(durationMs / 1000);
  if (seconds < 60) return i18n.t('agent.chat.disclosure.elapsedSeconds', '{{seconds}}s', { seconds }) || `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder > 0
    ? i18n.t('agent.chat.disclosure.elapsedMinutesSeconds', '{{minutes}}m {{seconds}}s', { minutes, seconds: remainder }) || `${minutes}m ${remainder}s`
    : i18n.t('agent.chat.disclosure.elapsedMinutes', '{{minutes}}m', { minutes }) || `${minutes}m`;
}

const OBSERVED_RUN_DURATION_STORAGE_PREFIX = 'hive.session.observed-run-duration.v1:';

function readObservedRunDuration(presentationKey: string | null): number {
  if (!presentationKey || typeof window === 'undefined') return 0;
  try {
    const value = Number(window.sessionStorage.getItem(`${OBSERVED_RUN_DURATION_STORAGE_PREFIX}${presentationKey}`));
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

function persistObservedRunDuration(presentationKey: string | null, durationMs: number): void {
  if (!presentationKey || durationMs <= 0 || typeof window === 'undefined') return;
  try {
    const storageKey = `${OBSERVED_RUN_DURATION_STORAGE_PREFIX}${presentationKey}`;
    const previous = Number(window.sessionStorage.getItem(storageKey));
    if (!Number.isFinite(previous) || durationMs > previous) {
      window.sessionStorage.setItem(storageKey, String(durationMs));
    }
  } catch {
    // Session presentation persistence is best-effort; durable runtime
    // evidence remains the fallback when browser storage is unavailable.
  }
}

function useRunDuration(timeline: RunTimelineSnapshot, presentationKey: string | null): string {
  const running = timeline.status === 'running' || Boolean(timeline.delegationInFlight);
  const parsed = timeline.startedAt ? Date.parse(timeline.startedAt) : NaN;
  const sampleEnd = Date.parse(timeline.completedAt || '');
  const waitingMs = timeline.durationMs != null && Number.isFinite(sampleEnd)
    ? Math.max(0, sampleEnd - parsed - timeline.durationMs) : 0;
  const computeLiveDuration = React.useCallback(() => {
    if (!running || Number.isNaN(parsed)) return 0;
    // A live clock can observe the terminal frame slightly after the durable
    // completion timestamp. Preserve only fully elapsed seconds so that
    // sub-second transport latency cannot add a second which disappears on
    // reload when the authoritative duration is rendered.
    return Math.floor(Math.max(0, Date.now() - parsed - waitingMs) / 1000) * 1000;
  }, [parsed, running, waitingMs]);
  const observationKey = presentationKey || timeline.id;
  const [observed, setObserved] = React.useState(() => ({
    observationKey,
    durationMs: Math.max(computeLiveDuration(), readObservedRunDuration(presentationKey)),
  }));
  // A delayed terminal projection may carry an execution duration shorter
  // than the elapsed time the user has already watched. Preserve the largest
  // observed value for this mounted run so completion never moves backwards.
  React.useEffect(() => {
    const observe = () => {
      const durationMs = running ? computeLiveDuration() : timeline.durationMs ?? 0;
      setObserved((previous) => previous.observationKey === observationKey
        ? { ...previous, durationMs: Math.max(previous.durationMs, durationMs) }
        : {
            observationKey,
            durationMs: Math.max(durationMs, readObservedRunDuration(presentationKey)),
          });
    };
    observe();
    if (!running || Number.isNaN(parsed)) return undefined;
    const timer = window.setInterval(observe, 1000);
    return () => window.clearInterval(timer);
  }, [computeLiveDuration, observationKey, parsed, presentationKey, running, timeline.durationMs]);
  const observedDurationMs = observed.observationKey === observationKey
    ? observed.durationMs
    : Math.max(
        running ? computeLiveDuration() : timeline.durationMs ?? 0,
        readObservedRunDuration(presentationKey),
      );
  React.useEffect(() => {
    // Only a live clock is worth remembering; a terminal duration is typed
    // server evidence and must never be inflated by client observation (X2 B).
    if (running && !timeline.durationIsFinal) persistObservedRunDuration(presentationKey, observedDurationMs);
  }, [observedDurationMs, presentationKey, running, timeline.durationIsFinal]);
  if (timeline.durationIsFinal) return formatDuration(timeline.durationMs);
  // A net working-time sample supersedes wall time observed before approval,
  // including an older browser cache. Keep the existing timer and start point.
  if (waitingMs > 0 && (running || timeline.status === 'blocked')) {
    return formatDuration(running ? computeLiveDuration() : timeline.durationMs);
  }
  // X2 B: once a block reached a terminal status its duration is typed server
  // evidence computed the same way live and after reload. The observed client
  // clock may only serve live work (run 18: 44 s at the failed status settled
  // to the typed 35 s); a delayed terminal projection never re-inflates it.
  // `blocked` keeps the live elapsed clock while the member waits.
  if (!running && timeline.status !== 'blocked' && timeline.status !== 'idle') {
    return formatDuration(timeline.durationMs);
  }
  const duration = formatDuration(Math.max(observedDurationMs, timeline.durationMs ?? 0));
  if (duration) return duration;
  return running && !Number.isNaN(parsed) ? i18n.t('agent.chat.disclosure.elapsedSeconds', '{{seconds}}s', { seconds: 0 }) : '';
}

function stepMarkerLabel(status: RunStepSnapshot['status'] | undefined, t: TFunction, unconfirmed = false, colleagueWaiting = false): string | undefined {
  if (unconfirmed) return t('agent.chat.disclosure.resultUnconfirmed', 'The outcome is unconfirmed.');
  if (status === 'cancelled') return t('agent.chat.disclosure.stoppedMarker', 'Stopped');
  if (status === 'interrupted') return t('agent.chat.disclosure.interruptedBadge', 'Interrupted');
  if (status === 'blocked') return colleagueWaiting
    ? t('agent.chat.disclosure.colleagueWaitingMarker', 'Waiting for colleague')
    : t('agent.chat.disclosure.blockedMarker', 'Needs attention');
  if (status === 'failed') return t('agent.chat.disclosure.failedMarker', 'Not completed');
  if (status === 'running' || status === 'queued') return runtimeStatusLabel(status, t);
  return undefined;
}

function stepWaitingForColleague(step: RunStepSnapshot): boolean {
  if (['cancelled', 'killed', 'canceled'].includes((step.details as { taskTerminalStatus?: string } | null)?.taskTerminalStatus || '')) return false;
  const summary = (step.details as { memberSummary?: { kind?: string; state?: string; status?: string } } | null)?.memberSummary;
  const observedRunning = summary?.kind === 'colleague_result' && summary.state === 'in_progress';
  // A new delegation is also suspended, so that status cannot distinguish
  // passive colleague work from waiting for a member; keep its clock marker.
  return (observedRunning || stepDelegationStillInProgress(step))
    && !['waiting_approval', 'waiting_budget_approval'].includes(summary?.status || '');
}

function stepIsUnconfirmed(step: RunStepSnapshot): boolean {
  return (step.details as { memberSummary?: { state?: string } } | null)?.memberSummary?.state === 'unknown';
}

function StepIcon({ kind, running, status, unconfirmed, colleagueWaiting }: { kind: RunStepKind; running: boolean; status?: RunStepSnapshot['status']; unconfirmed?: boolean; colleagueWaiting?: boolean }) {
  const { t } = useTranslation();
  const size = 14;
  const label = stepMarkerLabel(status, t, unconfirmed, colleagueWaiting);
  if (label) {
    const Marker = unconfirmed ? IconHelp : status === 'cancelled' || status === 'interrupted' ? IconPlayerStop : status === 'blocked' ? (colleagueWaiting ? IconClock : IconAlertCircle)
      : status === 'running' || status === 'queued' ? IconLoader2 : IconCircleX;
    return <span role="img" aria-label={label}><Marker size={size} stroke={2.1} aria-hidden="true"
      className={running ? 'session-tui-step-spinner' : undefined} /></span>;
  }
  if (running) {
    return <IconLoader2 size={size} stroke={2.2} className="session-tui-step-spinner" />;
  }
  if (kind === 'search') return <IconSearch size={size} stroke={2.1} />;
  if (kind === 'file') return <IconFileText size={size} stroke={2.1} />;
  if (kind === 'command') return <IconTerminal2 size={size} stroke={2.1} />;
  if (kind === 'question' || kind === 'plan' || kind === 'permission') return <IconHelp size={size} stroke={2.1} />;
  if (kind === 'reasoning') return <IconCircleCheck size={size} stroke={2.1} />;
  return <IconTool size={size} stroke={2.1} />;
}

/** The colleague's conversation link renders only inside the viewer's own
 * private session — the delegated child's owner is the requester — and only
 * when the colleague already sits in the member's own authority-filtered
 * roster cache (X1-r3 ruling 1): owning the session does not prove the
 * member can open this colleague. Without a cached roster there is nothing
 * to gate on, so no link; no new request is made. Names cannot identify a
 * colleague; the stored agent and child session ids own the route. */
function ColleagueConversationLink({ metadata }: { metadata: Record<string, unknown> }) {
  const { t } = useTranslation();
  const agentId = normalizeSessionRunId(typeof metadata.to_agent === 'string' ? metadata.to_agent : '');
  const sessionId = normalizeSessionRunId(typeof metadata.child_session_id === 'string' ? metadata.child_session_id : '');
  // Render hosts without a provider (static projections) have no known cache.
  const queryClient = React.useContext(QueryClientContext) as ReturnType<typeof useQueryClient> | null;
  const tenantId = localStorage.getItem('current_tenant_id')
    || useAuthStore.getState().user?.tenant_id
    || '';
  const listed = queryClient?.getQueryData<Array<{ id: string }>>(['agents', tenantId]) || [];
  if (!agentId || !sessionId || !listed.some(agent => normalizeSessionRunId(agent.id) === agentId)) return null;
  return (
    <p className="run-colleague-link">
      <Link to={`/agents/${agentId}/sessions/${sessionId}`}>{t('agent.chat.disclosure.openColleagueConversation', 'Open this colleague\'s conversation')}</Link>
    </p>
  );
}

function commandOutcome(details: unknown): 'done' | 'failed' | 'unknown' | null {
  const record = details && typeof details === 'object' ? details as Record<string, unknown> : {};
  // X3c r2: the typed execution result goes through the one shared predicate
  // the step status uses, so the sentence and the marker never diverge.
  const typed = commandExecutionOutcome(record.executionResult);
  if (typed !== null) return typed;
  const values = [details, record.result, record.rawResult];
  const records = values.flatMap(value => {
    if (typeof value === 'string') {
      try { value = JSON.parse(value); } catch { return []; }
    }
    return value && typeof value === 'object' && !Array.isArray(value) ? [value as Record<string, unknown>] : [];
  });
  if (records.some(value => value.timed_out === true || value.ok === false || value.error || value.error_class)) return 'unknown';
  const exitCodes = records.flatMap(value => typeof value.exit_code === 'number' && Number.isFinite(value.exit_code)
    ? [value.exit_code] : []);
  if (exitCodes.some(code => code !== 0)) return 'failed';
  return exitCodes.includes(0) ? 'done' : null;
}

function isToolStep(step: RunStepSnapshot): boolean {
  return Boolean(toolNameOf(step) || ['tool', 'file', 'search', 'command'].includes(step.kind));
}

/** The one plain sentence a tool step is shown as: the v3 row label and the
 * expanded body both read it, so a step is never written out twice. */
function toolStepSentence(step: RunStepSnapshot, t: TFunction): string {
  {
    const toolName = toolNameOf(step);
    const skillKey = toolName === 'save_skill' ? 'skillSave'
      : toolName === 'reconcile_skill_candidate' ? 'skillCheck' : null;
    if (skillKey && ['running', 'done', 'failed'].includes(step.status) && !stepIsUnconfirmed(step)) {
      const state = step.status === 'running' ? 'Started' : step.status === 'done' ? 'Done' : 'Failed';
      const fallback = skillKey === 'skillSave'
        ? { Started: 'Saving a skill.', Done: 'The skill save request returned a result.', Failed: 'The skill was not saved this time.' }
        : { Started: 'Checking whether the skill was saved.', Done: 'The skill request returned a result.', Failed: 'Could not check whether the skill was saved.' };
      const details = step.details as { args?: Record<string, unknown>; result?: string } | undefined;
      let result: Record<string, unknown> | undefined;
      try { result = JSON.parse(details?.result || ''); } catch { /* Legacy submissions return prose, not typed outcomes. */ }
      const args = details?.args;
      const saved = result?.schema === 'hive.reviewed_skill_activation_result.v1'
        && ['provisional', 'already_installed'].includes(String(result.status));
      const cancelled = result?.schema === 'hive.skill_candidate_operation.v1' && result.status === 'cancelled';
      const done = step.status === 'done' ? skillKey === 'skillSave'
        ? saved || args?.reviewed_revision_id
          ? t('agent.chat.toolResults.memberSummary.skillSaveActivated', 'Saved a skill.')
          : args ? t('agent.chat.toolResults.memberSummary.skillSaveSubmitted', 'Submitted the skill for review; it can be used after approval.') : null
        : cancelled || args?.action === 'cancel'
          ? t('agent.chat.toolResults.memberSummary.skillCheckCancelled', 'Cancelled this skill submission.')
          : args?.action === 'retry'
            ? t('agent.chat.toolResults.memberSummary.skillSaveSubmitted', 'Submitted the skill for review; it can be used after approval.')
            : args?.action === 'status' || result?.schema === 'hive.skill_candidate_operations.v1'
              ? t('agent.chat.toolResults.memberSummary.skillCheckStatus', 'Checked whether the skill was saved.') : null
        : null;
      return toolFailureForDisplay(step.details, t, step.status)
        || done || t(`agent.chat.toolResults.memberSummary.${skillKey}${state}`, fallback[state]);
    }
    // X3: summarized tools show one plain sentence in place of the raw result
    // the model saw. There is deliberately no way to view the raw text here.
    // An unknown kind falls through to a plain action/status sentence.
    const memberSummary = memberToolSummaryFromRecord(
      (step.details as { memberSummary?: unknown } | null)?.memberSummary,
    );
    if (memberSummary) {
      if (memberSummary.kind === 'file_read' && memberSummary.state === 'not_done') {
        const failure = fileReadFailureForDisplay(memberSummary.errorClass, t)
          || toolFailureForDisplay(step.details, t, step.status)
          || toolFailureForDisplay({ ok: false, tool_name: toolName, error_class: memberSummary.errorClass || '' }, t, 'failed');
        if (failure) return failure;
      }
      const args = (step.details as { args?: Record<string, unknown> } | null)?.args;
      const memberSentence = memberToolSummarySentence(memberSummaryWithArgs(memberSummary, args), t);
      if (memberSentence) return memberSentence;
    }
    // Legacy live frames can still lack the backend summary (R15b). The
    // shared terminal override above owns final state; only an unsummarized,
    // non-terminal observation may use this typed-JSON compatibility copy.
    const raw = (step.details as { rawResult?: unknown; result?: unknown } | null)?.rawResult
      ?? (step.details as { result?: unknown } | null)?.result;
    if (!memberSummary && ['done', 'running'].includes(step.status) && typeof raw === 'string'
      && ['delegate_to_agent', 'send_message_to_agent', 'check_async_task', 'list_async_tasks', 'task_output'].includes(toolName || '')) {
      try {
        const page = JSON.parse(raw);
        const tasks = toolName === 'list_async_tasks' ? page : toolName === 'task_output' ? [page?.task] : toolName === 'check_async_task' ? [page] : [];
        if ((page?.ok === true && page.operation === 'delegate' && ['queued', 'pending', 'running'].includes(page.status))
          || (Array.isArray(tasks) && tasks.some(task => task?.task_type === 'delegation' && ['pending', 'running'].includes(task.status)))) {
          return t('agent.chat.disclosure.colleagueWorking', 'The colleague is working. The result will return here.');
        }
      } catch { /* No typed compatibility observation. */ }
    }
    const command = step.kind === 'command' || ['run_command', 'execute_code', 'run_skill_tool'].includes(toolName || '');
    const outcome = command ? commandOutcome(step.details) : null;
    const summary = command && outcome !== null ? null : toolOutputForDisplay(step.details, t, step.status, !command);
    if (summary) return summary;
    const details = step.details as { args?: Record<string, unknown>; result?: unknown } | null;
    const path = step.kind === 'file' ? details?.args?.path ?? details?.args?.file_path : null;
    const file = memberFilename(path);
    if (['list_files', 'fs_list'].includes(toolName || '')) {
      return memberToolSummarySentence({ kind: 'file_list', state: step.status === 'done' ? 'done' : 'not_done' }, t) ?? '';
    }
    if (['read_file', 'fs_read', 'read_document'].includes(toolName || '') && step.status === 'done') {
      return memberToolSummarySentence({ kind: 'file_read', state: 'done', filename: file }, t) ?? '';
    }
    if (['write_file', 'fs_write'].includes(toolName || '') && step.status === 'done' && file) {
      return t('agent.chat.toolResults.memberSummary.fileWriteNamed', 'Wrote the file “{{filename}}”.', { filename: file });
    }
    const status = outcome === 'unknown' ? t('agent.chat.disclosure.resultUnconfirmed', 'The outcome is unconfirmed.')
      : outcome === 'done' ? t('agent.chat.disclosure.resultSucceeded', 'Succeeded')
      : outcome === 'failed' || step.status === 'failed'
        ? command ? runtimeStatusLabel('failed', t)
          : t('agent.chat.disclosure.failure.generic', 'The operation did not complete; the outcome is unconfirmed.')
      : step.status === 'interrupted' ? t('agent.chat.disclosure.stepInterrupted', 'Interrupted; no result was returned.')
      : step.status !== 'done' ? runtimeStatusLabel(step.status, t)
          : command ? t('agent.chat.disclosure.resultUnconfirmed', 'The outcome is unconfirmed.')
            : step.systemEvent && ['tool_group_activation', 'pack_activation', 'deferred_tools_delta'].includes(step.systemEvent.type)
              ? runtimeStatusLabel('done', t)
            : t('agent.chat.disclosure.resultReturned', 'Result returned');
    const action = localizedToolTitle(step, t);
    return file
      ? t('agent.chat.disclosure.resultFile', '{{action}}: {{file}}. {{status}}', { action, file, status })
      : t('agent.chat.disclosure.resultAction', '{{action}}. {{status}}', { action, status });
  }
}

function RunStepDetails({ step, viewerOwnsSession }: { step: RunStepSnapshot; viewerOwnsSession?: boolean }) {
  const { t } = useTranslation();
  if (isToolStep(step)) return <p>{toolStepSentence(step, t)}</p>;
  const detailText = typeof step.details === 'string' ? step.details : '';
  if (detailText.includes('[REDACTED_SECRET]')) return <pre className="run-detail-pre"><PastedCredentialText content={detailText} /></pre>;
  // The child session exists for an unfinished delegation too (failed,
  // cancelled, contract mismatch), so all delegation rows may carry the link
  // (X1-r3 ruling 1); the roster gate above still decides reachability.
  const colleagueLink = (step.systemEvent?.type === 'child_session' || step.systemEvent?.metadata.action_kind === 'a2a_delegation')
    && step.systemEvent && viewerOwnsSession
    ? <ColleagueConversationLink metadata={step.systemEvent.metadata} /> : null;
  if (detailText) return <>{<MarkdownRenderer content={detailText} />}{colleagueLink}</>;
  return colleagueLink;
}

function proseText(step: RunStepSnapshot): string {
  if (typeof step.details === 'string' && step.details.trim()) return step.details.trim();
  return step.summary?.trim() || '';
}

function RunProse({ step }: { step: RunStepSnapshot }) {
  // The answer renders as its own message below the block; its in-run copy
  // with the same bytes is not shown twice (X1 run 15).
  if (step.repeatsAnswer) return null;
  const content = assistantReplyForDisplay(proseText(step));
  if (!content) return null;
  return (
    <article
      data-testid={step.kind === 'commentary' ? 'run-disclosure-commentary' : 'run-disclosure-prose'}
      data-kind={step.kind}
      className="run-commentary"
    >
      <MarkdownRenderer content={content} className="run-commentary-content" />
    </article>
  );
}

function RunCompactionBoundary({ step }: { step: RunStepSnapshot }) {
  const { t } = useTranslation();
  const running = step.status === 'running';
  const label = running
    ? t('agent.chat.disclosure.contextCompacting', 'Automatically compacting context')
    : t('agent.chat.disclosure.contextCompacted', 'Context was automatically compacted');
  return (
    <div
      data-testid="run-disclosure-compaction"
      data-status={step.status}
      className={running ? 'run-compaction is-running' : 'run-compaction'}
    >
      <span className="run-compaction-icon">
        {running
          ? <IconLoader2 size={14} stroke={2.1} className="session-tui-step-spinner" aria-hidden="true" />
          : <IconFileText size={14} stroke={2.1} aria-hidden="true" />}
      </span>
      <span className="run-compaction-label">{label}</span>
    </div>
  );
}

/** The original tool id kept in the step's details (operators' evidence). */
function toolNameOf(step: RunStepSnapshot): string | null {
  const details = step.details;
  if (!details || typeof details !== 'object' || Array.isArray(details)) return null;
  const toolName = (details as { toolName?: unknown; name?: unknown }).toolName
    || (details as { name?: unknown }).name;
  return typeof toolName === 'string' && toolName.trim() ? toolName : null;
}

function hasStepDetails(step: RunStepSnapshot): boolean {
  return Boolean(toolNameOf(step) || ['tool', 'file', 'search', 'command'].includes(step.kind)
    || (typeof step.details === 'string' && step.details.trim()));
}

function localizedToolTitle(step: RunStepSnapshot, t: TFunction): string {
  if (step.titleIsLocalized) return step.title;
  if (step.kind === 'reasoning' && step.title === 'Thinking' && step.status !== 'running' && step.status !== 'blocked') {
    return t('agent.chat.disclosure.thought', 'Thought');
  }
  if (step.kind === 'permission' && step.title === 'permission_resolved') {
    return t('sessionWorkbench.threadItem.type.approval_decision', 'Approval decision');
  }
  // X3c r3: fs_write's collapsed title follows the stored kind — a delete
  // row is titled by what it did, never "Write file".
  if ((step.details as { memberSummary?: { kind?: string } } | null)?.memberSummary?.kind === 'file_delete') {
    return t('agent.chat.disclosure.toolTitle.deleteFile', 'Delete file');
  }
  return localizedToolName(toolNameOf(step), t, step.title);
}

// ---------------------------------------------------------------------------
// v3 process presentation (design.html: live line, activity summary, steps).
//
// Running: one live status line says what the colleague is doing now. Done: the
// whole process folds into one activity-summary line; opening it lists the
// steps in plain words, one row per step. With "显示详细过程" on, a row also
// shows the tool, its arguments and its duration.
// ---------------------------------------------------------------------------

/** A step that has run this long with no result becomes a "stuck" question. */
const STUCK_AFTER_MS = 120_000;

/** The platform's own bookkeeping: looking up tools, loading skills or memory.
 * Never shown as a step, never counted. */
const INTERNAL_TOOL_NAMES = new Set([
  'load_skill',
  'tool_search',
  'discover_resources',
  'search_clawhub',
  'list_mcp_tools',
  'inspect_mcp_tool',
  'mcp_auth_status',
  'read_ledger',
  'get_goal',
]);
const INTERNAL_TITLES = new Set(['Load skill', 'Loading tools']);

export function isInternalStep(step: RunStepSnapshot): boolean {
  const name = (toolNameOf(step) || '').toLowerCase();
  if (name) return INTERNAL_TOOL_NAMES.has(name);
  return step.kind === 'tool' && INTERNAL_TITLES.has(step.title);
}

function stepNarration(step: RunStepSnapshot): string {
  return step.kind === 'reasoning' ? proseText(step) : '';
}

/** A saved memory the member can see: a finished step whose result carries the backend's typed
 * `remembered` field (only a successful save_memory result does). A rejected, held, skipped or
 * failed save has none; the step's arguments and the receipt's words never prove a save (X3b ruling). */
function savedMemoryText(step: RunStepSnapshot): string | null {
  const remembered = (step.details as { remembered?: { text?: unknown } } | null)?.remembered;
  if (step.status !== 'done' || typeof remembered?.text !== 'string') return null;
  const text = remembered.text.trim().replace(/\s+/g, ' ');
  if (!text) return null;
  return text.length > 120 ? `${text.slice(0, 119)}…` : text;
}

/** The same call with the same arguments is one step: the latest attempt wins,
 * so a retry that worked leaves no failed twin behind. */
export function dedupeSteps(steps: RunStepSnapshot[]): RunStepSnapshot[] {
  const latest = new Map<string, number>();
  const keyOf = (step: RunStepSnapshot): string | null => {
    const name = toolNameOf(step);
    if (!name || step.systemEvent) return null;
    const raw = (step.details as { args?: unknown } | null)?.args;
    // Calls without arguments cannot be told apart, so they are never merged.
    if (!raw || typeof raw !== 'object' || Object.keys(raw as object).length === 0) return null;
    let args = '';
    try { args = JSON.stringify(raw); } catch { return null; }
    return `${name}|${args}`;
  };
  steps.forEach((step, index) => {
    const key = keyOf(step);
    if (key) latest.set(key, index);
  });
  return steps.filter((step, index) => {
    const key = keyOf(step);
    return !key || latest.get(key) === index;
  });
}

/** Decides which steps a member sees as rows. */
function stepShownAsRow(step: RunStepSnapshot, detail: boolean): boolean {
  if (isInternalStep(step)) return false;
  if (step.kind === 'reasoning') return detail && Boolean(stepNarration(step));
  // The colleague's own progress words stay in the opened list; the answer's copy does not repeat.
  if (step.kind === 'commentary' || step.kind === 'prose') return !step.repeatsAnswer && Boolean(proseText(step));
  if (step.kind === 'compaction') return detail;
  return true;
}

function isNarration(step: RunStepSnapshot): boolean {
  return step.kind === 'reasoning' || step.kind === 'commentary' || step.kind === 'prose';
}

/** The first line of what the colleague said (the platform's deliverable marker never shows). */
function narrationLine(step: RunStepSnapshot): string {
  return firstLine(assistantReplyForDisplay(proseText(step)));
}

function firstLine(text: string): string {
  const line = text.split('\n').map((part) => part.replace(/^[#>*\-•\s]+/, '').trim()).find(Boolean) || '';
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/** The typed one-line detail of a step (a query, a host, a file name). A pasted credential never shows,
 * on a row, on the live line or on the stuck card. */
function stepDetailText(step: RunStepSnapshot): string {
  return step.summary && !step.summary.includes('[REDACTED_SECRET]') ? step.summary : '';
}

/** What a tool step is, as words: its title, then its detail. */
function stepWhat(step: RunStepSnapshot, t: TFunction): string {
  const title = localizedToolTitle(step, t);
  const detail = stepDetailText(step);
  return detail ? `${title} ${detail}` : title;
}

/** What the step is doing, in the present tense, for the live line. */
function liveStepText(step: RunStepSnapshot, t: TFunction): string {
  if (isNarration(step)) {
    return narrationLine(step) || t('v3Messages.live.thinking', 'Thinking…');
  }
  return t('v3Messages.live.doing', 'Working on: {{what}}', { what: stepWhat(step, t) });
}

/** One plain sentence per step row. A step that is not a tool call reads as its
 * title and a one-line preview; the preview is plain text, never raw markdown. */
function stepRowLabel(step: RunStepSnapshot, t: TFunction, resultPreview: boolean, previewShownBelow: boolean): React.ReactNode {
  if (step.status === 'running' || step.status === 'queued') return liveStepText(step, t);
  if (isToolStep(step)) {
    const sentence = toolStepSentence(step, t).trim();
    if (sentence) {
      // Calls of one kind stay distinguishable: the typed, already-sanitized summary
      // (a query, a host, a file name) follows the sentence unless it already says it.
      const detail = stepDetailText(step);
      return detail && !sentence.includes(detail) ? `${sentence} · ${detail}` : sentence;
    }
  }
  if (isNarration(step)) return narrationLine(step);
  const title = localizedToolTitle(step, t);
  const preview = resultPreview && step.systemEvent?.type === 'child_session' && typeof step.details === 'string'
    ? step.details : step.summary;
  // An opened failed or stopped row states its sentence once, in the body.
  if (!preview || previewShownBelow) return title;
  return (
    <>
      {title} · {preview.includes('[REDACTED_SECRET]')
        ? <PastedCredentialText content={preview} />
        : <ReactMarkdown allowedElements={[]} unwrapDisallowed skipHtml>{preview}</ReactMarkdown>}
    </>
  );
}

function formatStepDuration(durationMs: number, t: TFunction): string {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return '';
  return t('v3Messages.process.stepSeconds', '{{seconds}} s', { seconds: (durationMs / 1000).toFixed(1) });
}

/** Detailed-process view only: tool id, arguments, duration. */
function StepTechnical({ step }: { step: RunStepSnapshot }) {
  const { t } = useTranslation();
  const tool = toolNameOf(step);
  const args = (step.details as { args?: unknown } | null)?.args;
  let argsText = '';
  if (args && typeof args === 'object' && Object.keys(args as object).length > 0) {
    try { argsText = JSON.stringify(args); } catch { argsText = ''; }
  }
  if (argsText.length > 240) argsText = `${argsText.slice(0, 239)}…`;
  const duration = step.durationMs != null ? formatStepDuration(step.durationMs, t) : '';
  if (!tool && !argsText && !duration) return null;
  return (
    <span className="v3-step-tech" data-testid="run-step-technical">
      {tool && <code title={t('v3Messages.process.tool', 'Tool')}>{tool}</code>}
      {argsText && <code title={t('v3Messages.process.arguments', 'Arguments')}>{argsText}</code>}
      {duration && <span title={t('v3Messages.process.duration', 'Duration')}>{duration}</span>}
    </span>
  );
}

function ProcessRow({ step, detail, resultPreview, viewerOwnsSession }: { step: RunStepSnapshot; detail: boolean; resultPreview: boolean; viewerOwnsSession?: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = React.useState(false);
  // A tool step reads as one sentence; only a step with more to say than its
  // sentence (a delegation update, a system notice, a colleague link) opens.
  const expandable = !isToolStep(step) && step.kind !== 'reasoning' && hasStepDetails(step);
  const label = stepRowLabel(step, t, resultPreview, open && (step.status === 'failed' || step.status === 'cancelled'));
  const unconfirmed = stepIsUnconfirmed(step);
  const colleagueWaiting = stepWaitingForColleague(step);
  const marked = Boolean(stepMarkerLabel(step.status, t, unconfirmed, colleagueWaiting));
  return (
    <li
      data-testid="run-disclosure-step"
      data-presentation={getRunStepPresentation(step)}
      data-status={step.status}
      className={`v3-step ${getRunStepPresentation(step) === 'surface' ? 'run-step' : 'run-tool-history-item'}${step.status === 'failed' ? ' is-bad' : ''}${marked ? ' has-mark' : ''}`}
    >
      {marked && (
        <span className="v3-step-mark">
          <StepIcon kind={step.kind} running={step.status === 'running'} status={step.status}
            unconfirmed={unconfirmed} colleagueWaiting={colleagueWaiting} />
        </span>
      )}
      <span className="v3-step-main">
        {expandable ? (
          <button type="button" className="v3-step-toggle" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
            <span className="v3-step-label">{label}</span>
            <IconChevronRight className="v3-step-chev" size={12} stroke={2.2} aria-hidden="true" />
          </button>
        ) : <p className="v3-step-text">{label}</p>}
        {detail && <StepTechnical step={step} />}
        {open && <div className="v3-step-body"><RunStepDetails step={step} viewerOwnsSession={viewerOwnsSession} /></div>}
      </span>
    </li>
  );
}

// ---------------------------------------------------------------------------
// A finished run's opened list (contract §4): what was done, grouped by what it
// was for and written in the past tense ("看了 3 份文件", "写了 周报.md"), not one
// row per call. Narration, what the colleague said between calls, is not a step:
// it lives on the live line while the run goes, and only the answer is a reply.
// ---------------------------------------------------------------------------

type GroupIntent = 'read' | 'check' | 'write' | 'edit' | 'search' | 'run';
interface StepGroup { intent: GroupIntent; count: number; names: string[] }
type ListItem = { kind: 'group'; id: string; group: StepGroup } | { kind: 'step'; step: RunStepSnapshot };

const SCRIPT_FILE = /\.(?:py|js|mjs|cjs|ts|sh|bash|rb|sql)$/i;
const MAX_GROUP_NAMES = 3;

/** The file a file step touched, as its base name: the backend's typed summary names it first (settled events carry no
 * arguments), else the path argument. Used only to tell files apart; what is shown goes through `memberFilename`. */
function stepFile(step: RunStepSnapshot): string | undefined {
  const details = step.details as { memberSummary?: { filename?: unknown }; args?: Record<string, unknown> } | null;
  const raw = [details?.memberSummary?.filename, details?.args?.path, details?.args?.file_path]
    .find((value): value is string => typeof value === 'string' && value.trim() !== '');
  return raw?.trim().split(/[/\\]/).pop() || undefined;
}

/** The script a shell command ran when its arguments name one. The command text itself is never shown. */
function ranScript(step: RunStepSnapshot): string | undefined {
  const command = (step.details as { args?: { command?: unknown } } | null)?.args?.command;
  if (typeof command !== 'string') return undefined;
  const script = command.split(/\s+/).map((part) => part.replace(/^["']+|["']+$/g, '')).find((part) => SCRIPT_FILE.test(part));
  return memberFilename(script);
}

/** What a finished step was for, or null when it keeps its own row (failed, unconfirmed, or no plain name for it).
 * Reading back a file this run wrote is a check, not another look. */
function groupIntent(step: RunStepSnapshot, written: Set<string>): GroupIntent | null {
  if (step.status !== 'done' || stepIsUnconfirmed(step)) return null;
  if ((step.details as { memberSummary?: { state?: string } } | null)?.memberSummary?.state === 'not_done') return null;
  const action = stepFileAction(step);
  if (action === 'file_read') {
    const file = stepFile(step);
    return file && written.has(file) ? 'check' : 'read';
  }
  if (action === 'file_write') return 'write';
  if (action === 'file_edit') return 'edit';
  if (step.kind === 'search') return 'search';
  if (step.kind === 'command' && commandOutcome(step.details) === 'done') return 'run';
  return null;
}

/** Neighbouring steps with the same purpose become one row; the same file twice in a row counts once. */
function groupFinishedSteps(steps: RunStepSnapshot[]): ListItem[] {
  const written = new Set<string>();
  const items: ListItem[] = [];
  let seen = new Set<string>();
  for (const step of steps) {
    const intent = groupIntent(step, written);
    if (!intent) { items.push({ kind: 'step', step }); continue; }
    const file = stepFile(step);
    if ((intent === 'write' || intent === 'edit') && file) written.add(file);
    const name = intent === 'run' ? ranScript(step) : intent === 'search' ? undefined : memberFilename(file);
    const key = intent === 'run' || intent === 'search' || !file ? step.id : file;
    const last = items[items.length - 1];
    if (last?.kind === 'group' && last.group.intent === intent) {
      if (!seen.has(key)) { seen.add(key); last.group.count += 1; }
      if (name && !last.group.names.includes(name)) last.group.names.push(name);
    } else {
      seen = new Set([key]);
      items.push({ kind: 'group', id: step.id, group: { intent, count: 1, names: name ? [name] : [] } });
    }
  }
  return items;
}

/** "a.md、b.md" with the rest folded into "等". */
function joinNames(names: string[], t: TFunction): string {
  const shown = names.slice(0, MAX_GROUP_NAMES).join(t('v3Messages.process.group.separator', ', '));
  return names.length > MAX_GROUP_NAMES ? t('v3Messages.process.group.andMore', '{{names}} and more', { names: shown }) : shown;
}

function groupLabel({ intent, count, names }: StepGroup, t: TFunction): string {
  if (count === 1 && names.length === 1) {
    const [name] = names;
    if (intent === 'read') return t('v3Messages.process.group.readNamed', 'Read {{name}}', { name });
    if (intent === 'check') return t('v3Messages.process.group.checkNamed', 'Checked {{name}}', { name });
    if (intent === 'write') return t('v3Messages.process.group.writeNamed', 'Wrote {{name}}', { name });
    if (intent === 'edit') return t('v3Messages.process.group.editNamed', 'Edited {{name}}', { name });
    if (intent === 'run') return t('v3Messages.process.group.runNamed', 'Ran {{name}}', { name });
  }
  const counted = intent === 'read' ? t('v3Messages.activity.files', 'Read {{count}} files', { count })
    : intent === 'check' ? t('v3Messages.process.group.check', 'Checked {{count}} files', { count })
    : intent === 'write' ? t('v3Messages.activity.writes', 'Wrote {{count}} files', { count })
    : intent === 'edit' ? t('v3Messages.activity.edits', 'Edited {{count}} files', { count })
    : intent === 'search' ? t('v3Messages.activity.searches', 'Searched the web {{count}} times', { count })
    : t('v3Messages.activity.commands', 'Ran {{count}} commands', { count });
  return names.length > 0 ? t('v3Messages.process.group.withNames', '{{what}}: {{names}}', { what: counted, names: joinNames(names, t) }) : counted;
}

/** A model's words between calls (not a runtime notice): shown on the live line, never as a finished step. */
function isNarrationStep(step: RunStepSnapshot): boolean {
  return isNarration(step) && getRunStepPresentation(step) !== 'surface';
}

/** The files a stopped run had already written or edited: real results the member keeps. */
function keptFileNames(steps: RunStepSnapshot[]): string[] {
  const names: string[] = [];
  for (const step of steps) {
    const action = step.status === 'done' ? stepFileAction(step) : undefined;
    const name = action === 'file_write' || action === 'file_edit' ? memberFilename(stepFile(step)) : undefined;
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

function ProcessSteps({ steps, detail, resultPreview = false, viewerOwnsSession, grouped = false }: { steps: RunStepSnapshot[]; detail: boolean; resultPreview?: boolean; viewerOwnsSession?: boolean; grouped?: boolean }) {
  const { t } = useTranslation();
  if (steps.length === 0) return null;
  const items: ListItem[] = grouped ? groupFinishedSteps(steps) : steps.map((step) => ({ kind: 'step' as const, step }));
  return (
    <>
      <ul className="v3-steps" aria-label={t('v3Messages.process.stepsLabel', 'What I did')}>
        {items.map((item) => {
          if (item.kind === 'group') {
            return (
              <li key={item.id} data-testid="run-disclosure-step" data-presentation="tool_history" data-status="done" data-group={item.group.intent} className="v3-step run-tool-history-item">
                <span className="v3-step-main"><p className="v3-step-text">{groupLabel(item.group, t)}</p></span>
              </li>
            );
          }
          const step = item.step;
          return step.kind === 'compaction'
            ? <li key={step.id} className="v3-step"><span className="v3-step-main"><RunCompactionBoundary step={step} /></span></li>
            : step.kind === 'commentary' || step.kind === 'prose'
              ? <li key={step.id} className="v3-step v3-step-prose" data-status={step.status}><RunProse step={step} /></li>
              : <ProcessRow key={step.id} step={step} detail={detail} resultPreview={resultPreview} viewerOwnsSession={viewerOwnsSession} />;
        })}
      </ul>
      {/* The only way into the record from a run that went well: the engineer's view of every call. */}
      <button type="button" className="v3-step-record" data-testid="run-open-record" onClick={openDetailedRecord}>
        {t('v3Messages.process.record', 'Detailed record')}
        <IconExternalLink size={13} stroke={1.9} aria-hidden="true" />
      </button>
    </>
  );
}

/** Locale-neutral aggregate in colleague words: "看了 1 份文件 · 写了 1 份文件". */
function activityParts(summary: RunAggregateSummary | undefined, t: TFunction): string[] {
  if (!summary) return [];
  const parts: string[] = [];
  if (summary.files > 0) parts.push(t('v3Messages.activity.files', 'Read {{count}} files', { count: summary.files }));
  if (summary.writes) parts.push(t('v3Messages.activity.writes', 'Wrote {{count}} files', { count: summary.writes }));
  if (summary.edits) parts.push(t('v3Messages.activity.edits', 'Edited {{count}} files', { count: summary.edits }));
  if (summary.searches > 0) parts.push(t('v3Messages.activity.searches', 'Searched the web {{count}} times', { count: summary.searches }));
  if (summary.commands > 0) parts.push(t('v3Messages.activity.commands', 'Ran {{count}} commands', { count: summary.commands }));
  return parts;
}

type ActivityTone = 'ok' | 'honey' | 'bad' | 'stop';

function ActivityLine({
  tone,
  label,
  parts,
  duration,
  hint,
  expanded,
  onToggle,
}: {
  tone: ActivityTone;
  label: string;
  parts: string[];
  duration: string;
  hint?: string;
  expanded: boolean;
  onToggle?: () => void;
}) {
  const Icon = tone === 'ok' ? IconCircleCheck : tone === 'honey' ? IconClock : tone === 'bad' ? IconAlertCircle : IconPlayerStop;
  const content = (
    <>
      <span className={`v3-act-st is-${tone}`}>
        <Icon size={15} stroke={1.75} aria-hidden="true" />
        <span className="run-disclosure-title">{label}</span>
      </span>
      {parts.length > 0 && (
        <span className="v3-act-parts">{parts.map((part, index) => (
          <span key={index}>{index > 0 && ' · '}<span className="v3-nw">{part}</span></span>
        ))}</span>
      )}
      {hint && <span className="v3-act-hint">{hint}</span>}
      <span className="v3-act-tail">
        {duration && <span className="v3-time run-disclosure-duration">{duration}</span>}
        {onToggle && <IconChevronRight className="v3-act-chev" size={14} stroke={2.2} aria-hidden="true" />}
      </span>
    </>
  );
  return onToggle
    ? <button type="button" className="v3-act-line run-disclosure-header" aria-expanded={expanded} onClick={onToggle}>{content}</button>
    : <div className="v3-act-line is-static" role="status">{content}</div>;
}

function LiveLine({ text, duration, expanded, onToggle }: { text: string; duration: string; expanded: boolean; onToggle?: () => void }) {
  const content = (
    <>
      <i className="v3-dot ui-breathe" aria-hidden="true" />
      <span className="v3-live-text ui-shimmer">{text}</span>
      {duration && <span className="v3-time run-disclosure-duration">{duration}</span>}
      {onToggle && <IconChevronRight className="v3-act-chev" size={14} stroke={2.2} aria-hidden="true" />}
    </>
  );
  // With steps to look at, the line opens them in place; with none it is just a status.
  return onToggle
    ? <button type="button" className="v3-live-line is-toggle" data-testid="run-live-line" aria-expanded={expanded} onClick={onToggle}>{content}</button>
    : <div className="v3-live-line" role="status" data-testid="run-live-line">{content}</div>;
}

/** A step with no result for a long time asks the member: wait, or stop. */
function StuckCard({ what, elapsed, onWait, onStop, stepsOpen, onToggleSteps }: {
  what: string;
  elapsed: string;
  onWait: () => void;
  onStop?: () => void;
  /** The steps done so far stay reachable while the card stands in for the live line. */
  stepsOpen: boolean;
  onToggleSteps?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="v3-stuck" role="alert" data-testid="run-stuck">
      <div className="v3-stuck-head">
        <i className="v3-dot is-honey" aria-hidden="true" />
        <b>{t('v3Messages.stuck.title', 'Still {{what}}; no progress for {{elapsed}}', { what, elapsed })}</b>
      </div>
      <p className="v3-stuck-sub">{t('v3Messages.stuck.sub', 'You can keep waiting or stop here. What is already done stays.')}</p>
      <div className="v3-row">
        <button type="button" className="btn btn-secondary btn-sm" onClick={onWait}>{t('v3Messages.stuck.wait', 'Keep waiting')}</button>
        {onStop && <button type="button" className="btn btn-secondary btn-sm" onClick={onStop}>{t('v3Messages.stuck.stop', 'Stop for now')}</button>}
        {onToggleSteps && (
          <button type="button" className="btn btn-ghost btn-sm" aria-expanded={stepsOpen} onClick={onToggleSteps}>
            {t('v3Messages.stuck.steps', 'What is done so far')}
          </button>
        )}
      </div>
    </div>
  );
}

function MemoryNote({ text, agentId }: { text: string; agentId?: string | null }) {
  const { t } = useTranslation();
  return (
    <div className="v3-mem" data-testid="run-memory-note">
      <IconBookmark size={15} stroke={1.75} aria-hidden="true" />
      <span>
        {t('v3Messages.memory.saved', 'Remembered: ')}<b>{text}</b>
        {agentId && <Link to={`/agents/${agentId}/settings/rules`}>{t('v3Messages.memory.edit', 'Edit')}</Link>}
      </span>
    </div>
  );
}

/** Re-render every second while `active`, so elapsed-time rules can fire. */
function useNow(active: boolean): number {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

/** X2 r2 A: one predicate for "this row renders". Prose and commentary rows
 * that repeat the final answer, or whose display text is empty (for example a
 * bare DELIVERABLE marker), render nothing — so they are neither shown nor
 * counted. */
function stepRenders(step: RunStepSnapshot): boolean {
  if (step.kind !== 'prose' && step.kind !== 'commentary') return true;
  return !step.repeatsAnswer && Boolean(assistantReplyForDisplay(proseText(step)));
}

/** X2 r2 F: the delegated task this step reports as stopped, with the
 * candidate's ownership rank — a stopped child row owns the sentence (and
 * the authorized colleague conversation link, X3b r2), then the first
 * rewritten delegation tool row, then a cancelled runtime action receipt.
 * Started notifications never own; they only repeat the lifecycle. */
function stoppedDelegationCandidate(step: RunStepSnapshot): { task: string; rank: number } | null {
  const summary = (step.details as { memberSummary?: { kind?: string; status?: string; taskId?: string; errorClass?: string } } | null)?.memberSummary;
  if (summary?.kind === 'delegation' && summary.status === 'cancelled' && summary.taskId && summary.errorClass !== 'cancelled') {
    return { task: summary.taskId, rank: step.systemEvent?.type === 'child_session' ? 0 : 1 };
  }
  const event = step.systemEvent;
  if (!event) return null;
  if (event.type === 'child_session' && step.status === 'cancelled'
    && String(event.metadata.runtime_task_id || '')) {
    return { task: String(event.metadata.runtime_task_id), rank: 0 };
  }
  if (event.type === 'runtime_action_failed' && event.metadata.action_kind === 'a2a_delegation'
    && step.status === 'cancelled' && String(event.metadata.runtime_task_id || '')) {
    return { task: String(event.metadata.runtime_task_id), rank: 2 };
  }
  return null;
}

export default function RunDisclosureBlock(props: React.ComponentProps<typeof RunDisclosureBlockInner>) {
  if (props.timeline.statusUnknown) return null;
  return <RunDisclosureBlockInner {...props} />;
}

function RunDisclosureBlockInner({
  timeline,
  presentationKey = null,
  viewerOwnsSession = false,
  agentId = null,
  onStop,
  onContinue,
}: {
  timeline: RunTimelineSnapshot;
  presentationKey?: string | null;
  viewerOwnsSession?: boolean;
  /** The colleague the conversation is with; the remembered note links to its rules. */
  agentId?: string | null;
  /** Stops the run; offered on the stuck card. */
  onStop?: () => void;
  /** Sends the member's short "carry on" message in this conversation; a stopped run offers it as 接着做. */
  onContinue?: (message: string) => void;
}) {
  const { t } = useTranslation();
  const detail = useShowProcessDetail();
  const running = timeline.status === 'running';
  const resultsKept = timeline.status === 'done' && !timeline.answerMessageId && timeline.steps.some(isKeptResultStep);
  const runDuration = useRunDuration(timeline, presentationKey);
  const duration = resultsKept ? '' : runDuration;
  // Only a failed run opens by itself (and, with "显示详细过程" on, a running one);
  // the member's own open or close always wins, live and on reload.
  const [choice, setChoice] = React.useState<{ runId: string; open: boolean } | null>(null);
  const [snoozedUntil, setSnoozedUntil] = React.useState(0);

  // X2 r2 E: the block's run is done, but one of its delegated tasks still
  // has a colleague working for this reader. The block keeps its live line
  // with the block's typed duration — presentation only; the model status,
  // other blocks, the session status and the placeholder are untouched. (A
  // handed-off parent run is `completed`; no backend path emits
  // waiting_for_child.)
  const handoffInFlight = timeline.status === 'done' && timeline.delegationInFlight;
  const interruptedHint = t(
    'agent.chat.disclosure.interruptedHint',
    'This turn has no completion record; send a new message to continue.',
  );
  // X2 r2 F: one member stop gives one stopped row per delegated task. The
  // owner is a stopped child row (it carries the authorized colleague link,
  // X3b r2), else the first delegation tool row the terminal rewrite stopped,
  // else the first cancelled runtime action receipt. Every other row the
  // rewrite collapsed onto the same 「已停止…」 sentence folds into it.
  const stoppedDelegationOwner = new Map<string, { id: string; rank: number }>();
  const colleagueBySession = new Map<string, string>();
  for (const step of timeline.steps) {
    const metadata = step.systemEvent?.metadata;
    if (typeof metadata?.to_agent === 'string' && metadata.to_agent && typeof metadata.child_session_id === 'string') {
      colleagueBySession.set(normalizeSessionRunId(metadata.child_session_id), metadata.to_agent);
    }
    const candidate = stoppedDelegationCandidate(step);
    if (!candidate) continue;
    const existing = stoppedDelegationOwner.get(candidate.task);
    if (!existing || candidate.rank < existing.rank) stoppedDelegationOwner.set(candidate.task, { id: step.id, rank: candidate.rank });
  }
  const processedSteps = timeline.steps
    .filter((step) => getRunStepPresentation(step) !== 'external')
    .filter((step, _index, steps) => {
      const event = step.systemEvent;
      const taskId = event?.metadata.runtime_task_id;
      // Keep the stopped child row: it owns the authorized conversation link.
      if (event?.type === 'runtime_action_failed' && event.metadata.action_kind === 'a2a_delegation'
        && step.status === 'cancelled' && taskId) {
        return !steps.some(other => other.status === 'cancelled' && other.systemEvent?.type === 'child_session'
          && other.systemEvent.metadata.runtime_task_id === taskId);
      }
      if (event?.type !== 'child_session' || step.status !== 'failed' || !taskId) return true;
      // The runtime status already carries this child's exact failure sentence.
      return !steps.some(other => {
        const source = other.systemEvent;
        return other.status === 'failed' && source?.type === 'runtime_action_failed'
          && source.metadata.runtime_task_id === taskId && source.metadata.action_kind === 'a2a_delegation'
          && typeof source.metadata.target_agent_name === 'string' && typeof step.details === 'string'
          && other.details === `${source.metadata.target_agent_name} 的委派任务失败：${step.details}`;
      });
    })
    .map((step) => {
      const event = step.systemEvent;
      const sessionId = event?.metadata.child_session_id;
      const colleagueId = typeof sessionId === 'string' ? colleagueBySession.get(normalizeSessionRunId(sessionId)) : undefined;
      return presentSystemStep(event && !event.metadata.to_agent && colleagueId
        ? { ...step, systemEvent: { ...event, metadata: { ...event.metadata, to_agent: colleagueId } } } : step, t);
    })
    .filter((step) => {
      // A started notification the terminal rewrite collapsed onto the
      // stopped sentence folds into the owner row.
      const event = step.systemEvent;
      if (event?.type === 'runtime_action_started' && event.metadata.action_kind === 'a2a_delegation'
        && stoppedDelegationOwner.has(String(event.metadata.runtime_task_id || ''))) return false;
      const candidate = stoppedDelegationCandidate(step);
      if (!candidate) return true;
      const owner = stoppedDelegationOwner.get(candidate.task);
      return !owner || owner.id === step.id;
    })
    // Waiting for a colleague is not a tool still executing. Reuse X3d's
    // accessible waiting marker without changing the run's lifecycle/status.
    .map(step => step.status !== 'done' && (stepDelegationStillInProgress(step) || stepWaitingForColleague(step))
      ? { ...step, status: 'blocked' as const } : step)
    .filter(stepRenders);
  const memories = processedSteps.flatMap((step) => {
    const text = savedMemoryText(step);
    return text ? [{ id: step.id, text }] : [];
  });
  const visibleSteps = dedupeSteps(processedSteps).filter((step) => stepShownAsRow(step, detail));

  const live = running || Boolean(handoffInFlight);
  const showRows = choice && choice.runId === timeline.id ? choice.open : timeline.status === 'failed' || (live && detail);
  const toggle = () => setChoice({ runId: timeline.id, open: !showRows });
  const now = useNow(running);
  const stuckStep = running && now >= snoozedUntil
    ? visibleSteps.find((step) => step.status === 'running' && isToolStep(step)
      && step.startedAt != null && now - Date.parse(step.startedAt) >= STUCK_AFTER_MS)
    : undefined;
  const memoryNotes = memories.map((memory) => <MemoryNote key={memory.id} text={memory.text} agentId={agentId} />);
  // Runtime-authored progress notes keep their place under a folded process.
  const surfacedNotes = visibleSteps.filter((step) => step.kind === 'commentary' && getRunStepPresentation(step) === 'surface');
  const wrap = (children: React.ReactNode) => (
    <div data-testid="run-disclosure-block" data-status={timeline.status} className="v3-process">{children}</div>
  );

  if (live) {
    // The newest thing the colleague is doing; nothing yet reads as thinking.
    // A progress note that is already shown below the line is not repeated on it.
    const current = [...visibleSteps, ...processedSteps.filter((step) => isNarration(step) && !visibleSteps.includes(step))]
      .filter((step) => !surfacedNotes.includes(step))
      .filter((step) => step.status === 'running' || step.status === 'queued' || step.status === 'blocked'
        || (isNarration(step) && Boolean(narrationLine(step))))
      .sort((a, b) => Date.parse(a.startedAt || '') - Date.parse(b.startedAt || '') || 0)
      .pop();
    const text = timeline.phase === 'queued' ? t('agent.aware.workQueued', 'Queued')
      : handoffInFlight ? t('agent.chat.disclosure.colleagueWorking', 'The colleague is working. The result will return here.')
      : current ? liveStepText(current, t) : t('v3Messages.live.thinking', 'Thinking…');
    return wrap(
      <>
        {stuckStep ? (
          <StuckCard
            what={stepWhat(stuckStep, t)}
            elapsed={formatDuration(now - Date.parse(stuckStep.startedAt as string))}
            onWait={() => setSnoozedUntil(Date.now() + STUCK_AFTER_MS)}
            onStop={onStop}
            stepsOpen={showRows}
            onToggleSteps={visibleSteps.length > 1 ? toggle : undefined}
          />
        ) : <LiveLine text={text} duration={duration} expanded={showRows} onToggle={visibleSteps.length > 0 ? toggle : undefined} />}
        {showRows && <ProcessSteps steps={visibleSteps} detail={detail} viewerOwnsSession={viewerOwnsSession} />}
        {memoryNotes}
        {!showRows && surfacedNotes.map((step) => <RunProse key={step.id} step={step} />)}
      </>,
    );
  }

  const parts = activityParts(timeline.summary, t);
  // A finished run lists what was done, grouped; the colleague's words between calls are not steps.
  // "显示详细过程" keeps every row, as the engineer's view.
  const grouped = !detail;
  const listSteps = grouped ? visibleSteps.filter((step) => !isNarrationStep(step)) : visibleSteps;
  const hasRows = listSteps.length > 0;
  // A finished run with nothing to open or summarize adds no empty "done" line.
  if (timeline.status === 'idle') return null;
  if (timeline.status === 'done' && !hasRows && parts.length === 0 && !resultsKept) {
    return memoryNotes.length > 0 || surfacedNotes.length > 0
      ? wrap(<>{memoryNotes}{surfacedNotes.map((step) => <RunProse key={step.id} step={step} />)}</>) : null;
  }
  const tone: ActivityTone = timeline.status === 'failed' || timeline.status === 'interrupted' ? 'bad'
    : timeline.status === 'blocked' ? 'honey'
    : timeline.status === 'cancelled' ? 'stop' : 'ok';
  const label = resultsKept ? t('agent.chat.disclosure.system.resultsAvailable', 'Task results received')
    : tone === 'ok' ? t('v3Messages.activity.done', 'Done')
    : tone === 'honey' ? t('v3Messages.activity.waiting', 'Waiting for you')
    : tone === 'stop' ? t('v3Messages.activity.stopped', 'Stopped')
    : t('v3Messages.activity.notDone', 'Not finished');

  // A stop is not a failure: say where it got to (the folded steps), what it kept, and how to go on.
  const stopped = tone === 'stop';
  const keptFiles = stopped ? keptFileNames(visibleSteps) : [];
  const stopNote = keptFiles.length > 0 ? t('v3Messages.stop.kept', 'Kept: {{names}}', { names: joinNames(keptFiles, t) })
    : stopped && !visibleSteps.some((step) => step.status === 'done' && !isNarration(step))
      ? t('v3Messages.stop.nothingDone', 'Nothing was finished before it stopped.') : '';

  return wrap(
    <>
      <ActivityLine
        tone={tone}
        label={label}
        parts={parts}
        duration={duration}
        hint={timeline.status === 'interrupted' ? interruptedHint : undefined}
        expanded={showRows}
        onToggle={hasRows ? toggle : undefined}
      />
      {showRows && <ProcessSteps steps={listSteps} detail={detail} resultPreview={resultsKept} viewerOwnsSession={viewerOwnsSession} grouped={grouped} />}
      {stopped && (stopNote || onContinue) && (
        <div className="v3-stop" data-testid="run-stop-footer">
          {stopNote && <p className="v3-stop-note">{stopNote}</p>}
          {onContinue && (
            <button type="button" className="btn btn-secondary btn-sm" data-testid="run-stop-continue"
              onClick={() => onContinue(t('v3Messages.stop.continueMessage', 'Please carry on from where you stopped.'))}>
              {t('v3Messages.stop.continue', 'Carry on')}
            </button>
          )}
        </div>
      )}
      {memoryNotes}
      {!showRows && surfacedNotes.map((step) => <RunProse key={step.id} step={step} />)}
    </>,
  );
}
