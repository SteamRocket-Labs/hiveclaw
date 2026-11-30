import { runtimeStatusKey, runtimeStatusLabel, userFacingRuntimeStatus } from './runtimeStatus';
export { runtimeStatusKey, runtimeStatusLabel, userFacingRuntimeStatus } from './runtimeStatus';
import React from 'react';
import { useTranslation } from 'react-i18next';
import { IconAlertTriangle, IconChevronLeft, IconChevronRight, IconFileText, IconLoader, IconX } from '@tabler/icons-react';
import { useAuthStore } from '../../stores';
import { isAdministratorRole } from '../../roles';
import { assistantNameForDisplay } from '../assistant/assistantScope';
import { canOpenWorkBrowser } from '../session-workbench/workBrowserState';

import { compactDuration, SessionGoalPanel } from '../session-workbench/SessionGoalPanel';
import { PastedCredentialText } from '../session-workbench/PastedCredentialNotice';
import {
  SessionAgentTeamCloseControl,
  SessionAgentTeamMemberControls,
} from '../session-workbench/SessionAgentTeamControls';
import {
  buildSessionRightPanelModel,
  buildWorkflowRunWindowModel,
  type RuntimeConsoleSegmentKey,
  type RuntimeConsoleWaiterModel,
  type RuntimeSectionItemModel,
  type SessionWorkbenchStatus,
  type WorkflowRunActionModel,
  type WorkspaceDocumentGroupModel,
  type WorkspaceDocumentModel,
} from '../session-workbench/timelineModel';
import type { ThreadItem } from '../../api/domains/threadItems.generated';
import type { SessionWorkbench } from '../../api/domains/ccParity';
import type { SessionDecisionTrace } from '../../api/domains/chat';
import type { AgentChatMessage, ChatArtifactPart } from './chatRuntime';
import { agentChatMessageRunId } from './chatRuntime';
import { artifactContributorLabel, formatArtifactSize } from './ArtifactSurface';
import { SessionDecisionHistory } from './SessionDecisionHistory';
import type { ArtifactContinuationContext } from './ArtifactContinuation';

const WorkBrowser = React.lazy(() => import('../session-workbench/WorkBrowser'));

const ThreadItemInspector = React.lazy(() => import('../session-workbench/ThreadItemInspector').then((module) => ({
  default: module.ThreadItemInspector,
})));

function isUuidLike(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export type RuntimeRecord = Record<string, unknown>;

export function isRuntimeRecord(value: unknown): value is RuntimeRecord {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

/** The waiting items that need this member: what the rail lists, and what the conversation lists while the rail is off. */
export function memberWaitersOf(
  waiters: RuntimeConsoleWaiterModel[],
  messages: AgentChatMessage[],
  browserUserId: string | null | undefined,
): RuntimeConsoleWaiterModel[] {
  const pendingApprovalRuns = new Set(messages.filter(message => message.eventStatus === 'session_permission_required'
    && message.sessionPermissionRequest && message.sessionPermissionRequest.requested_by_user_id === browserUserId)
    .map(message => message.sessionPermissionRequest!.runtime_task_id || agentChatMessageRunId(message)));
  return waiters.map(waiter => pendingApprovalRuns.has(waiter.id)
    ? { ...waiter, status: 'awaiting_approval' } : waiter).filter(waiter => runtimeStatusKey(waiter.status) === 'waiting'
    && (waiter.userBlocker || ['awaiting_approval', 'approval_required'].includes(waiter.status)));
}

export function sessionMetadata(session: any): Record<string, unknown> {
  const metadata = session?.transcript_metadata_json ?? session?.metadata_json ?? session?.metadata;
  return isRuntimeRecord(metadata) ? metadata : {};
}

export function isTeamMemberSession(session: any): boolean {
  if (!session) return false;
  const metadata = sessionMetadata(session);
  return (
    stringValue(session.session_kind).toLowerCase() === 'team_member'
    || stringValue(session.runtime_source).toLowerCase() === 'team_member'
    || stringValue(session.source_channel).toLowerCase() === 'agent_team'
    || Boolean(metadata.team_id && metadata.member_name)
  );
}

export function teamMemberSessionLabel(session: any): string {
  const metadata = sessionMetadata(session);
  return (
    stringValue(metadata.member_name)
    || stringValue(session.member_name)
    || stringValue(session.title).split('/').pop()?.trim()
    || stringValue(session.id)
  );
}

export function teamMemberRoleLabel(session: any): string {
  const metadata = sessionMetadata(session);
  return stringValue(metadata.member_role || session.member_role);
}

export function stringValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value);
}

export function formatElapsedSeconds(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes}m ${String(seconds).padStart(2, '0')}s` : `${seconds}s`;
}

/** §3 seam 2: the activeTail working-state line — phase label + live stopwatch. */
export function ActiveTailStatusLine({
  phase,
  detail,
  startedAt,
}: {
  phase: string;
  detail?: string | null;
  startedAt?: string | null;
}) {
  const { t } = useTranslation();
  const anchorRef = React.useRef<number | null>(null);
  if (anchorRef.current === null) {
    const parsed = startedAt ? Date.parse(startedAt) : NaN;
    anchorRef.current = Number.isFinite(parsed) ? parsed : Date.now();
  }
  const [nowTick, setNowTick] = React.useState<number>(() => Date.now());
  React.useEffect(() => {
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  if (phase === 'idle') return null;
  const elapsedSeconds = Math.max(0, Math.floor((nowTick - (anchorRef.current ?? nowTick)) / 1000));
  return (
    <div className="session-tui-active-tail" data-testid="active-tail-status" data-phase={phase}>
      <span className="session-tui-active-tail-dot" />
      <span className="session-tui-shimmer">{runtimeStatusLabel(phase, t)}</span>
      {detail ? <span className="session-tui-active-tail-detail">{detail}</span> : null}
      <span className="session-tui-active-tail-elapsed">{formatElapsedSeconds(elapsedSeconds)}</span>
    </div>
  );
}

export const LINKED_HIGHLIGHT_CLASS = 'is-linked-highlight';

/** §3 seam 4: middle-stream <-> right-panel linking is pure DOM decoration —
 * zero React re-renders on hover (the remount-storm lesson). */
export function setRuntimeLinkHighlight(runtimeId: string | null | undefined, active: boolean): void {
  if (!runtimeId || typeof document === 'undefined') return;
  document
    .querySelectorAll(`[data-runtime-link-id="${CSS.escape(String(runtimeId))}"]`)
    .forEach((element) => element.classList.toggle(LINKED_HIGHLIGHT_CLASS, active));
}

export function scrollToRuntimeLinkMarker(runtimeId: string | null | undefined): void {
  if (!runtimeId || typeof document === 'undefined') return;
  const marker = document.querySelector(
    `.session-tui-render-cell[data-runtime-link-id="${CSS.escape(String(runtimeId))}"]`,
  );
  marker?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function runtimeCountLabel(count: number | null, label: string | null, language: string): string | null {
  // Use the recorded count, not the rounded K/M presentation, in Chinese copy.
  return language.startsWith('zh') && count !== null ? count.toLocaleString(language) : label;
}

function runtimeElapsedLabel(metrics: RuntimeSectionItemModel['metrics'], t: RuntimeStatusTranslator | undefined, language: string): string | null {
  return t && language.startsWith('zh') && metrics.elapsedSeconds !== null
    ? compactDuration(metrics.elapsedSeconds, t) : metrics.elapsedLabel;
}

export function runtimeMetricSummary(item: RuntimeSectionItemModel, t?: RuntimeStatusTranslator, language = 'en'): string {
  const tokenLabel = runtimeCountLabel(item.metrics.tokenCount, item.metrics.tokenLabel, language);
  const toolUseLabel = runtimeCountLabel(item.metrics.toolUseCount, item.metrics.toolUseLabel, language);
  return [
    runtimeElapsedLabel(item.metrics, t, language),
    tokenLabel ? t
      ? t('sessionWorkbench.rightPanel.tokenUsage', '{{value}} tokens', { value: tokenLabel })
      : `${tokenLabel} tokens` : null,
    toolUseLabel ? t
      ? t('sessionWorkbench.rightPanel.toolUses', '{{value}} tools', { value: toolUseLabel })
      : `${toolUseLabel} tools` : null,
  ].filter(Boolean).join(' · ');
}

const DURABLE_RUNTIME_RESULT_RECEIPT = /^Durable result committed: ref=runtime-result:\/\/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/[0-9a-f]{64} sha256=[0-9a-f]{64} bytes=\d+\.$/i;

export function runtimeItemDisplayMeta(
  item: RuntimeSectionItemModel,
  resultDeliveredLabel = 'Result delivered',
  t?: RuntimeStatusTranslator,
  language = 'en',
): string {
  const metadata = isRuntimeRecord(item.raw.metadata) ? item.raw.metadata : {};
  const role = stringValue(
    item.raw.member_role
      || item.raw.memberRole
      || item.raw.role
      || metadata.member_role
      || metadata.memberRole,
  ).trim();
  const summary = stringValue(item.summary).trim();
  const userFacingSummary = DURABLE_RUNTIME_RESULT_RECEIPT.test(summary)
    ? resultDeliveredLabel
    : summary;
  return [role, userFacingSummary, runtimeMetricSummary(item, t, language)].filter(Boolean).join(' · ');
}

export function runtimeItemDisplayStatus(item: RuntimeSectionItemModel, t?: RuntimeStatusTranslator): string {
  const metadata = isRuntimeRecord(item.raw.metadata) ? item.raw.metadata : {};
  const status = stringValue(item.status || item.state || 'unknown').trim() || 'unknown';
  const closeStatus = item.runtimeKind === 'agent_team'
    ? stringValue(item.raw.close_status || item.raw.closeStatus).trim().toLowerCase()
    : '';
  // The close outcome is a machine code, not synthesized prose: pass 'failed'
  // so the exact status vocabulary maps it; the close context stays in the
  // operator detail payload.
  const outcome = closeStatus === 'failed' ? 'failed' : stringValue(
    item.raw.last_turn_status
    || item.raw.lastTurnStatus
    || metadata.last_turn_status
    || metadata.lastTurnStatus,
  ).trim();
  const format = (value: string) => (t ? runtimeStatusLabel(value, t) : userFacingRuntimeStatus(value));
  const safeStatus = format(status);
  const safeOutcome = outcome ? format(outcome) : '';
  return closeStatus === 'failed' || status === 'idle' || status === 'ready' ? safeOutcome || safeStatus : safeStatus;
}

export function subagentWorkerRecoveryModel(worker: RuntimeSectionItemModel): {
  canRequestNewWorker: boolean;
  requiresPlatformAdmin: boolean;
} {
  const status = String(worker.status || worker.state || '').trim().toLowerCase();
  const decision = isRuntimeRecord(worker.raw.subagent_decision_entry)
    ? worker.raw.subagent_decision_entry
    : {};
  const requiredUserAction = stringValue(decision.required_user_action).trim().toLowerCase();
  const requiresPlatformAdmin = status === 'needs_reconciliation'
    || worker.userBlocker?.kind === 'runtime_reconciliation'
    || requiredUserAction === 'approve_reconciliation_retry';
  return {
    canRequestNewWorker: !requiresPlatformAdmin && status === 'failed',
    requiresPlatformAdmin,
  };
}

export function runtimeItemDisplayLabel(item: RuntimeSectionItemModel, fallback: string): string {
  const label = stringValue(item.label).trim();
  const metadata = isRuntimeRecord(item.raw.metadata) ? item.raw.metadata : {};
  const hasChosenName = ['subagent_name', 'workflow_name', 'child_agent_name', 'task_name', 'name'].some(key =>
    [metadata[key], item.raw[key]].some(value => typeof value === 'string' && value.trim()));
  // An authored name wins even when it happens to equal the machine type.
  if (!label || label === item.id || isUuidLike(label)
    || (!hasChosenName && (label === item.runtimeKind || label === stringValue(item.raw.task_type)))) return fallback;
  return label;
}

export type RuntimeStatusTranslator = ReturnType<typeof useTranslation>['t'];

export function SessionRuntimePanel({
  messages,
  sessionWorkbench,
  activeSession,
  agent,
  activeRunStatus,
  activeRunId,
  presentationStatus,
  presentationPhase,
  collapsed = false,
  onToggleCollapsed,
  onOpenDocument,
  onSelectSession,
  onSelectWorkflowRun,
  selectedThreadItem,
  onClearSelectedThreadItem,
  agentId,
  sessionId,
  readOnly = false,
  onGoalChanged,
  onTeamChanged,
  onRetrySubagent,
  sessionDecisions = [],
  onDecisionFeedback,
  browserContinuation,
}: {
  messages: AgentChatMessage[];
  sessionWorkbench: SessionWorkbench | null;
  activeSession?: Record<string, unknown> | null;
  agent?: Record<string, unknown> | null;
  activeRunStatus?: string | null;
  activeRunId?: string | null;
  presentationStatus?: SessionWorkbenchStatus | null;
  presentationPhase?: string;
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  onOpenDocument?: (artifact: ChatArtifactPart) => void | Promise<unknown>;
  onSelectSession?: (sessionId: string) => void | Promise<unknown>;
  onSelectWorkflowRun?: (workflow: RuntimeSectionItemModel) => void | Promise<unknown>;
  selectedThreadItem?: ThreadItem | null;
  onClearSelectedThreadItem?: () => void;
  agentId?: string;
  sessionId?: string;
  readOnly?: boolean;
  browserContinuation?: ArtifactContinuationContext;
  onGoalChanged?: () => void | Promise<unknown>;
  onTeamChanged?: () => void | Promise<unknown>;
  onRetrySubagent?: (worker: RuntimeSectionItemModel) => void | Promise<unknown>;
  sessionDecisions?: SessionDecisionTrace[];
  onDecisionFeedback?: (
    decision: SessionDecisionTrace,
    label: 'useful' | 'misleading',
  ) => void | Promise<unknown>;
}) {
  const browserUserId = useAuthStore((state) => state.user?.id);
  const isAdmin = useAuthStore((state) => isAdministratorRole(state.user?.role));
  const RUNTIME_PANEL_WIDTH_KEY = 'hive.sessionRuntimePanel.width';
  const [panelWidth, setPanelWidth] = React.useState<number | null>(() => {
    try {
      const stored = window.localStorage.getItem(RUNTIME_PANEL_WIDTH_KEY);
      const parsed = stored ? Number.parseInt(stored, 10) : NaN;
      return Number.isFinite(parsed) ? Math.min(560, Math.max(360, parsed)) : null;
    } catch {
      return null;
    }
  });
  const [resizeDragging, setResizeDragging] = React.useState(false);
  const startPanelResize = React.useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = (event.currentTarget.parentElement as HTMLElement | null)?.getBoundingClientRect().width ?? 360;
    setResizeDragging(true);
    const onMove = (move: MouseEvent) => {
      const next = Math.min(560, Math.max(360, Math.round(startWidth + (startX - move.clientX))));
      setPanelWidth(next);
    };
    const onUp = (up: MouseEvent) => {
      const finalWidth = Math.min(560, Math.max(360, Math.round(startWidth + (startX - up.clientX))));
      setPanelWidth(finalWidth);
      try {
        window.localStorage.setItem(RUNTIME_PANEL_WIDTH_KEY, String(finalWidth));
      } catch {
        // persistence is best-effort
      }
      setResizeDragging(false);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, []);

  const { t, i18n } = useTranslation();
  const language = i18n?.language || 'en';
  const rightPanel = buildSessionRightPanelModel({
    messages,
    sessionWorkbench: sessionWorkbench as Record<string, unknown> | null,
    activeSession,
    activeRunStatus,
    activeRunId,
    presentationStatus,
  });
  const docs = rightPanel.workspaceDocuments;
  const currentSessionDocumentCount = docs.currentSession.items.length;
  const runtimeConsole = rightPanel.runtimeConsole;
  const memberWaiters = memberWaitersOf(runtimeConsole.waiters, messages, browserUserId);
  const [showAllCurrentDocuments, setShowAllCurrentDocuments] = React.useState(false);
  const [runtimeSegmentOverride, setRuntimeSegmentOverride] = React.useState<RuntimeConsoleSegmentKey | null>(null);
  const selectedRuntimeSegment: RuntimeConsoleSegmentKey = runtimeSegmentOverride && runtimeConsole.segments.some((segment) => segment.key === runtimeSegmentOverride)
    ? runtimeSegmentOverride
    : runtimeConsole.defaultSegment;
  const runStatusCount = runtimeConsole.summary.runningCount > 0
    ? t('sessionWorkbench.rightPanel.runningCount', '{{count}} running', { count: runtimeConsole.summary.runningCount })
    : t('sessionWorkbench.rightPanel.totalCount', '{{count}} total', { count: runtimeConsole.summary.totalCount });
  const consoleIsEmpty = runtimeConsole.summary.totalCount === 0 && runtimeConsole.waiters.length === 0;
  const runtimeWaiterTestId = (waiter: RuntimeConsoleWaiterModel): string => (
    `session-runtime-waiter-${waiter.id.replace(/[^a-zA-Z0-9_-]/g, '-')}`
  );

  const renderRuntimeItem = (item: RuntimeSectionItemModel, fallback: string) => {
    const sessionId = item.childSessionId;
    const clickable = Boolean(item.enterable && sessionId && onSelectSession);
    const meta = runtimeItemDisplayMeta(
      item,
      t('sessionWorkbench.rightPanel.resultDelivered', 'Result delivered'),
      t, language,
    );
    const content = (
      <>
        <span className="session-runtime-row-main">
          <span className="session-runtime-row-title"><PastedCredentialText content={runtimeItemDisplayLabel(item, fallback)} /></span>
          <span className="session-runtime-row-meta">{meta || t('sessionWorkbench.rightPanel.noAdditionalDetails', 'No additional details')}</span>
        </span>
        <span className="session-runtime-status">{runtimeItemDisplayStatus(item, t)}</span>
      </>
    );
    const linkId = item.childSessionId || item.id;
    const linkProps = {
      'data-runtime-link-id': linkId,
      onMouseEnter: () => setRuntimeLinkHighlight(linkId, true),
      onMouseLeave: () => setRuntimeLinkHighlight(linkId, false),
    } as const;
    return clickable ? (
      <button
        key={item.id}
        type="button"
        className="session-runtime-row session-runtime-row-button"
        onClick={() => sessionId && onSelectSession?.(sessionId)}
        {...linkProps}
      >
        {content}
      </button>
    ) : (
      <div
        key={item.id}
        className="session-runtime-row"
        {...linkProps}
        onClick={() => scrollToRuntimeLinkMarker(linkId)}
      >
        {content}
      </div>
    );
  };

  const renderRuntimeWaiter = (waiter: RuntimeConsoleWaiterModel) => {
    const sessionId = waiter.childSessionId;
    const clickable = Boolean(waiter.enterable && sessionId && onSelectSession);
    const segmentLabel = t(`sessionWorkbench.rightPanel.runtimeSegments.${waiter.segment}`, waiter.segment);
    const blocker = waiter.userBlocker;
    const title = blocker?.title || (isAdmin ? waiter.label : t('sessionWorkbench.rightPanel.waiters', 'Waiting items'));
    const status = runtimeStatusLabel(waiter.status || 'waiting', t);
    const meta = blocker
      ? [blocker.reason, blocker.nextAction].filter(Boolean).join(' ')
      : [waiter.summary, isAdmin ? segmentLabel : null].filter(Boolean).join(' · ');
    const content = (
      <>
        <span className="session-runtime-row-main">
          <span className="session-runtime-row-title">{title}</span>
          <span className="session-runtime-row-meta">{meta || (isAdmin ? waiter.label : '')}</span>
        </span>
        {(isAdmin || title !== status) && <span className="session-runtime-status">{status}</span>}
      </>
    );
    return clickable ? (
      <button
        key={`${waiter.segment}:${waiter.id}`}
        type="button"
        data-testid={runtimeWaiterTestId(waiter)}
        data-runtime-waiter-segment={waiter.segment}
        className="session-runtime-row session-runtime-row-button"
        title={t('sessionWorkbench.rightPanel.waiterOpenTitle', 'Open waiting session')}
        onClick={() => sessionId && onSelectSession?.(sessionId)}
      >
        {content}
      </button>
    ) : (
      <div
        key={`${waiter.segment}:${waiter.id}`}
        data-testid={runtimeWaiterTestId(waiter)}
        data-runtime-waiter-segment={waiter.segment}
        className="session-runtime-row"
      >
        {content}
      </div>
    );
  };

  const renderWorkflowRoot = (workflow: RuntimeSectionItemModel, fallback: string) => {
    const meta = runtimeItemDisplayMeta(
      workflow,
      t('sessionWorkbench.rightPanel.resultDelivered', 'Result delivered'),
      t, language,
    );
    const content = (
      <>
        <span className="session-runtime-row-main">
          <span className="session-runtime-row-title">{runtimeItemDisplayLabel(workflow, fallback)}</span>
          <span className="session-runtime-row-meta">{meta}</span>
        </span>
        <span className="session-runtime-status">{runtimeItemDisplayStatus(workflow, t)}</span>
      </>
    );
    return onSelectWorkflowRun ? (
      <button
        key={`${workflow.id}:root`}
        type="button"
        data-testid="session-runtime-workflow-open"
        data-runtime-action="open-workflow-run"
        className="session-runtime-row session-runtime-row-button"
        onClick={() => onSelectWorkflowRun(workflow)}
      >
        {content}
      </button>
    ) : (
      <div key={`${workflow.id}:root`} className="session-runtime-row">
        {content}
      </div>
    );
  };

  const renderTeamMemberItem = (
    team: RuntimeSectionItemModel,
    member: RuntimeSectionItemModel,
    fallback: string,
  ) => {
    const sessionId = member.childSessionId;
    const meta = runtimeItemDisplayMeta(
      member,
      t('sessionWorkbench.rightPanel.resultDelivered', 'Result delivered'),
      t, language,
    );
    return (
      <div key={member.id || fallback} className="session-runtime-row" data-testid="session-agent-team-member-row">
        <span className="session-runtime-row-main">
          <span className="session-runtime-row-title">{runtimeItemDisplayLabel(member, fallback)}</span>
          <span className="session-runtime-row-meta">{meta}</span>
        </span>
        <span className="session-runtime-status">{runtimeItemDisplayStatus(member, t)}</span>
        {agentId ? (
          <SessionAgentTeamMemberControls
            agentId={agentId}
            teamId={team.id}
            teamStatus={team.status}
            member={member}
            onEnter={sessionId && onSelectSession ? () => onSelectSession(sessionId) : undefined}
            onChanged={readOnly ? undefined : onTeamChanged}
            readOnly={readOnly}
          />
        ) : null}
      </div>
    );
  };

  const renderSubagentWorkerItem = (worker: RuntimeSectionItemModel, fallback: string) => {
    const sessionId = worker.childSessionId;
    const canInspect = Boolean(sessionId && onSelectSession);
    const meta = runtimeItemDisplayMeta(
      worker,
      t('sessionWorkbench.rightPanel.resultDelivered', 'Result delivered'),
      t, language,
    );
    const recovery = subagentWorkerRecoveryModel(worker);
    const workerAction = (
      action: 'inspect' | 'retry',
      label: string,
      disabled: boolean,
      title: string,
      onClick?: () => void,
    ) => (
      <button
        key={action}
        type="button"
        data-runtime-action={`subagent-worker-${action}`}
        className="session-runtime-action-button"
        disabled={disabled}
        title={title}
        onClick={onClick}
      >
        {label}
      </button>
    );
    return (
      <div key={worker.id || fallback} className="session-runtime-row" data-testid="session-subagent-worker-row">
        <span className="session-runtime-row-main">
          <span className="session-runtime-row-title">{runtimeItemDisplayLabel(worker, fallback)}</span>
          <span className="session-runtime-row-meta">{meta}</span>
        </span>
        <span className="session-runtime-status">{runtimeItemDisplayStatus(worker, t)}</span>
        <span className="session-runtime-actions" data-testid="session-subagent-worker-actions">
          {workerAction(
            'inspect',
            t('sessionWorkbench.rightPanel.workerInspect', 'Inspect'),
            !canInspect,
            canInspect
              ? t('sessionWorkbench.rightPanel.workerInspectTitle', 'Inspect worker session')
              : t('sessionWorkbench.rightPanel.workerInspectDisabled', 'No worker session is available'),
            canInspect && sessionId ? () => onSelectSession?.(sessionId) : undefined,
          )}
          {!readOnly && recovery.canRequestNewWorker && onRetrySubagent
            ? workerAction(
                'retry',
                t('sessionWorkbench.rightPanel.workerRetry', 'Retry with new worker'),
                false,
                t(
                  'sessionWorkbench.rightPanel.workerRetryTitle',
                  'Ask the main Agent to inspect the failure and create a new one-shot worker if safe',
                ),
                () => void onRetrySubagent(worker),
              )
            : null}
        </span>
      </div>
    );
  };

  const renderWorkflowSegment = () => (
    <div data-testid="session-runtime-segment-body-workflow" className="session-runtime-segment-body" role="tabpanel">
      {runtimeConsole.workflow.items.length === 0 ? (
        <div className="session-runtime-empty">{t('sessionWorkbench.rightPanel.noWorkflows', 'No active workflows.')}</div>
      ) : (
        runtimeConsole.workflow.items.map((workflow, index) => (
          <div key={workflow.id} className="session-runtime-team">
            {renderWorkflowRoot(workflow, `${t('sessionWorkbench.rightPanel.workflowRuns', 'Workflow runs')}-${index + 1}`)}
            {workflow.steps.map((step, stepIndex) => renderRuntimeItem(step, `${t('sessionWorkbench.threadItem.field.step', 'Step')}-${stepIndex + 1}`))}
            {workflow.leafCalls.map((leafCall, leafIndex) => renderRuntimeItem(leafCall, `${t('sessionWorkbench.rightPanel.tools', 'Tools')}-${leafIndex + 1}`))}
          </div>
        ))
      )}
    </div>
  );

  const renderTeamSegment = () => (
    <div data-testid="session-runtime-segment-body-team" className="session-runtime-segment-body" role="tabpanel">
      {runtimeConsole.team.items.length === 0 ? (
        <div className="session-runtime-empty">{t('sessionWorkbench.rightPanel.noAgentTeams', 'No Agent Team containers in this session.')}</div>
      ) : (
        runtimeConsole.team.items.map((team) => (
          <div key={team.id} className="session-runtime-team">
            <div className="session-runtime-team-header">
              <span>{runtimeItemDisplayLabel(team, t('sessionWorkbench.rightPanel.agentTeam', 'Agent Team'))}</span>
              <span className="session-agent-team-close-control">
                <small>{runtimeItemDisplayStatus(team, t)}</small>
                {agentId && !readOnly ? (
                  <SessionAgentTeamCloseControl agentId={agentId} team={team} onChanged={onTeamChanged} />
                ) : null}
              </span>
            </div>
            {team.members.length === 0 ? (
              <div className="session-runtime-empty">
                {t('sessionWorkbench.rightPanel.noTeamMembers', 'No team members have started yet.')}
              </div>
            ) : (
              team.members.map((member, index) => renderTeamMemberItem(team, member, `${t('sessionWorkbench.threadItem.field.agent', 'Digital employee')}-${index + 1}`))
            )}
          </div>
        ))
      )}
    </div>
  );

  const renderA2ASegment = () => (
    <div data-testid="session-runtime-segment-body-a2a" className="session-runtime-segment-body" role="tabpanel">
      {runtimeConsole.peerA2A.items.length === 0 ? (
        <div className="session-runtime-empty">
          {t('sessionWorkbench.rightPanel.noPeerA2A', 'No peer digital-employee delegations in this session.')}
        </div>
      ) : (
        runtimeConsole.peerA2A.items.map((delegation, index) => renderRuntimeItem(delegation, `${t('sessionWorkbench.rightPanel.runtimeSegments.a2a', 'Delegation')}-${index + 1}`))
      )}
    </div>
  );

  const renderWorkersSegment = () => (
    <div data-testid="session-runtime-segment-body-workers" className="session-runtime-segment-body" role="tabpanel">
      {runtimeConsole.workers.items.length === 0 ? (
        <div className="session-runtime-empty">{t('sessionWorkbench.rightPanel.noSubagents', 'No one-shot Sub-agent workers in this session.')}</div>
      ) : (
        runtimeConsole.workers.items.map((worker, index) => renderSubagentWorkerItem(worker, `${t('sessionWorkbench.rightPanel.subagents', 'Assistants')}-${index + 1}`))
      )}
    </div>
  );

  const renderActivityBucket = (
    testId: string,
    title: string,
    items: RuntimeSectionItemModel[],
    empty: string,
  ) => {
    return (
      <div data-testid={testId} className="session-runtime-activity-bucket">
        <div className="session-runtime-card-title">{title}</div>
        {items.length === 0 ? (
          <div className="session-runtime-empty">{empty}</div>
        ) : (
          items.map((item, index) => renderRuntimeItem(item, `${title}-${index + 1}`))
        )}
      </div>
    );
  };

  const renderActivitySegment = () => (
    <div data-testid="session-runtime-segment-body-activity" className="session-runtime-segment-body" role="tabpanel">
      {renderActivityBucket(
        'session-runtime-activity-background',
        t('sessionWorkbench.rightPanel.backgroundAgents', 'Background agents'),
        runtimeConsole.activity.background,
        t('sessionWorkbench.rightPanel.noBackgroundAgents', 'No background agents running.'),
      )}
      {renderActivityBucket(
        'session-runtime-activity-notifications',
        t('sessionWorkbench.rightPanel.notifications', 'Notifications'),
        runtimeConsole.activity.notifications,
        t('sessionWorkbench.rightPanel.noCompletionWakes', 'No completion notifications.'),
      )}
      {renderActivityBucket(
        'session-runtime-activity-runs',
        t('sessionWorkbench.rightPanel.runs', 'Runs'),
        runtimeConsole.activity.runs,
        t('sessionWorkbench.rightPanel.noRuns', 'No runtime runs recorded.'),
      )}
    </div>
  );

  const renderRuntimeConsoleBody = () => {
    if (selectedRuntimeSegment === 'team') return renderTeamSegment();
    if (selectedRuntimeSegment === 'a2a') return renderA2ASegment();
    if (selectedRuntimeSegment === 'workers') return renderWorkersSegment();
    if (selectedRuntimeSegment === 'workflow') return renderWorkflowSegment();
    return renderActivitySegment();
  };

  const renderDocumentRow = (doc: WorkspaceDocumentModel) => {
    const contributor = artifactContributorLabel(doc.artifact, agent);
    const contributorLabel = assistantNameForDisplay(contributor, t('assistant.title', 'My Assistant'));
    return (
      <button
        key={doc.key}
        type="button"
        className="session-runtime-doc-row"
        onClick={() => onOpenDocument?.(doc.artifact)}
      >
        <IconFileText size={15} />
        <span>
          <strong>{doc.name}</strong>
          <small>{[doc.previewKind, isAdmin ? doc.status : null, formatArtifactSize(doc.size)].filter(Boolean).join(' · ')}</small>
          {contributorLabel ? (
            <em className="session-runtime-doc-author">
              {t('sessionWorkbench.rightPanel.documentAuthor', 'By {{name}}', { name: contributorLabel })}
            </em>
          ) : null}
        </span>
      </button>
    );
  };

  const renderDocumentGroup = (group: WorkspaceDocumentGroupModel, testId: string) => {
    if (group.items.length === 0) return null;
    const title = t(`sessionWorkbench.rightPanel.documentGroups.${group.key}`, group.title);
    const currentDocumentVisibleLimit = 5;
    const shouldLimitCurrentGroup = group.key === 'currentSession' && !showAllCurrentDocuments;
    const visibleItems = shouldLimitCurrentGroup ? group.items.slice(0, currentDocumentVisibleLimit) : group.items;
    const hiddenCount = group.items.length - visibleItems.length;
    const body = (
      <div className="session-runtime-list">
        {visibleItems.map(renderDocumentRow)}
        {hiddenCount > 0 ? (
          <button
            type="button"
            className="session-runtime-view-all"
            onClick={() => setShowAllCurrentDocuments(true)}
          >
            {t('sessionWorkbench.rightPanel.viewAllCurrentArtifacts', 'View all {{count}} current artifacts', { count: group.items.length })}
          </button>
        ) : null}
      </div>
    );
    if (group.collapsedByDefault) {
      return (
        <details key={group.key} data-testid={testId} className="session-runtime-doc-group">
          <summary>
            <span>{title}</span>
            <strong>{group.items.length}</strong>
          </summary>
          {body}
        </details>
      );
    }
    return (
      <div key={group.key} data-testid={testId} className="session-runtime-doc-group is-open">
        <div className="session-runtime-doc-group-title">
          <span>{title}</span>
          <strong>{group.items.length}</strong>
        </div>
        {body}
      </div>
    );
  };

  const sessionWindow = rightPanel.sessionWindow;

  if (collapsed) {
    const attentionCount = isAdmin ? runtimeConsole.summary.waitingCount + runtimeConsole.summary.blockedCount : memberWaiters.length;
    const runningCount = runtimeConsole.summary.runningCount;
    return (
      <aside data-testid="session-runtime-panel" className="session-runtime-panel is-collapsed">
        <button
          type="button"
          data-testid="session-runtime-collapse-toggle"
          className="session-runtime-collapse-toggle"
          aria-label={t('sessionWorkbench.rightPanel.expandRuntime', 'Expand runtime panel')}
          title={t('sessionWorkbench.rightPanel.expandRuntime', 'Expand runtime panel')}
          onClick={onToggleCollapsed}
        >
          <IconChevronLeft size={15} stroke={1.8} />
        </button>
        {currentSessionDocumentCount > 0 ? (
          <button
            type="button"
            data-testid="session-runtime-collapsed-deliverables"
            className="session-runtime-collapsed-badge"
            aria-label={t('sessionWorkbench.rightPanel.showDeliverables', 'Show deliverables ({{count}})', { count: currentSessionDocumentCount })}
            title={t('sessionWorkbench.rightPanel.showDeliverables', 'Show deliverables ({{count}})', { count: currentSessionDocumentCount })}
            onClick={onToggleCollapsed}
          >
            <IconFileText size={13} aria-hidden="true" />
            <span>{currentSessionDocumentCount}</span>
          </button>
        ) : null}
        {attentionCount > 0 ? (
          <button
            type="button"
            data-testid="session-runtime-collapsed-attention"
            className="session-runtime-collapsed-badge is-attention"
            aria-label={t('sessionWorkbench.rightPanel.showAttentionItems', 'Show items waiting for you ({{count}})', { count: attentionCount })}
            title={t('sessionWorkbench.rightPanel.showAttentionItems', 'Show items waiting for you ({{count}})', { count: attentionCount })}
            onClick={onToggleCollapsed}
          >
            <IconAlertTriangle size={13} aria-hidden="true" />
            <span>{attentionCount}</span>
          </button>
        ) : null}
        {isAdmin && runningCount > 0 ? (
          <button
            type="button"
            data-testid="session-runtime-collapsed-running"
            className="session-runtime-collapsed-badge is-running"
            aria-label={t('sessionWorkbench.rightPanel.showRunningItems', 'Show running items ({{count}})', { count: runningCount })}
            title={t('sessionWorkbench.rightPanel.showRunningItems', 'Show running items ({{count}})', { count: runningCount })}
            onClick={onToggleCollapsed}
          >
            <IconLoader size={13} aria-hidden="true" />
            <span>{runningCount}</span>
          </button>
        ) : null}
        <div className="session-runtime-collapsed-label">
          {t('sessionWorkbench.rightPanel.workspace', 'Workspace')}
        </div>
      </aside>
    );
  }

  return (
    <aside
      data-testid="session-runtime-panel"
      className="session-runtime-panel"
      style={panelWidth ? { flexBasis: `${panelWidth}px`, maxWidth: `${panelWidth}px` } : undefined}
    >
      <div
        data-testid="session-runtime-resize-handle"
        className={`session-runtime-resize-handle${resizeDragging ? ' is-dragging' : ''}`}
        onMouseDown={startPanelResize}
        role="separator"
        aria-orientation="vertical"
        aria-label={t('sessionWorkbench.rightPanel.resize', 'Resize runtime panel')}
      />
      <button
        type="button"
        data-testid="session-runtime-collapse-toggle"
        className="session-runtime-collapse-toggle"
        aria-label={t('sessionWorkbench.rightPanel.collapseRuntime', 'Collapse runtime panel')}
        title={t('sessionWorkbench.rightPanel.collapseRuntime', 'Collapse runtime panel')}
        onClick={onToggleCollapsed}
      >
        <IconChevronRight size={15} stroke={1.8} />
      </button>
      {isAdmin && agentId && sessionId && canOpenWorkBrowser(activeSession, readOnly, browserUserId) &&
        <React.Suspense fallback={null}><WorkBrowser agentId={agentId} sessionId={sessionId} continuation={browserContinuation} /></React.Suspense>}
      <section
        data-testid="session-runtime-deliverables"
        className={`session-runtime-section session-runtime-documents${currentSessionDocumentCount === 0 ? ' is-empty' : ''}`}
        aria-label={t('sessionWorkbench.rightPanel.sessionArtifacts', 'Deliverables')}
      >
        <div className="session-runtime-section-header">
          <div>
            <div className="session-tui-kicker">{t('sessionWorkbench.rightPanel.session', 'Session')}</div>
            <h3>{t('sessionWorkbench.rightPanel.sessionArtifacts', 'Deliverables')}</h3>
          </div>
          <span>{currentSessionDocumentCount}</span>
        </div>
        {currentSessionDocumentCount === 0 ? (
          <div className="session-runtime-empty">
            {t('sessionWorkbench.rightPanel.noSessionArtifacts', 'No delivered artifacts in this session yet.')}
          </div>
        ) : (
          <div className="session-runtime-doc-groups">
            {renderDocumentGroup(docs.currentSession, 'session-workspace-documents-current')}
          </div>
        )}
      </section>

      {(isAdmin || memberWaiters.length > 0 || (presentationStatus && presentationStatus !== 'idle')) && <>
      <div data-testid="session-runtime-divider" className="session-runtime-divider" aria-hidden="true" />

      <section
        data-testid="session-runtime-run-status"
        className="session-runtime-section session-runtime-lower"
        aria-label={t('sessionWorkbench.rightPanel.runStatus', 'Run status')}
      >
        <div className="session-runtime-section-header">
          <div>
            <div className="session-tui-kicker">{t('sessionWorkbench.rightPanel.session', 'Session')}</div>
            <h3>{t('sessionWorkbench.rightPanel.runStatus', 'Run status')}</h3>
          </div>
          {isAdmin && !consoleIsEmpty ? <span>{runStatusCount}</span> : null}
        </div>

        {isAdmin && agentId && sessionId && sessionWorkbench?.goals?.length ? (
          <SessionGoalPanel
            agentId={agentId}
            sessionId={sessionId}
            goals={sessionWorkbench.goals}
            messages={messages}
            onChanged={readOnly ? undefined : onGoalChanged}
            readOnly={readOnly}
          />
        ) : null}

        {isAdmin && <SessionDecisionHistory decisions={sessionDecisions} onFeedback={readOnly ? undefined : onDecisionFeedback} />}

        <div data-testid="session-runtime-console" className="session-runtime-console">
          {!isAdmin ? <div data-testid="session-runtime-waiters" className="session-runtime-waiters">
            {presentationStatus && <span className="session-runtime-status">{runtimeStatusLabel(presentationStatus, t, presentationPhase)}</span>}
            {memberWaiters.map(renderRuntimeWaiter)}
          </div> : consoleIsEmpty ? (
            <div data-testid="session-runtime-console-empty" className="session-runtime-empty">
              {t('sessionWorkbench.rightPanel.noRuntimeActivity', 'No background agents, teams, or workflows in this session.')}
            </div>
          ) : (
            <>
              <div
                data-testid="session-runtime-summary-strip"
                className="session-runtime-summary-strip"
                data-runtime-state={runtimeConsole.summary.state}
              >
                <div className="session-runtime-summary-main">
                  <span className="session-runtime-summary-dot" aria-hidden="true" />
                  <span>
                    <strong>
                      {runtimeStatusLabel(presentationStatus || runtimeConsole.summary.state, t, presentationPhase)}
                    </strong>
                    <small>
                      <PastedCredentialText content={sessionWindow
                        ? [sessionWindow.label, runtimeStatusLabel(sessionWindow.status, t)].filter(Boolean).join(' · ')
                        : t('sessionWorkbench.rightPanel.noMainSession', 'No selected session')} />
                    </small>
                  </span>
                </div>
                <div className="session-runtime-summary-metrics">
                  <span>{t('sessionWorkbench.rightPanel.runningCount', '{{count}} running', { count: runtimeConsole.summary.runningCount })}</span>
                  <span>{t('sessionWorkbench.rightPanel.waitingCount', '{{count}} waiting', { count: runtimeConsole.summary.waitingCount })}</span>
                  <span>{runtimeElapsedLabel(rightPanel.runtimeMetrics, t, language) || '-'}</span>
                  <span>{runtimeCountLabel(rightPanel.runtimeMetrics.tokenCount, runtimeConsole.summary.tokenLabel, language) || '-'}</span>
                  <span>{runtimeCountLabel(rightPanel.runtimeMetrics.toolUseCount, runtimeConsole.summary.toolUseLabel, language) || '-'}</span>
                </div>
              </div>

              {runtimeConsole.waiters.length > 0 && (
                <div
                  data-testid="session-runtime-waiters"
                  className="session-runtime-waiters"
                  aria-label={t('sessionWorkbench.rightPanel.waiters', 'Waiting items')}
                >
                  {runtimeConsole.waiters.map(renderRuntimeWaiter)}
                </div>
              )}

              <div className="session-runtime-segmented" role="tablist" aria-label={t('sessionWorkbench.rightPanel.runtimeConsole', 'Runtime Console')}>
                {runtimeConsole.segments.map((segment) => {
                  const selected = selectedRuntimeSegment === segment.key;
                  return (
                    <button
                      key={segment.key}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      data-testid={`session-runtime-segment-${segment.key}`}
                      className={`session-runtime-segment${selected ? ' is-active' : ''}`}
                      onClick={() => setRuntimeSegmentOverride(segment.key)}
                    >
                      <span>{t(`sessionWorkbench.rightPanel.runtimeSegments.${segment.key}`, segment.label)}</span>
                      <strong>{segment.count}</strong>
                    </button>
                  );
                })}
              </div>

              {renderRuntimeConsoleBody()}
            </>
          )}
        </div>
      </section>
      </>}
      {selectedThreadItem?.audience === 'operator' && selectedThreadItem.operator_details ? (
        <div className="session-technical-drawer" role="dialog" aria-modal="false">
          <React.Suspense fallback={null}>
            <ThreadItemInspector item={selectedThreadItem} onClose={onClearSelectedThreadItem} />
          </React.Suspense>
        </div>
      ) : null}
    </aside>
  );
}

export function WorkflowRunFocusPanel({
  workflow,
  onClose,
  onSelectSession,
  onWorkflowAction,
}: {
  workflow: RuntimeSectionItemModel;
  onClose: () => void;
  onSelectSession?: (sessionId: string) => void | Promise<unknown>;
  onWorkflowAction?: (action: WorkflowRunActionModel, workflow: RuntimeSectionItemModel) => void | Promise<unknown>;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n?.language || 'en';
  const windowModel = buildWorkflowRunWindowModel(workflow);
  const leafCalls = windowModel.leafCalls || [];
  const steps = windowModel.steps || [];
  const meta = [
    workflow.summary,
    runtimeElapsedLabel(windowModel.metrics, t, language),
    windowModel.metrics.tokenLabel ? t('sessionWorkbench.rightPanel.tokenUsage', '{{value}} tokens', {
      value: runtimeCountLabel(windowModel.metrics.tokenCount, windowModel.metrics.tokenLabel, language),
    }) : '',
    windowModel.metrics.toolUseLabel ? t('sessionWorkbench.rightPanel.toolUses', '{{value}} tools', {
      value: runtimeCountLabel(windowModel.metrics.toolUseCount, windowModel.metrics.toolUseLabel, language),
    }) : '',
  ].filter(Boolean).join(' · ');
  const controls = windowModel.controls;
  const actionLabel = (action: WorkflowRunActionModel['action']) => {
    if (action === 'approve_gate') return t('sessionWorkbench.workflowRunWindow.approveGate', 'Approve');
    if (action === 'reject_gate') return t('sessionWorkbench.workflowRunWindow.rejectGate', 'Reject');
    if (action === 'repair') return t('sessionWorkbench.workflowRunWindow.repair', 'Repair');
    if (action === 'cancel') return t('sessionWorkbench.workflowRunWindow.cancel', 'Cancel');
    return t('sessionWorkbench.workflowRunWindow.promote', 'Submit for approval');
  };
  const renderWorkflowAction = (action: WorkflowRunActionModel) => (
    <button
      key={action.action}
      type="button"
      data-testid={`session-workflow-action-${action.action}`}
      data-workflow-action={action.action}
      disabled={!action.enabled || !onWorkflowAction}
      title={action.reason || actionLabel(action.action)}
      onClick={() => void onWorkflowAction?.(action, workflow)}
      className="session-workflow-action-button"
    >
      {actionLabel(action.action)}
    </button>
  );
  const renderStep = (step: RuntimeSectionItemModel, index: number) => (
    <div
      key={step.id || `step-${index}`}
      data-testid="session-workflow-step-row"
      className="session-runtime-row"
    >
      <span className="session-runtime-row-main">
        <span className="session-runtime-row-title">
          {step.label || t('sessionWorkbench.workflowRunWindow.stepFallback', 'Step {{index}}', { index: index + 1 })}
        </span>
        <span className="session-runtime-row-meta">
          {step.summary || t('sessionWorkbench.workflowRunWindow.noStepDetails', 'No additional details')}
        </span>
      </span>
      <span className="session-runtime-status">{runtimeStatusLabel(step.status, t)}</span>
    </div>
  );
  const renderLeaf = (leaf: RuntimeSectionItemModel, index: number) => {
    const canEnter = Boolean(leaf.enterable && leaf.childSessionId && onSelectSession);
    const content = (
      <>
        <span className="session-runtime-row-main">
          <span className="session-runtime-row-title">
            {leaf.label || t('sessionWorkbench.workflowRunWindow.leafFallback', 'Leaf {{index}}', { index: index + 1 })}
          </span>
          <span className="session-runtime-row-meta">
            {leaf.summary || t('sessionWorkbench.workflowRunWindow.noLeafDetails', 'No additional details')}
          </span>
        </span>
        <span className="session-runtime-status">{runtimeStatusLabel(leaf.status, t)}</span>
      </>
    );
    return canEnter ? (
      <button
        key={leaf.id || `leaf-${index}`}
        type="button"
        data-testid="session-workflow-leaf-enter"
        className="session-runtime-row session-runtime-row-button"
        onClick={() => leaf.childSessionId && onSelectSession?.(leaf.childSessionId)}
      >
        {content}
      </button>
    ) : (
      <div
        key={leaf.id || `leaf-${index}`}
        data-testid="session-workflow-leaf-detail"
        className="session-runtime-row"
      >
        {content}
      </div>
    );
  };

  return (
    <section
      data-testid="session-workflow-run-window"
      className="session-runtime-section session-runtime-lower"
      aria-label={t('sessionWorkbench.workflowRunWindow.title', 'Workflow Run Window')}
    >
      <div className="session-runtime-section-header">
        <div>
          <div className="session-tui-kicker">
            {t('sessionWorkbench.workflowRunWindow.breadcrumb', windowModel.breadcrumb)}
          </div>
          <h3>{windowModel.label}</h3>
          {meta ? <small>{meta}</small> : null}
        </div>
        <button
          type="button"
          className="session-runtime-collapse-toggle"
          aria-label={t('sessionWorkbench.workflowRunWindow.close', 'Close workflow run')}
          title={t('sessionWorkbench.workflowRunWindow.close', 'Close workflow run')}
          onClick={onClose}
        >
          <IconX size={15} stroke={1.8} />
        </button>
      </div>

      <div className="session-runtime-card" data-testid="session-workflow-controls">
        <div className="session-runtime-card-title">
          {t('sessionWorkbench.workflowRunWindow.controls', 'Controls')}
        </div>
        <div data-testid="session-workflow-gate-status" className="session-runtime-metric-row">
          <span>{t('sessionWorkbench.workflowRunWindow.gateStatus', 'Gate')}</span>
          <strong>{controls.gateStatus}</strong>
        </div>
        <div data-testid="session-workflow-wait-status" className="session-runtime-metric-row">
          <span>{t('sessionWorkbench.workflowRunWindow.waitStatus', 'Wait')}</span>
          <strong>{controls.waitStatus}</strong>
        </div>
        <div className="session-workflow-action-row">
          {controls.actions.length === 0 ? (
            <span className="session-runtime-empty">
              {t('sessionWorkbench.workflowRunWindow.noActions', 'No workflow actions available.')}
            </span>
          ) : (
            controls.actions.map(renderWorkflowAction)
          )}
        </div>
      </div>

      <div className="session-runtime-card">
        <div className="session-runtime-card-title">
          {t('sessionWorkbench.workflowRunWindow.steps', 'Steps')}
        </div>
        {steps.length === 0 ? (
          <div className="session-runtime-empty">
            {t('sessionWorkbench.workflowRunWindow.noSteps', 'No workflow steps recorded.')}
          </div>
        ) : (
          steps.map(renderStep)
        )}
      </div>

      <div className="session-runtime-card">
        <div className="session-runtime-card-title">
          {t('sessionWorkbench.workflowRunWindow.leafCalls', 'Leaf calls')}
        </div>
        {leafCalls.length === 0 ? (
          <div className="session-runtime-empty">
            {t('sessionWorkbench.workflowRunWindow.noLeafCalls', 'No leaf calls recorded.')}
          </div>
        ) : (
          leafCalls.map(renderLeaf)
        )}
      </div>
    </section>
  );
}
