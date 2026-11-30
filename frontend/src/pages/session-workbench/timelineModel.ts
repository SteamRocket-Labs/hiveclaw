import { runtimeStatusKey } from '../agent-detail/runtimeStatus';
import type { SessionIndex } from '../../api/domains/chat';
import type { SessionWorkbench } from '../../api/domains/ccParity';
import {
  buildRunAggregateSummary,
  buildRunTimelineFromMessages,
  isAssistantAnswer as isRenderableAssistantAnswer,
  isDisclosureStepMessage,
  stepDelegationStillInProgress,
  type RunStepSnapshot,
  type RunTimelineSnapshot,
} from '../agent-detail/chatDisclosureReducer';
import { assistantReplyForDisplay } from '../agent-detail/CanonicalCardAssistantSupplement';
import {
  agentChatMessageRunId as messageRunId,
  isSameSessionRunId,
  isAppliedRunCancel,
  isStreamingAssistantMessage,
  normalizeSessionRunId,
  terminalRuntimePhaseForSessionEvent,
  type AgentChatMessage,
  type ChatArtifactPart,
  type ChatRuntimeSummary,
} from '../agent-detail/chatRuntime';
import { sessionTitleForUser } from './sessionTitlePresentation';
import { shouldRenderThreadItemInConversation } from './ThreadItemRenderer';
import { normalizeThreadItemPayload } from './threadItemReducer';

export type ThreadTimelineCell =
  | {
      kind: 'user_turn';
      id: string;
      message: AgentChatMessage;
      index: number;
    }
  | {
      kind: 'assistant_final';
      id: string;
      message: AgentChatMessage;
      index: number;
    }
  | {
      kind: 'active_run';
      id: string;
      /** Canonical run identity used to bind later run-terminal evidence. */
      runId?: string;
      timeline: RunTimelineSnapshot;
      totalsUnknown?: boolean;
      sourceMessages: Array<{ message: AgentChatMessage; index: number }>;
      /** Live RuntimePhase for the open run (§3 seam 3); settled runs carry none. */
      phase?: string;
    }
  | {
      kind: 'boundary';
      id: string;
      title: string;
      summary?: string;
      message: AgentChatMessage;
      index: number;
    };

export type SessionWorkbenchStatus = 'idle' | 'running' | 'waiting' | 'streaming' | 'complete' | 'failed' | 'cancelled';

// B5: the header model carries only what the conversation header renders
// (title, five-state status, model label). The inspector metadata that used to
// feed removed header chrome is deleted with the fields below.
export interface SessionWorkbenchHeaderModel {
  title: string;
  status: SessionWorkbenchStatus;
  phase?: 'queued';
  modelLabel: string | null;
  guidance?: string;
  /** The hire cards (名片) shown in this conversation, by draft id. The card reads its live status from the server;
   * the header reads the same cached answer to say 等你决定 while one still waits for the member to confirm. */
  hireDraftIds?: string[];
}export interface ThreadTimelineModel {
  cells: ThreadTimelineCell[];
  header: SessionWorkbenchHeaderModel;
}

export interface ThreadTimelineCache {
  previousInputSignature: string | null;
  previousMessages: AgentChatMessage[] | null;
  previousModel: ThreadTimelineModel | null;
}

export interface BuildThreadTimelineInput {
  messages: AgentChatMessage[];
  activeSession?: Record<string, unknown> | null;
  runtimeSummary?: ChatRuntimeSummary | null;
  sessionIndex?: SessionIndex | null;
  sessionWorkbench?: SessionWorkbench | null;
  sessionWorkbenchLoading?: boolean;
  branchLineage?: Array<{ id: unknown; parent_session_id?: unknown }> | null;
  isWaiting: boolean;
  isStreaming: boolean;
  activeRunStatus?: string | null;
  /** Exact authoritative run identity for the active Session turn. */
  activeRunId?: string | null;
  /** First-class RuntimePhase for the active turn (backend contract, §3.3). */
  runtimePhase?: string;
  /** The single read after a live terminal witness is still outstanding. */
  terminalTranscriptPending?: boolean;
}

export type CompletionWakeState = 'pending' | 'running' | 'completed' | 'failed';

export interface CompletionWakeItemModel {
  id: string;
  kind: string;
  label: string;
  status: string;
  state: CompletionWakeState;
  summary: string;
  source: string;
}

export interface CompletionWakeModel {
  summary: {
    total: number;
    pending: number;
    running: number;
    completed: number;
    failed: number;
    terminal: number;
    needsParentObservation: number;
  };
  items: CompletionWakeItemModel[];
}

export type RuntimeSectionName =
  | 'agent_teams'
  | 'peer_a2a'
  | 'subagents'
  | 'workflows'
  | 'background'
  | 'notifications'
  | 'runs'
  | 'raw';

export type SessionWindowKind = 'main' | 'team_member' | 'peer_a2a' | 'subagent' | 'workflow' | 'background';
export type SessionWindowStatus = 'running' | 'waiting' | 'blocked' | 'completed' | 'failed' | 'cancelled' | 'idle' | 'unknown';
export type SessionWindowTone = 'neutral' | 'running' | 'waiting' | 'blocked' | 'completed' | 'failed';

export interface RuntimeMetricModel {
  elapsedSeconds: number | null;
  elapsedLabel: string | null;
  tokenCount: number | null;
  tokenLabel: string | null;
  toolUseCount: number | null;
  toolUseLabel: string | null;
  lastActivityLabel: string | null;
}

export interface SessionWindowModel {
  id: string;
  kind: SessionWindowKind;
  label: string;
  status: SessionWindowStatus;
  selected?: boolean;
  activeTabLabel?: string;
  tabTone?: SessionWindowTone;
  accentColor?: string;
  preset?: string;
  teamId?: string;
  memberId?: string;
  sessionId?: string;
  runtimeTaskId?: string;
  elapsedSeconds?: number;
  tokenCount?: number;
  toolUseCount?: number;
  lastActivityLabel?: string;
  metrics: RuntimeMetricModel;
}

export interface CheckpointTimelineNode {
  id: string;
  sequence: number;
  label: string;
  state: 'past' | 'current_head' | 'rewound_tail' | 'new_tail' | 'branch_anchor' | 'compacted_scope';
  checkpointEventId: string;
  branchSessionIds: string[];
  compacted?: boolean;
}

export interface RuntimeSectionItemModel {
  id: string;
  label: string;
  status: string;
  state: string;
  runtimeKind: string;
  summary: string;
  childSessionId: string | null;
  enterable: boolean;
  metrics: RuntimeMetricModel;
  members: RuntimeSectionItemModel[];
  steps: RuntimeSectionItemModel[];
  leafCalls: RuntimeSectionItemModel[];
  userBlocker?: RuntimeUserBlockerModel | null;
  raw: Record<string, unknown>;
}

export interface RuntimeUserBlockerModel {
  kind: string;
  status: string;
  title: string;
  reason: string;
  nextAction: string;
  owner: string;
  canContinueOtherWork: boolean;
  autoResume: boolean;
}

export interface RuntimeSectionModel {
  key: RuntimeSectionName;
  title: string;
  items: RuntimeSectionItemModel[];
  count: number;
  runningCount: number;
}

export type RuntimeConsoleSegmentKey = 'team' | 'a2a' | 'workers' | 'workflow' | 'activity';
export type RuntimeConsoleState = 'idle' | 'running' | 'waiting' | 'blocked';

export interface RuntimeConsoleGroupModel {
  items: RuntimeSectionItemModel[];
  count: number;
  runningCount: number;
  waitingCount: number;
  blockedCount: number;
}

export interface RuntimeConsoleActivityModel extends RuntimeConsoleGroupModel {
  background: RuntimeSectionItemModel[];
  notifications: RuntimeSectionItemModel[];
  runs: RuntimeSectionItemModel[];
  raw: RuntimeSectionItemModel[];
}

export interface RuntimeConsoleSegmentModel {
  key: RuntimeConsoleSegmentKey;
  label: string;
  count: number;
  runningCount: number;
  waitingCount: number;
  blockedCount: number;
}

export interface RuntimeConsoleSummaryModel {
  state: RuntimeConsoleState;
  totalCount: number;
  runningCount: number;
  waitingCount: number;
  blockedCount: number;
  elapsedLabel: string | null;
  tokenLabel: string | null;
  toolUseLabel: string | null;
}

export interface RuntimeConsoleWaiterModel {
  id: string;
  label: string;
  status: string;
  segment: RuntimeConsoleSegmentKey;
  runtimeKind: string;
  summary: string;
  childSessionId: string | null;
  enterable: boolean;
  userBlocker: RuntimeUserBlockerModel | null;
  /** The colleague the row hands work to, only when the backend names one in `child_agent_name` or `member_name`. */
  colleagueName?: string | null;
}

export interface RuntimeConsoleModel {
  defaultSegment: RuntimeConsoleSegmentKey;
  summary: RuntimeConsoleSummaryModel;
  segments: RuntimeConsoleSegmentModel[];
  waiters: RuntimeConsoleWaiterModel[];
  team: RuntimeConsoleGroupModel;
  peerA2A: RuntimeConsoleGroupModel;
  workers: RuntimeConsoleGroupModel;
  workflow: RuntimeConsoleGroupModel;
  activity: RuntimeConsoleActivityModel;
}

export type WorkspaceDocumentGroupKey = 'currentSession' | 'historical' | 'unattributed';

export interface WorkspaceDocumentModel {
  key: string;
  name: string;
  path: string;
  previewKind?: string;
  size?: number;
  source?: string;
  group: WorkspaceDocumentGroupKey;
  status: 'current' | 'snapshot' | 'historical' | 'unattributed';
  artifact: ChatArtifactPart;
  /** How many artifact deliveries collapsed into this row (path-keyed). */
  revisions: number;
}

export interface WorkspaceDocumentGroupModel {
  key: WorkspaceDocumentGroupKey;
  title: string;
  collapsedByDefault: boolean;
  items: WorkspaceDocumentModel[];
}

export interface WorkspaceDocumentsModel {
  total: number;
  currentSession: WorkspaceDocumentGroupModel;
  historical: WorkspaceDocumentGroupModel;
  unattributed: WorkspaceDocumentGroupModel;
}

export interface SessionRightPanelModel {
  workspaceDocuments: WorkspaceDocumentsModel;
  runtimeSections: RuntimeSectionsModel;
  runtimeTables: RuntimeSectionModel[];
  runtimeConsole: RuntimeConsoleModel;
  runtimeMetrics: RuntimeMetricModel & {
    runningCount: number;
    totalCount: number;
  };
  context: Record<string, unknown> | null;
  governance: Record<string, unknown> | null;
  commands: Record<string, unknown> | null;
  runs: RuntimeSectionModel;
  team: RuntimeSectionModel;
  peerA2A: RuntimeSectionModel;
  subagents: RuntimeSectionModel;
  workflow: RuntimeSectionModel;
  artifacts: WorkspaceDocumentsModel;
  raw: RuntimeSectionModel;
  sessionWindow: SessionWindowModel | null;
}

export interface WorkflowRunWindowModel {
  id: string;
  label: string;
  status: string;
  breadcrumb: string;
  meta: string;
  childSessionId: string | null;
  metrics: RuntimeMetricModel;
  controls: WorkflowRunControlsModel;
  steps: RuntimeSectionItemModel[];
  leafCalls: RuntimeSectionItemModel[];
  raw: RuntimeSectionItemModel;
}

export interface WorkflowRunActionModel {
  action: 'approve_gate' | 'reject_gate' | 'repair' | 'cancel' | 'promote';
  enabled: boolean;
  runId: string;
  stepId: string | null;
  previewId: string | null;
  proposalId: string | null;
  candidateId: string | null;
  reason: string;
}

export interface WorkflowRunControlsModel {
  gateStatus: string;
  waitStatus: string;
  repairable: boolean;
  actions: WorkflowRunActionModel[];
  raw: Record<string, unknown>;
}

export interface RuntimeSectionsModel {
  agentTeams: RuntimeSectionItemModel[];
  peerA2A: RuntimeSectionItemModel[];
  subagents: RuntimeSectionItemModel[];
  workflows: RuntimeSectionItemModel[];
  background: RuntimeSectionItemModel[];
  notifications: RuntimeSectionItemModel[];
  runs: RuntimeSectionItemModel[];
  raw: RuntimeSectionItemModel[];
  summary: {
    total: number;
    agentTeams: number;
    peerA2A: number;
    subagents: number;
    workflows: number;
    background: number;
    notifications: number;
    runs: number;
    raw: number;
    running: number;
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function readCount(source: Record<string, unknown> | null, key: string): number {
  const value = source?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function normalizeCompletionState(value: unknown, status: unknown): CompletionWakeState {
  const raw = String(value || status || '').trim().toLowerCase();
  if (raw === 'pending' || raw === 'queued' || raw === 'scheduled') return 'pending';
  if (raw === 'completed' || raw === 'done' || raw === 'success' || raw === 'succeeded') return 'completed';
  if (raw === 'failed' || raw === 'error' || raw === 'killed' || raw === 'cancelled' || raw === 'canceled') return 'failed';
  return 'running';
}

export function buildCompletionWakeModel(sessionWorkbench?: Record<string, unknown> | null): CompletionWakeModel {
  const summary = asRecord(sessionWorkbench?.completion_wake_summary);
  const rawItems = Array.isArray(sessionWorkbench?.completion_wakes) ? sessionWorkbench.completion_wakes : [];
  const items = rawItems
    .map((item, index): CompletionWakeItemModel | null => {
      const wake = asRecord(item);
      if (!wake) return null;
      const state = normalizeCompletionState(wake.state, wake.status);
      return {
        id: String(wake.id || wake.runtime_task_id || `completion-wake-${index}`),
        kind: String(wake.kind || 'background_task'),
        label: String(wake.label || wake.kind || wake.runtime_task_id || 'background task'),
        status: String(wake.status || state),
        state,
        summary: String(wake.summary || ''),
        source: String(wake.source || ''),
      };
    })
    .filter((item): item is CompletionWakeItemModel => Boolean(item));

  return {
    summary: {
      total: readCount(summary, 'total') || items.length,
      pending: readCount(summary, 'pending') || items.filter((item) => item.state === 'pending').length,
      running: readCount(summary, 'running') || items.filter((item) => item.state === 'running').length,
      completed: readCount(summary, 'completed') || items.filter((item) => item.state === 'completed').length,
      failed: readCount(summary, 'failed') || items.filter((item) => item.state === 'failed').length,
      terminal: readCount(summary, 'terminal') || items.filter((item) => item.state === 'completed' || item.state === 'failed').length,
      needsParentObservation:
        readCount(summary, 'needs_parent_observation') || items.filter((item) => item.state === 'completed' || item.state === 'failed').length,
    },
    items,
  };
}

function readString(source: Record<string, unknown>, keys: string[], fallback = ''): string {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return fallback;
}

function readNumber(source: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value);
  }
  return null;
}

function formatElapsedLabel(seconds: number | null): string | null {
  if (seconds === null || seconds < 0) return null;
  const rounded = Math.round(seconds);
  const minutes = Math.floor(rounded / 60);
  const remainingSeconds = rounded % 60;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (hours > 0) return remainingMinutes > 0 ? `${hours}h ${remainingMinutes}m` : `${hours}h`;
  if (minutes > 0) return remainingSeconds > 0 ? `${minutes}m ${remainingSeconds}s` : `${minutes}m`;
  return `${remainingSeconds}s`;
}

function readRuntimeMetrics(item: Record<string, unknown>): RuntimeMetricModel {
  const existing = asRecord(item.metrics);
  if (existing) {
    const elapsedSeconds = readNumber(existing, ['elapsedSeconds', 'elapsed_seconds']);
    const tokenCount = readNumber(existing, ['tokenCount', 'token_count']);
    const toolUseCount = readNumber(existing, ['toolUseCount', 'tool_use_count']);
    return {
      elapsedSeconds,
      elapsedLabel: readString(existing, ['elapsedLabel', 'elapsed_label'], '') || formatElapsedLabel(elapsedSeconds),
      tokenCount,
      tokenLabel: readString(existing, ['tokenLabel', 'token_label'], '') || compactTokenCount(tokenCount),
      toolUseCount,
      toolUseLabel: readString(existing, ['toolUseLabel', 'tool_use_label'], '') || (toolUseCount === null ? null : String(toolUseCount)),
      lastActivityLabel: readString(existing, ['lastActivityLabel', 'last_activity_label'], '') || null,
    };
  }
  const usage = asRecord(item.usage);
  const elapsedSeconds = readNumber(item, ['elapsed_seconds', 'elapsedSeconds', 'duration_seconds', 'durationSeconds']);
  const tokenCount =
    readNumber(item, ['token_count', 'tokenCount', 'total_tokens', 'totalTokens', 'tokens'])
    ?? (usage ? readNumber(usage, ['total_tokens', 'totalTokens', 'tokens']) : null);
  const explicitToolCount = readNumber(item, ['tool_use_count', 'toolUseCount', 'tool_count', 'toolCount', 'tools_count', 'toolsCount']);
  const toolUseCount = explicitToolCount ?? (Array.isArray(item.used_tools) ? item.used_tools.length : null);
  const lastActivityLabel = readString(item, ['last_activity_label', 'lastActivityLabel', 'last_activity_at', 'updated_at'], '') || null;
  return {
    elapsedSeconds,
    elapsedLabel: formatElapsedLabel(elapsedSeconds),
    tokenCount,
    tokenLabel: compactTokenCount(tokenCount),
    toolUseCount,
    toolUseLabel: toolUseCount === null ? null : String(toolUseCount),
    lastActivityLabel,
  };
}

function normalizeWorkflowControls(item: Record<string, unknown>): WorkflowRunControlsModel {
  const controls = asRecord(item.workflow_controls) ?? asRecord(item.workflowControls) ?? {};
  const actionRows = Array.isArray(controls.actions) ? controls.actions : [];
  const actions = actionRows
    .map((action): WorkflowRunActionModel | null => {
      const record = asRecord(action);
      if (!record) return null;
      const actionName = readString(record, ['action'], '') as WorkflowRunActionModel['action'];
      if (!['approve_gate', 'reject_gate', 'repair', 'cancel', 'promote'].includes(actionName)) return null;
      return {
        action: actionName,
        enabled: Boolean(record.enabled),
        runId: readString(record, ['run_id', 'runId'], ''),
        stepId: readString(record, ['step_id', 'stepId'], '') || null,
        previewId: readString(record, ['preview_id', 'previewId'], '') || null,
        proposalId: readString(record, ['proposal_id', 'proposalId'], '') || null,
        candidateId: readString(record, ['candidate_id', 'candidateId'], '') || null,
        reason: readString(record, ['reason'], ''),
      };
    })
    .filter((action): action is WorkflowRunActionModel => Boolean(action));
  return {
    gateStatus: readString(controls, ['gate_status', 'gateStatus'], 'clear'),
    waitStatus: readString(controls, ['wait_status', 'waitStatus'], 'not_waiting'),
    repairable: Boolean(controls.repairable),
    actions,
    raw: controls,
  };
}

function readBoolean(source: Record<string, unknown>, key: string): boolean | null {
  const value = source[key];
  return typeof value === 'boolean' ? value : null;
}

function readRuntimeSectionArray(sections: Record<string, unknown> | null, key: RuntimeSectionName): unknown[] {
  const value = sections?.[key];
  if (Array.isArray(value)) return value;
  const envelope = asRecord(value);
  return Array.isArray(envelope?.items) ? envelope.items : [];
}

function normalizeRuntimeSectionItem(
  value: unknown,
  index: number,
  fallbackKind: string,
): RuntimeSectionItemModel | null {
  const item = asRecord(value);
  if (!item) return null;
  const runtimeKind = readString(item, ['runtime_kind', 'runtimeKind', 'kind', 'type'], fallbackKind);
  const id = readString(item, ['id', 'chat_session_id', 'child_session_id', 'child_session', 'runtime_task_id', 'workflow_run_id'], `${fallbackKind}-${index}`);
  const label = readString(item, ['label', 'name', 'title', 'role', 'runtime_task_id'], id);
  const status = readString(item, ['status', 'state'], 'unknown');
  const state = readString(item, ['state', 'status'], status);
  const childSessionId = readString(item, ['child_session_id', 'child_session', 'childSessionId', 'chat_session_id', 'chatSessionId'], '') || null;
  const explicitEnterable = readBoolean(item, 'enterable');
  const isSubagent = runtimeKind.toLowerCase() === 'subagent';
  const members = Array.isArray(item.members)
    ? item.members
      .map((member, memberIndex) => normalizeRuntimeSectionItem(member, memberIndex, 'team_member'))
      .filter((member): member is RuntimeSectionItemModel => Boolean(member))
    : [];
  const steps = Array.isArray(item.steps)
    ? item.steps
      .map((step, stepIndex) => normalizeRuntimeSectionItem(step, stepIndex, 'workflow_step'))
      .filter((step): step is RuntimeSectionItemModel => Boolean(step))
    : [];
  const leafCallsSource = Array.isArray(item.leaf_calls)
    ? item.leaf_calls
    : (Array.isArray(item.leafCalls) ? item.leafCalls : []);
  const leafCalls = leafCallsSource
    .map((leafCall, leafIndex) => normalizeRuntimeSectionItem(leafCall, leafIndex, 'workflow_leaf'))
    .filter((leafCall): leafCall is RuntimeSectionItemModel => Boolean(leafCall));
  const blocker = asRecord(item.user_blocker ?? item.userBlocker);
  const userBlocker: RuntimeUserBlockerModel | null = blocker
    ? {
      kind: readString(blocker, ['kind'], ''),
      status: readString(blocker, ['status'], ''),
      title: readString(blocker, ['title'], ''),
      reason: readString(blocker, ['reason'], ''),
      nextAction: readString(blocker, ['next_action', 'nextAction'], ''),
      owner: readString(blocker, ['owner'], ''),
      canContinueOtherWork: Boolean(blocker.can_continue_other_work ?? blocker.canContinueOtherWork),
      autoResume: Boolean(blocker.auto_resume ?? blocker.autoResume),
    }
    : null;

  return {
    id,
    label,
    status,
    state,
    runtimeKind,
    summary: readString(item, ['summary', 'description', 'content'], ''),
    childSessionId,
    enterable: isSubagent ? false : (explicitEnterable ?? Boolean(childSessionId)),
    metrics: readRuntimeMetrics(item),
    members,
    steps,
    leafCalls,
    userBlocker,
    raw: item,
  };
}

function flattenRuntimeItems(items: RuntimeSectionItemModel[]): RuntimeSectionItemModel[] {
  return items.flatMap((item) => [item, ...flattenRuntimeItems(item.members), ...flattenRuntimeItems(item.steps), ...flattenRuntimeItems(item.leafCalls)]);
}

function runtimeMetricItems(sections: Omit<RuntimeSectionsModel, 'summary'>): RuntimeSectionItemModel[] {
  return [
    ...sections.agentTeams.flatMap((team) => [team, ...team.members]),
    ...sections.peerA2A,
    ...sections.subagents,
    ...sections.workflows,
    ...sections.background,
    ...sections.notifications,
    ...sections.runs,
    ...sections.raw,
  ];
}

function isRunningRuntimeItem(item: RuntimeSectionItemModel): boolean {
  return String(item.status || item.state || '').toLowerCase() === 'running';
}

function runtimeStatusText(item: RuntimeSectionItemModel): string {
  return String(item.status || item.state || '').trim().toLowerCase();
}

function isWaitingStatusText(status: string): boolean {
  return (
    status === 'waiting' ||
    status === 'queued' ||
    status === 'scheduled' ||
    status === 'gate_waiting' ||
    status === 'approval_required' ||
    status === 'pending_approval' ||
    status === 'requires_input' ||
    status === 'needs_user_input' ||
    status.startsWith('awaiting_')
  );
}

function isWaitingRuntimeItem(item: RuntimeSectionItemModel): boolean {
  return item.userBlocker?.status === 'waiting' || isWaitingStatusText(runtimeStatusText(item));
}

function isBlockedStatusText(status: string): boolean {
  return status === 'blocked' || status === 'stalled' || status === 'needs_reconciliation' || status === 'suspended';
}

function isBlockedRuntimeItem(item: RuntimeSectionItemModel): boolean {
  return isBlockedStatusText(runtimeStatusText(item));
}

function hasActiveRuntimeItem(items: RuntimeSectionItemModel[]): boolean {
  return flattenRuntimeItems(items).some((item) => (
    isRunningRuntimeItem(item) || isWaitingRuntimeItem(item) || isBlockedRuntimeItem(item)
  ));
}

function runtimeConsoleGroup(items: RuntimeSectionItemModel[]): RuntimeConsoleGroupModel {
  const flattenedItems = flattenRuntimeItems(items);
  return {
    items,
    count: items.length,
    runningCount: flattenedItems.filter(isRunningRuntimeItem).length,
    waitingCount: flattenedItems.filter(isWaitingRuntimeItem).length,
    blockedCount: flattenedItems.filter(isBlockedRuntimeItem).length,
  };
}

function normalizeRuntimeSectionItems(
  values: unknown[],
  fallbackKind: string,
): RuntimeSectionItemModel[] {
  return values
    .map((value, index) => normalizeRuntimeSectionItem(value, index, fallbackKind))
    .filter((item): item is RuntimeSectionItemModel => Boolean(item));
}

function legacyRuntimeSections(sessionWorkbench?: Record<string, unknown> | null): RuntimeSectionsModel {
  const rawTasks = Array.isArray(sessionWorkbench?.runtime_tasks) ? sessionWorkbench.runtime_tasks : [];
  const teams = normalizeRuntimeSectionItems(Array.isArray(sessionWorkbench?.teams) ? sessionWorkbench.teams : [], 'agent_team');
  const tasks = normalizeRuntimeSectionItems(rawTasks, 'runtime_task');
  const workflows = tasks.filter((item) => item.runtimeKind.includes('workflow') || String(item.raw.task_type || '').includes('workflow'));
  const peerA2A = tasks.filter((item) => ['delegation', 'a2a_delegation'].includes(String(item.raw.task_type || '').toLowerCase()));
  const subagents = tasks.filter((item) => item.runtimeKind.includes('subagent') || String(item.raw.task_type || '').toLowerCase() === 'subagent');
  const runs = tasks.filter((item) => !workflows.includes(item) && !peerA2A.includes(item) && !subagents.includes(item));
  const background = normalizeRuntimeSectionItems(Array.isArray(sessionWorkbench?.completion_wakes) ? sessionWorkbench.completion_wakes : [], 'background_agent');

  return buildRuntimeSectionsSummary({
    agentTeams: teams,
    peerA2A,
    subagents,
    workflows,
    background,
    notifications: [],
    runs,
    raw: [],
  });
}

function buildRuntimeSectionsSummary(sections: Omit<RuntimeSectionsModel, 'summary'>): RuntimeSectionsModel {
  const metricItems = runtimeMetricItems(sections);
  const summary = {
    agentTeams: sections.agentTeams.length,
    peerA2A: sections.peerA2A.length,
    subagents: sections.subagents.length,
    workflows: sections.workflows.length,
    background: sections.background.length,
    notifications: sections.notifications.length,
    runs: sections.runs.length,
    raw: sections.raw.length,
    running: metricItems.filter(isRunningRuntimeItem).length,
  };
  return {
    ...sections,
    summary: {
      ...summary,
      total: summary.agentTeams + summary.peerA2A + summary.subagents + summary.workflows + summary.background + summary.notifications + summary.runs + summary.raw,
    },
  };
}

function runtimeSectionFallbackFromMessage(
  message: AgentChatMessage,
  index: number,
): { section: RuntimeSectionName; record: Record<string, unknown>; fallbackKind: string } | null {
  if (message.role !== 'event') return null;
  const eventType = String(message.eventType || '').toLowerCase();
  const source = String(message.eventNotificationSource || '').toLowerCase();
  const itemType = message.threadItem?.item_type;

  let section: RuntimeSectionName | null = null;
  let runtimeKind = 'runtime_event';
  let fallbackKind = 'runtime_event';

  if (itemType === 'workflow_activity' || ['dynamic_workflow', 'workflow_run', 'workflow_step', 'workflow_started', 'workflow_completed', 'workflow_failed'].includes(eventType)) {
    section = 'workflows';
    runtimeKind = 'workflow';
    fallbackKind = 'workflow';
  } else if (itemType === 'agent_team_activity' || ['team_member', 'member_spawned', 'member_idle', 'member_run_started', 'member_message_queued', 'member_message_rejected'].includes(eventType)) {
    section = 'agent_teams';
    runtimeKind = 'team_member';
    fallbackKind = runtimeKind;
  } else if (itemType === 'peer_a2a_activity' || eventType === 'delegation_run' || source === 'a2a' || source === 'peer_a2a') {
    section = 'peer_a2a';
    runtimeKind = 'peer_a2a';
    fallbackKind = 'peer_a2a';
  } else if (eventType === 'agent_task_notification') {
    // Exact event-type routing BEFORE the generated
    // threadItem.item_type='subagent_activity' mapping can route the
    // completion notification to Workers: an agent_task_notification is a
    // completion notification (Notifications/Activity), never a worker row.
    section = 'notifications';
    runtimeKind = 'notification';
    fallbackKind = 'notification';
  } else if (itemType === 'subagent_activity' || ['subagent', 'child_session'].includes(eventType) || source === 'subagent_wake') {
    section = 'subagents';
    runtimeKind = 'subagent';
    fallbackKind = 'subagent';
  } else if (['background_agent', 'completion_wake', 'completion_wake_created', 'completion_wake_delivered'].includes(eventType) || source === 'completion_wake') {
    section = 'background';
    runtimeKind = 'background_agent';
    fallbackKind = 'background_agent';
  } else if (['runtime_action_started', 'runtime_action_progress', 'runtime_action_completed', 'runtime_action_blocked', 'runtime_action_failed'].includes(eventType) || (itemType === 'event' && message.eventRuntimeTaskId)) {
    section = 'runs';
    runtimeKind = 'runtime_task';
    fallbackKind = 'runtime_task';
  } else {
    return null;
  }

  const record = message as unknown as Record<string, unknown>;
  const identityKeys = section === 'workflows'
    ? ['eventWorkflowRunId', 'eventRuntimeTaskId', 'eventWorkflowStepId', 'id']
    : section === 'subagents' || section === 'peer_a2a'
      ? ['eventRuntimeTaskId', 'eventChildSessionId', 'id']
      : section === 'agent_teams'
        ? ['eventRuntimeTaskId', 'eventChildSessionId', 'id']
        : ['eventRuntimeTaskId', 'eventWorkflowRunId', 'eventChildSessionId', 'id'];
  const id = readString(record, identityKeys) || `session-runtime-${index}`;
  const label =
    readString(record, ['eventTitle', 'eventNotificationSource', 'eventType']) ||
    readString(record, ['content'], id);
  const status = readString(record, ['eventStatus'], 'unknown');
  const summary = readString(record, ['content', 'eventReason', 'eventNextStep'], '');
  const childSessionId = readString(record, ['eventChildSessionId'], '');

  return {
    section,
    fallbackKind,
    record: {
      id,
      runtime_kind: runtimeKind,
      label,
      status,
      state: status,
      summary,
      child_session_id: childSessionId || undefined,
      // Structured durable aliases for exact merge-key matching against
      // canonical runtime_sections rows (never content/label heuristics).
      runtime_task_id: readString(record, ['eventRuntimeTaskId'], '') || undefined,
      workflow_run_id: readString(record, ['eventWorkflowRunId'], '') || undefined,
      source_event_type: eventType,
      source_notification: source,
    },
  };
}

function runtimeSectionsFromMessages(messages: AgentChatMessage[]): RuntimeSectionsModel {
  const buckets: Record<RuntimeSectionName, Map<string, Record<string, unknown>>> = {
    agent_teams: new Map(),
    peer_a2a: new Map(),
    subagents: new Map(),
    workflows: new Map(),
    background: new Map(),
    notifications: new Map(),
    runs: new Map(),
    raw: new Map(),
  };

  messages.forEach((message, index) => {
    const fallback = runtimeSectionFallbackFromMessage(message, index);
    if (!fallback) return;
    const key = `${fallback.record.runtime_kind || fallback.fallbackKind}:${fallback.record.id}`;
    buckets[fallback.section].set(key, fallback.record);
  });

  return buildRuntimeSectionsSummary({
    agentTeams: normalizeRuntimeSectionItems(Array.from(buckets.agent_teams.values()), 'agent_team'),
    peerA2A: normalizeRuntimeSectionItems(Array.from(buckets.peer_a2a.values()), 'peer_a2a'),
    subagents: normalizeRuntimeSectionItems(Array.from(buckets.subagents.values()), 'subagent'),
    workflows: normalizeRuntimeSectionItems(Array.from(buckets.workflows.values()), 'workflow'),
    background: normalizeRuntimeSectionItems(Array.from(buckets.background.values()), 'background_agent'),
    notifications: normalizeRuntimeSectionItems(Array.from(buckets.notifications.values()), 'notification'),
    runs: normalizeRuntimeSectionItems(Array.from(buckets.runs.values()), 'runtime_task'),
    raw: normalizeRuntimeSectionItems(Array.from(buckets.raw.values()), 'raw_event'),
  });
}

function runtimeItemIdentity(item: RuntimeSectionItemModel): string {
  return `${item.runtimeKind}:${item.id}`;
}

function runtimeItemMergeKeys(item: RuntimeSectionItemModel): string[] {
  // Structured durable identities win when canonical and fallback each carry
  // one: canonical rows key by child_session_id before runtime_task_id while
  // live fallbacks key by eventRuntimeTaskId, so display/navigation ids
  // alone cannot suppress a stale row for the same task.  Two items are the
  // same row only when they share at least one structured key
  // (runtime_task_id / workflow_run_id are globally unique; the kind:id
  // display identity stays the final candidate and is never reordered).
  const keys: string[] = [];
  const raw = item.raw as Record<string, unknown> | undefined;
  const taskId = readString(raw ?? {}, ['runtime_task_id', 'runtimeTaskId'], '');
  if (taskId) keys.push(`runtime_task:${normalizeSessionRunId(taskId)}`);
  const workflowRunId = readString(raw ?? {}, ['workflow_run_id', 'workflowRunId'], '');
  if (workflowRunId) keys.push(`workflow_run:${workflowRunId}`);
  keys.push(runtimeItemIdentity(item));
  return keys;
}

function mergeRuntimeItemLists(
  primary: RuntimeSectionItemModel[],
  fallback: RuntimeSectionItemModel[],
): RuntimeSectionItemModel[] {
  const seen = new Set(primary.flatMap(runtimeItemMergeKeys));
  const merged = [...primary];
  fallback.forEach((item) => {
    const keys = runtimeItemMergeKeys(item);
    if (keys.some((key) => seen.has(key))) return;
    keys.forEach((key) => seen.add(key));
    merged.push(item);
  });
  return merged;
}

function hasCanonicalRuntimeSection(
  sections: Record<string, unknown> | null,
  key: RuntimeSectionName,
): boolean {
  if (!sections || !Object.prototype.hasOwnProperty.call(sections, key)) return false;
  const value = sections[key];
  if (Array.isArray(value)) return true;
  const envelope = asRecord(value);
  return Boolean(envelope && Array.isArray(envelope.items));
}

function mergeRuntimeSections(
  primary: RuntimeSectionsModel,
  fallback: RuntimeSectionsModel,
  canonicalSections: Record<string, unknown> | null = null,
): RuntimeSectionsModel {
  const items = (
    key: RuntimeSectionName,
    canonical: RuntimeSectionItemModel[],
    compatibility: RuntimeSectionItemModel[],
  ) => (hasCanonicalRuntimeSection(canonicalSections, key)
    ? canonical
    : mergeRuntimeItemLists(canonical, compatibility));
  return buildRuntimeSectionsSummary({
    agentTeams: items('agent_teams', primary.agentTeams, fallback.agentTeams),
    peerA2A: items('peer_a2a', primary.peerA2A, fallback.peerA2A),
    subagents: items('subagents', primary.subagents, fallback.subagents),
    workflows: items('workflows', primary.workflows, fallback.workflows),
    background: items('background', primary.background, fallback.background),
    notifications: items('notifications', primary.notifications, fallback.notifications),
    runs: items('runs', primary.runs, fallback.runs),
    raw: items('raw', primary.raw, fallback.raw),
  });
}

const RUNTIME_SECTION_TITLES: Record<RuntimeSectionName, string> = {
  agent_teams: 'Agent Teams',
  peer_a2a: 'Peer A2A',
  subagents: 'Sub-agents',
  workflows: 'Dynamic Workflow',
  background: 'Background agents',
  notifications: 'Notifications',
  runs: 'Runs',
  raw: 'Raw',
};

function runtimeSectionModel(key: RuntimeSectionName, items: RuntimeSectionItemModel[]): RuntimeSectionModel {
  return {
    key,
    title: RUNTIME_SECTION_TITLES[key],
    items,
    count: items.length,
    runningCount: flattenRuntimeItems(items).filter(isRunningRuntimeItem).length,
  };
}

function buildRuntimeSectionModels(runtimeSections: RuntimeSectionsModel): RuntimeSectionModel[] {
  return [
    runtimeSectionModel('agent_teams', runtimeSections.agentTeams),
    runtimeSectionModel('peer_a2a', runtimeSections.peerA2A),
    runtimeSectionModel('subagents', runtimeSections.subagents),
    runtimeSectionModel('workflows', runtimeSections.workflows),
    runtimeSectionModel('background', runtimeSections.background),
    runtimeSectionModel('notifications', runtimeSections.notifications),
    runtimeSectionModel('runs', runtimeSections.runs),
    runtimeSectionModel('raw', runtimeSections.raw),
  ];
}

export function buildRuntimeSectionsModel(sessionWorkbench?: Record<string, unknown> | null): RuntimeSectionsModel {
  const runtimeSections = asRecord(sessionWorkbench?.runtime_sections);
  if (!runtimeSections) return legacyRuntimeSections(sessionWorkbench);

  return buildRuntimeSectionsSummary({
    agentTeams: normalizeRuntimeSectionItems(readRuntimeSectionArray(runtimeSections, 'agent_teams'), 'agent_team'),
    peerA2A: normalizeRuntimeSectionItems(readRuntimeSectionArray(runtimeSections, 'peer_a2a'), 'peer_a2a'),
    subagents: normalizeRuntimeSectionItems(readRuntimeSectionArray(runtimeSections, 'subagents'), 'subagent'),
    workflows: normalizeRuntimeSectionItems(readRuntimeSectionArray(runtimeSections, 'workflows'), 'workflow'),
    background: normalizeRuntimeSectionItems(readRuntimeSectionArray(runtimeSections, 'background'), 'background_agent'),
    notifications: normalizeRuntimeSectionItems(readRuntimeSectionArray(runtimeSections, 'notifications'), 'notification'),
    runs: normalizeRuntimeSectionItems(readRuntimeSectionArray(runtimeSections, 'runs'), 'runtime_task'),
    raw: normalizeRuntimeSectionItems(readRuntimeSectionArray(runtimeSections, 'raw'), 'raw_event'),
  });
}

function workspaceDocumentGroup(
  artifact: ChatArtifactPart,
  sessionRunTaskIds?: Set<string>,
  messageRole?: AgentChatMessage['role'],
  returnedToSession = false,
): WorkspaceDocumentGroupKey {
  const source = String(artifact.source || '').toLowerCase();
  if (source.includes('historical')) return 'historical';
  if (messageRole === 'tool_call' && source === 'workspace_write') {
    return 'unattributed';
  }
  // Session deliverables are what THIS session's runs delivered. An artifact
  // stamped with a runtime task that does not belong to this session (another
  // workflow/task touching the shared workspace) is history, not a deliverable.
  if (
    artifact.runtimeTaskId
    && sessionRunTaskIds
    && sessionRunTaskIds.size > 0
    && !sessionRunTaskIds.has(String(artifact.runtimeTaskId))
    && !returnedToSession
  ) {
    return 'historical';
  }
  if (
    artifact.runtimeTaskId
    || artifact.snapshotHash
    || artifact.snapshotStoragePath
    || source.includes('terminal')
    || source.includes('artifact_delivery')
  ) {
    return 'currentSession';
  }
  return 'unattributed';
}

function workspaceDocumentStatus(artifact: ChatArtifactPart, group: WorkspaceDocumentGroupKey): WorkspaceDocumentModel['status'] {
  if (group === 'historical') return 'historical';
  if (group === 'unattributed') return 'unattributed';
  if (artifact.snapshotHash || artifact.snapshotStoragePath) return 'snapshot';
  return 'current';
}

export function buildWorkspaceDocumentsModel(
  messages: AgentChatMessage[],
  sessionRunTaskIds?: Set<string>,
  sessionId?: string,
): WorkspaceDocumentsModel {
  // Path-keyed (Codex Workspace Documents semantics): one file = one row.
  // Repeated deliveries of the same path collapse into the latest artifact
  // with a revision count, instead of listing the file once per delivery.
  const docs = new Map<string, WorkspaceDocumentModel>();
  messages.forEach((message) => {
    (message.artifacts || []).forEach((artifact) => {
      if (!artifact.path) return;
      const delegation = message.sessionItem?.kind === 'a2a_delegation' ? message.sessionItem : null;
      const parentSessionId = delegation?.scope.session_id ?? message.eventParentSessionId;
      const taskId = delegation?.payload.runtime_task_id ?? message.eventRuntimeTaskId;
      const childSessionId = delegation?.payload.child_session_id ?? message.eventChildSessionId;
      // A returned file keeps its producer's task identity. Its published
      // parent/child binding places it in this work's deliverables.
      const returnedToSession = Boolean(
        sessionId && (delegation || message.eventType === 'child_session')
        && artifact.source === 'a2a_delivery_ref'
        && parentSessionId === sessionId && artifact.rootSessionId === sessionId
        && artifact.runtimeTaskId && artifact.runtimeTaskId === taskId
        && artifact.sourceSessionId && artifact.sourceSessionId === childSessionId,
      );
      const group = workspaceDocumentGroup(artifact, sessionRunTaskIds, message.role, returnedToSession);
      const key = `${group}:${artifact.path}`;
      const existing = docs.get(key);
      if (existing) {
        docs.set(key, {
          ...existing,
          name: artifact.name || existing.name,
          previewKind: artifact.previewKind ?? existing.previewKind,
          size: artifact.size ?? existing.size,
          source: artifact.source ?? existing.source,
          status: workspaceDocumentStatus(artifact, group),
          artifact,
          revisions: existing.revisions + 1,
        });
        return;
      }
      docs.set(key, {
        key,
        name: artifact.name || artifact.path.split('/').pop() || artifact.path,
        path: artifact.path,
        previewKind: artifact.previewKind,
        size: artifact.size,
        source: artifact.source,
        group,
        status: workspaceDocumentStatus(artifact, group),
        artifact,
        revisions: 1,
      });
    });
  });
  const values = Array.from(docs.values()).slice(0, 18);
  const currentSession = values.filter((doc) => doc.group === 'currentSession');
  const historical = values.filter((doc) => doc.group === 'historical');
  const unattributed = values.filter((doc) => doc.group === 'unattributed');
  return {
    total: values.length,
    currentSession: { key: 'currentSession', title: 'Current session', collapsedByDefault: false, items: currentSession },
    historical: { key: 'historical', title: 'Historical', collapsedByDefault: true, items: historical },
    unattributed: { key: 'unattributed', title: 'Unattributed', collapsedByDefault: true, items: unattributed },
  };
}

function aggregateRuntimeMetrics(runtimeSections: RuntimeSectionsModel): RuntimeMetricModel & { runningCount: number; totalCount: number } {
  const allItems = runtimeMetricItems(runtimeSections);
  const elapsedValues = allItems.map((item) => item.metrics.elapsedSeconds).filter((value): value is number => value !== null);
  const tokenValues = allItems.map((item) => item.metrics.tokenCount).filter((value): value is number => value !== null);
  const toolValues = allItems.map((item) => item.metrics.toolUseCount).filter((value): value is number => value !== null);
  const elapsedSeconds = elapsedValues.length ? Math.max(...elapsedValues) : null;
  const tokenCount = tokenValues.length ? tokenValues.reduce((sum, value) => sum + value, 0) : null;
  const toolUseCount = toolValues.length ? toolValues.reduce((sum, value) => sum + value, 0) : null;
  const lastActivityLabel = allItems.find((item) => item.metrics.lastActivityLabel)?.metrics.lastActivityLabel ?? null;
  return {
    elapsedSeconds,
    elapsedLabel: formatElapsedLabel(elapsedSeconds),
    tokenCount,
    tokenLabel: compactTokenCount(tokenCount),
    toolUseCount,
    toolUseLabel: toolUseCount === null ? null : String(toolUseCount),
    lastActivityLabel,
    runningCount: allItems.filter(isRunningRuntimeItem).length,
    totalCount: allItems.length,
  };
}

function runtimeConsoleState({
  runningCount,
  waitingCount,
  blockedCount,
}: {
  runningCount: number;
  waitingCount: number;
  blockedCount: number;
}): RuntimeConsoleState {
  if (blockedCount > 0) return 'blocked';
  if (waitingCount > 0) return 'waiting';
  if (runningCount > 0) return 'running';
  return 'idle';
}

const COMPACT_OR_DASHED_UUID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
const TECHNICAL_LABELS = new Set(['a2a', 'peer_a2a', 'delegation', 'delegation_run', 'team_member', 'subagent', 'workflow']);

/**
 * v3 w3: the colleague a row hands work to, from the fields the backend names them in: a delegation's `child_agent_name`
 * (_runtime_task_runtime_row, from RuntimeTask.child_agent_name) or a team member's `member_name` (_team_member_payload).
 * `label` is no name: for a delegation it is the task type, and the message fallback builds it from an event type. An id or a
 * technical label is never returned as a name.
 */
function runtimeColleagueName(item: RuntimeSectionItemModel): string | null {
  const name = readString(item.raw, ['child_agent_name', 'member_name']);
  if (!name || COMPACT_OR_DASHED_UUID.test(name) || TECHNICAL_LABELS.has(name.toLowerCase()) || name === item.id
    || name === readString(item.raw, ['task_type'])) return null;
  return name;
}

function runtimeWaiterFromItem(
  item: RuntimeSectionItemModel,
  segment: RuntimeConsoleSegmentKey,
): RuntimeConsoleWaiterModel | null {
  if (!isWaitingRuntimeItem(item) && !isBlockedRuntimeItem(item)) return null;
  return {
    id: item.id,
    label: item.label || item.id,
    status: item.userBlocker?.status || item.status || item.state || 'waiting',
    segment,
    runtimeKind: item.runtimeKind,
    summary: item.summary,
    childSessionId: item.childSessionId,
    enterable: item.enterable,
    userBlocker: item.userBlocker ?? null,
    colleagueName: runtimeColleagueName(item),
  };
}

function runtimeWaitersFromItem(
  item: RuntimeSectionItemModel,
  segment: RuntimeConsoleSegmentKey,
): RuntimeConsoleWaiterModel[] {
  const nestedWaiters = [
    ...item.members,
    ...item.steps,
    ...item.leafCalls,
  ].flatMap((child) => runtimeWaitersFromItem(child, segment));
  if (nestedWaiters.length > 0) return nestedWaiters;
  const waiter = runtimeWaiterFromItem(item, segment);
  return waiter ? [waiter] : [];
}

function buildRuntimeConsoleWaiters(runtimeSections: RuntimeSectionsModel): RuntimeConsoleWaiterModel[] {
  return [
    ...runtimeSections.agentTeams.flatMap((item) => runtimeWaitersFromItem(item, 'team')),
    ...runtimeSections.peerA2A.flatMap((item) => runtimeWaitersFromItem(item, 'a2a')),
    ...runtimeSections.subagents.flatMap((item) => runtimeWaitersFromItem(item, 'workers')),
    ...runtimeSections.workflows.flatMap((item) => runtimeWaitersFromItem(item, 'workflow')),
    ...[
      ...runtimeSections.background,
      ...runtimeSections.runs,
    ].flatMap((item) => runtimeWaitersFromItem(item, 'activity')),
  ];
}

function buildRuntimeConsoleModel(
  runtimeSections: RuntimeSectionsModel,
  metrics: RuntimeMetricModel & { runningCount: number; totalCount: number },
): RuntimeConsoleModel {
  const team = runtimeConsoleGroup(runtimeSections.agentTeams);
  const peerA2A = runtimeConsoleGroup(runtimeSections.peerA2A);
  const workers = runtimeConsoleGroup(runtimeSections.subagents);
  const workflow = runtimeConsoleGroup(runtimeSections.workflows);
  const activityItems = [
    ...runtimeSections.background,
    ...runtimeSections.notifications,
    ...runtimeSections.runs,
  ];
  const activityBase = runtimeConsoleGroup(activityItems);
  const activity: RuntimeConsoleActivityModel = {
    ...activityBase,
    background: runtimeSections.background,
    notifications: runtimeSections.notifications,
    runs: runtimeSections.runs,
    raw: runtimeSections.raw,
  };

  const operationalItems = [
    ...runtimeSections.agentTeams.flatMap((item) => flattenRuntimeItems([item])),
    ...runtimeSections.peerA2A.flatMap((item) => flattenRuntimeItems([item])),
    ...runtimeSections.subagents.flatMap((item) => flattenRuntimeItems([item])),
    ...runtimeSections.workflows.flatMap((item) => flattenRuntimeItems([item])),
    ...runtimeSections.background.flatMap((item) => flattenRuntimeItems([item])),
    ...runtimeSections.runs.flatMap((item) => flattenRuntimeItems([item])),
  ];
  const runningCount = operationalItems.filter(isRunningRuntimeItem).length;
  const waiters = buildRuntimeConsoleWaiters(runtimeSections);
  const waitingCount = waiters.filter((waiter) => isWaitingStatusText(String(waiter.status || '').toLowerCase())).length;
  const blockedCount = waiters.filter((waiter) => isBlockedStatusText(String(waiter.status || '').toLowerCase())).length;
  const defaultSegment: RuntimeConsoleSegmentKey = hasActiveRuntimeItem(runtimeSections.peerA2A)
    ? 'a2a'
    : hasActiveRuntimeItem(runtimeSections.workflows)
      ? 'workflow'
      : hasActiveRuntimeItem(runtimeSections.agentTeams)
        ? 'team'
        : hasActiveRuntimeItem(runtimeSections.subagents)
          ? 'workers'
          : hasActiveRuntimeItem([...runtimeSections.background, ...runtimeSections.runs])
            ? 'activity'
            : peerA2A.count > 0
              ? 'a2a'
              : team.count > 0
                ? 'team'
                : workers.count > 0
                  ? 'workers'
                  : workflow.count > 0
                    ? 'workflow'
                    : 'activity';

  const segmentModel = (
    key: RuntimeConsoleSegmentKey,
    label: string,
    group: RuntimeConsoleGroupModel,
  ): RuntimeConsoleSegmentModel => ({
    key,
    label,
    count: group.count,
    runningCount: group.runningCount,
    waitingCount: group.waitingCount,
    blockedCount: group.blockedCount,
  });
  const segments: RuntimeConsoleSegmentModel[] = [
    segmentModel('team', 'Team', team),
    segmentModel('a2a', 'A2A', peerA2A),
    segmentModel('workers', 'Workers', workers),
    segmentModel('workflow', 'Workflow', workflow),
    segmentModel('activity', 'Activity', activityBase),
  ];

  return {
    defaultSegment,
    summary: {
      state: runtimeConsoleState({ runningCount, waitingCount, blockedCount }),
      totalCount: team.count + peerA2A.count + workers.count + workflow.count + activity.count,
      runningCount,
      waitingCount,
      blockedCount,
      elapsedLabel: metrics.elapsedLabel,
      tokenLabel: metrics.tokenLabel,
      toolUseLabel: metrics.toolUseLabel,
    },
    segments,
    waiters,
    team,
    peerA2A,
    workers,
    workflow,
    activity,
  };
}

function normalizeSessionWindowStatus(status: unknown): SessionWindowStatus {
  if (status === 'idle' || !status) return 'idle';
  if (status === 'blocked') return 'blocked';
  const display = runtimeStatusKey(status);
  return display === 'done' ? 'completed' : display === 'stopped' ? 'cancelled' : display;
}

function sessionWindowTone(status: SessionWindowStatus): SessionWindowTone {
  if (status === 'running') return 'running';
  if (status === 'waiting') return 'waiting';
  if (status === 'blocked') return 'blocked';
  if (status === 'completed') return 'completed';
  if (status === 'failed' || status === 'cancelled') return 'failed';
  return 'neutral';
}

export function buildSessionWindowModel(
  session?: Record<string, unknown> | null,
  activeRunStatus?: string | null,
): SessionWindowModel | null {
  if (!session) return null;
  const metadata = asRecord(session.transcript_metadata_json) ?? asRecord(session.metadata_json) ?? asRecord(session.metadata) ?? {};
  const sessionRuntimeIdentity = [session.source_channel, session.runtime_source, session.session_kind]
    .map((value) => String(value || '').toLowerCase())
    .join(' ');
  const kind: SessionWindowKind = sessionRuntimeIdentity.includes('team_member') || (metadata.team_id && metadata.member_name)
    ? 'team_member'
    : sessionRuntimeIdentity.includes('delegation_run') || sessionRuntimeIdentity.includes('a2a') || sessionRuntimeIdentity.includes('delegation')
      ? 'peer_a2a'
      : sessionRuntimeIdentity.includes('subagent')
        ? 'subagent'
        : sessionRuntimeIdentity.includes('workflow')
          ? 'workflow'
          : sessionRuntimeIdentity.includes('background')
            ? 'background'
            : 'main';
  const id = readString(session, ['id', 'chat_session_id', 'session_id'], 'session');
  const memberName = readString(metadata, ['member_name', 'name'], '') || readString(session, ['member_name'], '');
  const label = memberName || sessionTitleForUser(session, id).split('/').pop()?.trim() || id;
  const status = normalizeSessionWindowStatus(activeRunStatus || session.status);
  const metrics = readRuntimeMetrics({ ...session, ...metadata });
  return {
    id,
    kind,
    label,
    status,
    selected: true,
    activeTabLabel: kind === 'team_member' ? `Agent: ${label}` : kind === 'peer_a2a' ? `A2A: ${label}` : label,
    tabTone: sessionWindowTone(status),
    teamId: readString(metadata, ['team_id'], '') || undefined,
    memberId: readString(metadata, ['member_id'], '') || readString(session, ['member_id'], '') || undefined,
    sessionId: id,
    runtimeTaskId: readString(metadata, ['runtime_task_id'], '') || readString(session, ['runtime_task_id'], '') || undefined,
    elapsedSeconds: metrics.elapsedSeconds ?? undefined,
    tokenCount: metrics.tokenCount ?? undefined,
    toolUseCount: metrics.toolUseCount ?? undefined,
    lastActivityLabel: metrics.lastActivityLabel ?? undefined,
    metrics,
  };
}

export function buildCheckpointTimelineNodes(
  sessionIndex?: SessionIndex | null,
  branchLineage?: Array<{ id: unknown; parent_session_id?: unknown }> | null,
): CheckpointTimelineNode[] {
  const checkpoints = Array.isArray(sessionIndex?.checkpoints) ? sessionIndex.checkpoints : [];
  let currentHeadIndex = -1;
  checkpoints.forEach((checkpoint, index) => {
    const record = checkpoint as Record<string, unknown>;
    if (!record.compacted && !record.compacted_scope) currentHeadIndex = index;
  });
  const branchIds = (branchLineage || [])
    .filter((row) => row.parent_session_id)
    .map((row) => String(row.id));
  return checkpoints.map((checkpoint, index) => {
    const record = checkpoint as Record<string, unknown>;
    const checkpointEventId = readString(record, ['checkpoint_event_id', 'event_id', 'id'], `checkpoint-${index + 1}`);
    const compacted = Boolean(record.compacted || record.compacted_scope);
    return {
      id: checkpointEventId,
      sequence: readNumber(record, ['sequence', 'turn_index']) ?? index + 1,
      label: readString(record, ['label', 'checkpoint_kind', 'kind', 'role', 'id'], checkpointEventId),
      state: compacted ? 'compacted_scope' : (index === currentHeadIndex ? 'current_head' : 'past'),
      checkpointEventId,
      branchSessionIds: index === 0 ? branchIds : [],
      compacted: compacted || undefined,
    };
  });
}

export function buildWorkflowRunWindowModel(workflow: RuntimeSectionItemModel): WorkflowRunWindowModel {
  const workflowControlSource = { ...workflow.raw, ...(workflow as unknown as Record<string, unknown>) };
  return {
    id: workflow.id,
    label: workflow.label || workflow.id,
    status: workflow.status || 'unknown',
    breadcrumb: 'Main > Dynamic Workflow',
    meta: [workflow.summary, workflow.metrics.elapsedLabel]
      .filter(Boolean)
      .join(' · '),
    childSessionId: workflow.childSessionId,
    metrics: workflow.metrics,
    controls: normalizeWorkflowControls(workflowControlSource),
    steps: workflow.steps,
    leafCalls: workflow.leafCalls,
    raw: workflow,
  };
}

export function buildSessionRightPanelModel({
  messages,
  sessionWorkbench,
  activeSession,
  activeRunStatus,
  activeRunId,
  presentationStatus,
}: {
  messages: AgentChatMessage[];
  sessionWorkbench?: SessionWorkbench | Record<string, unknown> | null;
  activeSession?: Record<string, unknown> | null;
  activeRunStatus?: string | null;
  activeRunId?: string | null;
  presentationStatus?: SessionWorkbenchStatus | null;
}): SessionRightPanelModel {
  const workbenchRecord = asRecord(sessionWorkbench) ?? null;
  const canonicalRuntimeSections = asRecord(workbenchRecord?.runtime_sections);
  const evidenceRuntimeSections = mergeRuntimeSections(
    buildRuntimeSectionsModel(workbenchRecord),
    runtimeSectionsFromMessages(messages),
    canonicalRuntimeSections,
  );
  const presentationRunStatus = presentationStatus && presentationStatus !== 'idle' ? presentationStatus : null;
  const selectedSession = activeSession ?? asRecord(workbenchRecord?.session);
  const selectedSessionId = readString(selectedSession ?? {}, ['id', 'chat_session_id', 'session_id'], 'session');
  const durableSessionWindow = buildSessionWindowModel(selectedSession, activeRunStatus);
  const currentRunId = normalizeSessionRunId(activeRunId);
  const durableRuntimeSections = buildRuntimeSectionsSummary({ ...evidenceRuntimeSections,
    runs: evidenceRuntimeSections.runs.map(run => presentationRunStatus && currentRunId
      && isSameSessionRunId(readString(run.raw, ['runtime_task_id', 'id'], run.id), currentRunId)
      ? { ...run, status: presentationRunStatus === 'complete' ? 'completed' : presentationRunStatus,
      state: presentationRunStatus, userBlocker: presentationRunStatus === 'waiting' ? run.userBlocker : null } : run),
  });
  const presentationRun = presentationRunStatus && selectedSession && durableSessionWindow?.kind === 'main'
    && ['running', 'waiting'].includes(runtimeStatusKey(presentationRunStatus))
    && durableRuntimeSections.runs.length === 0
    ? normalizeRuntimeSectionItem({ id: `${selectedSessionId}:presentation-run`,
        label: readString(selectedSession, ['title', 'name'], selectedSessionId), status: presentationRunStatus,
        runtime_kind: 'session_run', enterable: false, presentation_only: true, session_id: selectedSessionId }, 0, 'session_run')
    : null;
  const runtimeSections = presentationRun
    ? buildRuntimeSectionsSummary({
        agentTeams: durableRuntimeSections.agentTeams,
        peerA2A: durableRuntimeSections.peerA2A,
        subagents: durableRuntimeSections.subagents,
        workflows: durableRuntimeSections.workflows,
        background: durableRuntimeSections.background,
        notifications: durableRuntimeSections.notifications,
        runs: [...durableRuntimeSections.runs, presentationRun],
        raw: durableRuntimeSections.raw,
      })
    : durableRuntimeSections;
  const runtimeTables = buildRuntimeSectionModels(runtimeSections);
  const sectionByKey = new Map(runtimeTables.map((section) => [section.key, section]));
  const fallbackSection = (key: RuntimeSectionName) => runtimeSectionModel(key, []);
  const sessionRunTaskIds = new Set<string>(
    (runtimeSections.runs || [])
      .map((item) => String((item.raw as Record<string, unknown> | undefined)?.runtime_task_id ?? item.id ?? ''))
      .filter((value): value is string => Boolean(value)),
  );
  const workspaceDocuments = buildWorkspaceDocumentsModel(messages, sessionRunTaskIds, selectedSessionId);
  const runtimeMetrics = aggregateRuntimeMetrics(runtimeSections);
  return {
    workspaceDocuments,
    runtimeSections,
    runtimeTables,
    runtimeConsole: buildRuntimeConsoleModel(runtimeSections, runtimeMetrics),
    runtimeMetrics,
    context: asRecord(workbenchRecord?.context_policy),
    governance: asRecord(workbenchRecord?.permission_profile),
    commands: asRecord(workbenchRecord?.controls),
    runs: sectionByKey.get('runs') ?? fallbackSection('runs'),
    team: sectionByKey.get('agent_teams') ?? fallbackSection('agent_teams'),
    peerA2A: sectionByKey.get('peer_a2a') ?? fallbackSection('peer_a2a'),
    subagents: sectionByKey.get('subagents') ?? fallbackSection('subagents'),
    workflow: sectionByKey.get('workflows') ?? fallbackSection('workflows'),
    artifacts: workspaceDocuments,
    raw: sectionByKey.get('raw') ?? fallbackSection('raw'),
    sessionWindow: durableSessionWindow?.kind === 'main' && presentationRunStatus
      ? buildSessionWindowModel(selectedSession, presentationRunStatus)
      : durableSessionWindow,
  };
}

function messageId(message: AgentChatMessage, fallback: string): string {
  return message.id || fallback;
}

function getSessionTitle(activeSession?: Record<string, unknown> | null): string {
  // B5: an untitled conversation reads as 新对话/New conversation, not "Untitled
  // session". The localized placeholder is display-only and lives in the header
  // chrome (this model is locale-free); '' means "show the placeholder there".
  return sessionTitleForUser(activeSession, '');
}

function getSessionId(activeSession?: Record<string, unknown> | null): string | null {
  const raw = activeSession?.id;
  return raw == null ? null : String(raw);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function compactTokenCount(value: number | null): string | null {
  if (value === null) return null;
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (Math.abs(value) >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(value);
}

function isRunningTaskReadStop(message: AgentChatMessage): boolean {
  return message.sessionItem?.kind === 'runtime_failure'
    && message.sessionItem.payload?.failure_code === 'identical_running_task_read';
}

function getHeaderStatus(
  cells: ThreadTimelineCell[],
  isWaiting: boolean,
  isStreaming: boolean,
  activeRunStatus?: string | null,
  runtimePhase?: string,
): SessionWorkbenchStatus {
  const lastRun = [...cells].reverse().find((cell): cell is Extract<ThreadTimelineCell, { kind: 'active_run' }> => cell.kind === 'active_run');
  if (lastRun?.timeline.status === 'blocked' && (activeRunStatus || isWaiting || isStreaming)) return 'waiting';
  if (activeRunStatus) {
    const status = runtimeStatusKey(activeRunStatus);
    return status === 'done' ? 'complete' : status === 'stopped' ? 'cancelled' : status;
  }
  if (isWaiting) return 'running';
  if (isStreaming) return 'streaming';
  for (let index = cells.length - 1; index >= 0; index -= 1) {
    const cell = cells[index];
    if (cell.kind === 'user_turn') {
      if (cell.message.sendState === 'failed' && index === cells.length - 1) return 'idle';
      break;
    }
    if (cell.kind === 'assistant_final') return 'complete';
    if (
      cell.kind === 'boundary'
      && cell.message.sessionItem?.scope?.level === 'run'
      && ((cell.message.sessionItem.kind === 'runtime_failure' && !isRunningTaskReadStop(cell.message))
        || (cell.message.sessionItem.kind === 'run'
          && (cell.message.sessionItem.lifecycle === 'failed'
            || cell.message.sessionItem.lifecycle === 'needs_reconciliation')))
    ) return 'failed';
  }
  if (lastRun?.timeline.status === 'blocked') return 'waiting';
  if (lastRun?.timeline.status === 'failed') return 'failed';
  if (lastRun?.timeline.status === 'running') return 'running';
  if (runtimePhase === 'cancelled') return 'cancelled';
  if (lastRun?.timeline.status === 'interrupted') return 'failed';
  if (lastRun?.timeline.status === 'cancelled') return 'cancelled';
  if (cells.length > 0) return 'complete';
  return 'idle';
}

function currentHeaderRun(
  cells: ThreadTimelineCell[], sessionId: string | null, activeRunId: string | null, activeRunStatus?: string | null,
  workbenchRun?: Record<string, unknown> | null,
): { runId: string | null; lifecycle: string } | null {
  const workbenchRunId = readString(workbenchRun ?? {}, ['runtime_task_id', 'id'], '');
  const workbenchRunStatus = readString(workbenchRun ?? {}, ['status'], '');
  for (let index = cells.length - 1; index >= 0; index -= 1) {
    const cell = cells[index];
    if (cell.kind === 'user_turn') break;
    if (cell.kind !== 'boundary') continue;
    const item = cell.message.sessionItem;
    if ((item?.kind === 'run' || item?.kind === 'runtime_failure') && item.scope?.level === 'run'
      && item.scope.session_id === sessionId
      && (!activeRunId || isSameSessionRunId(item.scope.run_id, activeRunId))) {
      if ((item.kind === 'runtime_failure' || CANONICAL_RUN_TERMINAL_LIFECYCLES.has(item.lifecycle))
        && workbenchRunId && !isSameSessionRunId(item.scope.run_id, workbenchRunId)
        && ['running', 'waiting'].includes(runtimeStatusKey(workbenchRunStatus))) {
        return { runId: workbenchRunId, lifecycle: workbenchRunStatus };
      }
      return { runId: item.scope.run_id, lifecycle: terminalRuntimePhaseForSessionEvent(item.kind, item.lifecycle, item.payload) === 'awaiting_approval'
        ? 'waiting' : item.kind === 'runtime_failure' ? isRunningTaskReadStop(cell.message) ? 'completed' : 'failed'
        : CANONICAL_RUN_TERMINAL_LIFECYCLES.has(item.lifecycle) || item.lifecycle === 'waiting'
          ? item.lifecycle : activeRunStatus || item.lifecycle };
    }
  }
  return activeRunStatus && (activeRunId || runtimeStatusKey(activeRunStatus) === 'failed')
    ? { runId: activeRunId, lifecycle: activeRunStatus } : null;
}

function normalizedActiveRunStatus(status?: string | null): string | null {
  const value = String(status || '').trim().toLowerCase();
  if (!value) return null;
  if (value === 'idle') return null;
  if (value === 'completed' || value === 'complete' || value === 'done' || value === 'succeeded' || value === 'success') return null;
  if (value === 'cancelled' || value === 'canceled' || value === 'killed') return null;
  return value;
}

function latestUserMessageIndex(messages: AgentChatMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === 'user') return index;
  }
  return -1;
}

function hasAssistantAnswerAfterLatestUser(messages: AgentChatMessage[]): boolean {
  const latestUserIndex = latestUserMessageIndex(messages);
  return messages.some((message, index) => index > latestUserIndex && isRenderableAssistantAnswer(message));
}

function mainTurnActiveRunStatus(input: BuildThreadTimelineInput, cells: ThreadTimelineCell[]): string | null {
  const activeRunStatus = normalizedActiveRunStatus(input.activeRunStatus || input.runtimePhase);
  if (!activeRunStatus || activeRunStatus === 'failed') return activeRunStatus;
  if (input.isWaiting || input.isStreaming) return activeRunStatus;
  if (hasOpenRunCell(cells)) return activeRunStatus;
  return hasAssistantAnswerAfterLatestUser(input.messages) ? null : activeRunStatus;
}

function isCanonicalSessionProcessItem(message: AgentChatMessage): boolean {
  const kind = message.sessionItem?.kind;
  if (!kind) return false;
  return kind.startsWith('assistant_')
    || kind.startsWith('tool_')
    || kind.startsWith('file_')
    || kind.startsWith('memory_')
    || kind.startsWith('skill_')
    || kind.startsWith('workflow_')
    || kind.startsWith('a2a_')
    || kind === 'mcp_call'
    || kind === 'web_search'
    || kind === 'image_view'
    || kind === 'code_execution'
    || kind === 'context_source'
    || kind === 'context_compaction'
    || kind === 'subagent'
    || kind === 'hook'
    || kind === 'approval'
    || kind === 'user_question';
}

function isCanonicalSessionPresentationInternalItem(message: AgentChatMessage): boolean {
  // `result_commit` is round-level delivery bookkeeping. It remains in the
  // canonical transcript/operator evidence, but is neither model work nor a
  // user-facing conversation boundary.
  return message.sessionItem?.kind === 'result_commit';
}

function assistantReasoningStepMessage(message: AgentChatMessage): AgentChatMessage {
  return {
    ...message,
    id: message.id ? `${message.id}:reasoning` : message.id,
    content: '',
  };
}

function assistantAnswerMessage(message: AgentChatMessage): AgentChatMessage {
  return {
    ...message,
    thinking: '',
  };
}

function buildRunCell(
  runIndex: number,
  sourceMessages: Array<{ message: AgentChatMessage; index: number }>,
  answer?: { message: AgentChatMessage; index: number },
  activeRun = false,
  turnStartedAt?: string,
  delegationReceiptExpected = true,
): Extract<ThreadTimelineCell, { kind: 'active_run' }> {
  const sources = [...sourceMessages];
  for (const message of answer?.message.runSourceMessages || []) {
    const id = message.sessionItem?.id || message.id;
    if (!sources.some(entry => (entry.message.sessionItem?.id || entry.message.id) === id)) {
      sources.push({ message, index: answer!.index });
    }
  }
  sourceMessages = sources;
  const canonicalAssistantTextPresent = sourceMessages.some(
    ({ message }) => message.sessionItem?.kind === 'assistant_text',
  );
  const visibleSourceMessages = canonicalAssistantTextPresent
    ? sourceMessages.filter(({ message }) => !isStreamingAssistantMessage(message))
    : sourceMessages;
  const timeline = buildRunTimelineFromMessages(
    visibleSourceMessages.map((entry) => entry.message),
    { answer: answer?.message, activeRun, turnStartedAt, delegationReceiptExpected },
  );
  const runId = messageRunId(answer?.message)
    ?? visibleSourceMessages.map((entry) => messageRunId(entry.message)).find((value): value is string => Boolean(value));
  // The final answer renders as its own message right below the block; an
  // in-run prose copy with the same bytes is marked so the renderer drops the
  // repeat — it neither renders nor counts toward the block's rows (X2 A).
  const markedSteps = answer
    ? markStepsRepeatingAnswer(timeline.steps, answer.message)
    : timeline.steps;
  return {
    kind: 'active_run',
    id: `run-${runIndex}-${sourceMessages[0]?.index ?? answer?.index ?? 0}`,
    ...(runId ? { runId } : {}),
    timeline: answer
      ? {
          ...timeline,
          steps: markedSteps,
          answerMessageId: messageId(answer.message, `assistant-${answer.index}`),
        }
      : timeline,
    sourceMessages: visibleSourceMessages,
  };
}

/** Mark only the run's last assistant_text prose step whose display text is
 * byte-identical to the final answer. Commentary, report_progress notes and
 * anything carrying a toolCallId stay visible even if the text matches
 * (X1-r2 ruling 3). When a later identical assistant_text arrives, the
 * earlier copy's flag is cleared so only the final copy hides
 * (X1-r3 ruling 10 note 2). */
function markStepsRepeatingAnswer(steps: RunStepSnapshot[], answer: AgentChatMessage): RunStepSnapshot[] {
  const answerText = assistantReplyForDisplay(answer.content || '').trim();
  if (!answerText) return steps;
  let lastIndex = -1;
  steps.forEach((step, index) => {
    if (step.kind === 'prose' && !step.toolCallId) lastIndex = index;
  });
  if (lastIndex < 0) return steps;
  const last = steps[lastIndex];
  const lastText = assistantReplyForDisplay(typeof last.details === 'string' ? last.details : '').trim();
  if (lastText !== answerText) return steps;
  return steps.map((step, index) => (index === lastIndex
    ? { ...step, repeatsAnswer: true }
    : step.repeatsAnswer ? { ...step, repeatsAnswer: false } : step));
}

function hasOpenRunCell(cells: ThreadTimelineCell[]): boolean {
  return cells.some((cell) => (
    cell.kind === 'active_run' &&
    (cell.timeline.status === 'running' || cell.timeline.status === 'blocked')
  ));
}

const LIVE_RUN_PHASES: ReadonlySet<string> = new Set([
  'queued',
  'resuming',
  'starting',
  'thinking',
  'responding',
  'tool_running',
  'hook_evaluating',
  'compacting',
  'awaiting_approval',
  'awaiting_budget',
  'summarizing',
  'continuation_gap',
]);

const WAITING_HEADER_PHASES: ReadonlySet<string> = new Set([
  'awaiting_approval',
  'awaiting_budget',
]);

function livePhaseHeaderStatus(phase: string): SessionWorkbenchStatus {
  if (WAITING_HEADER_PHASES.has(phase)) return 'waiting';
  if (phase === 'responding') return 'streaming';
  return 'running';
}

function liveRunPhase(input: BuildThreadTimelineInput): string | null {
  const phase = String(input.runtimePhase || '').trim();
  return LIVE_RUN_PHASES.has(phase) ? phase : null;
}

function buildPendingRunCell(
  input: BuildThreadTimelineInput,
  activeRunStatus: string | null,
  acceptedUserTurnPending = false,
  interruptedUserTurn = false,
): Extract<ThreadTimelineCell, { kind: 'active_run' }> | null {
  const phase = liveRunPhase(input);
  if (!input.isWaiting && !input.isStreaming && !activeRunStatus && !phase && !acceptedUserTurnPending && !interruptedUserTurn) return null;
  const waiting = Boolean(phase && WAITING_HEADER_PHASES.has(phase));
  const status: RunTimelineSnapshot['status'] = interruptedUserTurn
    ? 'interrupted'
    : activeRunStatus === 'failed' ? 'failed' : waiting ? 'blocked' : 'running';
  const title = phase === 'responding' || input.isStreaming ? 'Working' : 'Thinking';
  const latestInputIndex = latestUserMessageIndex(input.messages);
  const startedAt = latestInputIndex >= 0 && !hasAssistantAnswerAfterLatestUser(input.messages)
    ? input.messages[latestInputIndex]?.timestamp
    : undefined;
  const activeRunId = normalizeSessionRunId(input.activeRunId);
  return {
    kind: 'active_run',
    id: 'active-run-pending',
    sourceMessages: [],
    ...(activeRunId ? { runId: activeRunId } : {}),
    ...(phase ? { phase } : {}),
    timeline: {
      id: 'active-run-pending',
      status,
      startedAt,
      steps: interruptedUserTurn || waiting ? [] : [
        {
          id: 'active-run-pending-step',
          kind: 'reasoning',
          title,
          status,
          visibility: 'visible',
        },
      ],
    },
  };
}

function keepProcessRunActive(
  cells: ThreadTimelineCell[],
  input: BuildThreadTimelineInput,
  activeRunStatus: string | null,
  terminalDeliveryPending: boolean,
  delegationReceiptExpected: boolean,
): boolean {
  const phase = liveRunPhase(input);
  if (!input.isWaiting && !input.isStreaming && !activeRunStatus && !phase && !terminalDeliveryPending) return false;
  const activeRunId = normalizeSessionRunId(input.activeRunId);
  let index = cells.length - 1;
  while (index >= 0 && cells[index]?.kind === 'boundary') index -= 1;
  if (activeRunId) {
    const runIndex = cells.findIndex(cell => cell.kind === 'active_run' && isSameSessionRunId(cell.runId, activeRunId));
    if (runIndex >= 0) index = runIndex;
  }
  const cell = cells[index];
  if (!cell || cell.kind !== 'active_run' || cell.timeline.answerMessageId || cell.timeline.durationIsFinal) return false;
  const latestUserIndex = latestUserMessageIndex(input.messages);
  if (latestUserIndex < 0 || (!isSameSessionRunId(cell.runId, activeRunId) && hasAssistantAnswerAfterLatestUser(input.messages))) return false;
  if (!cell.sourceMessages.some((entry) => entry.index > latestUserIndex)) return false;
  if (activeRunId && cell.runId && !isSameSessionRunId(cell.runId, activeRunId)) return false;

  // Rebuild the identified run with live-run authority so genuinely non-terminal
  // steps stay running; without that authority the honest interrupted state
  // (frozen duration, no live stopwatch) is preserved.
  const rebuilt = buildRunTimelineFromMessages(
    cell.sourceMessages.map((entry) => entry.message),
    { activeRun: true, turnStartedAt: cell.timeline.startedAt, delegationReceiptExpected },
  );
  const status: RunTimelineSnapshot['status'] = activeRunStatus === 'failed'
    ? 'failed'
    : rebuilt.status === 'blocked'
      ? 'blocked'
      : 'running';
  cells[index] = {
    ...cell,
    ...(activeRunId ? { runId: activeRunId } : {}),
    ...(phase ? { phase } : {}),
    timeline: {
      ...cell.timeline,
      ...rebuilt,
      status,
      completedAt: status === 'failed' ? rebuilt.completedAt ?? cell.timeline.completedAt : undefined,
    },
  };
  return true;
}

function ensureOpenRunDisclosureContinuity(
  cells: ThreadTimelineCell[],
  input: BuildThreadTimelineInput,
): void {
  for (let index = cells.length - 1; index >= 0; index -= 1) {
    const cell = cells[index];
    if (cell.kind !== 'active_run') continue;
    if (cell.timeline.status !== 'running' && cell.timeline.status !== 'blocked') continue;
    // X2 r2 D: a mid-load cell with unknown totals renders nothing — its
    // fabricated placeholder row must not appear either.
    if (cell.totalsUnknown) continue;
    if (cell.timeline.steps.some((step) => step.presentation !== 'external')) return;

    const title = cell.timeline.status === 'blocked'
      ? 'Waiting for input'
      : cell.phase === 'responding' || input.isStreaming
        ? 'Working'
        : 'Thinking';
    cells[index] = {
      ...cell,
      timeline: {
        ...cell.timeline,
        steps: [
          ...cell.timeline.steps,
          {
            id: `${cell.timeline.id}:disclosure-continuity`,
            kind: 'reasoning',
            title,
            status: cell.timeline.status,
            visibility: 'visible',
            presentation: cell.timeline.status === 'blocked' ? 'surface' : 'process',
          },
        ],
      },
    };
    return;
  }
}

function buildCells(messages: AgentChatMessage[], delegationReceiptExpected: boolean): ThreadTimelineCell[] {
  const cells: ThreadTimelineCell[] = [];
  const pendingRun: Array<{ message: AgentChatMessage; index: number }> = [];
  const answeredRuns = new Map<string, Extract<ThreadTimelineCell, { kind: 'active_run' }>>();
  let runIndex = 0;
  let turnStartedAt: string | undefined;
  let turnHasRun = false;
  let turnTerminalSequence: number | undefined;
  const terminalSequences = new Map<string, number>();
  const stoppedRuns = new Set<string>();
  for (const message of messages) {
    const runId = messageRunId(message);
    if (runId && isCanonicalRunTerminal(message)) {
      const item = message.sessionItem!;
      terminalSequences.set(runId, Math.min(terminalSequences.get(runId) ?? Infinity, item.terminalSequence ?? item.last_sequence));
      if (['cancelled', 'killed'].includes(item.lifecycle)) stoppedRuns.add(runId);
    }
  }

  const flushRun = () => {
    if (pendingRun.length === 0) return;
    cells.push(buildRunCell(runIndex, [...pendingRun], undefined, false, turnHasRun ? undefined : turnStartedAt, delegationReceiptExpected));
    turnHasRun = true;
    runIndex += 1;
    pendingRun.length = 0;
  };

  const pushAnsweredRun = (
    sourceMessages: Array<{ message: AgentChatMessage; index: number }>,
    answer: { message: AgentChatMessage; index: number },
  ) => {
    const runCell = buildRunCell(runIndex, sourceMessages, answer, false, turnHasRun ? undefined : turnStartedAt, delegationReceiptExpected);
    turnHasRun = true;
    cells.push(runCell, {
      kind: 'assistant_final',
      id: messageId(answer.message, `assistant-${answer.index}`),
      message: answer.message,
      index: answer.index,
    });
    if (runCell.runId) answeredRuns.set(runCell.runId, runCell);
    runIndex += 1;
    pendingRun.length = 0;
  };

  const appendLateProcessToAnsweredRun = (message: AgentChatMessage, index: number): boolean => {
    const runId = messageRunId(message);
    const runCell = runId ? answeredRuns.get(runId) : undefined;
    if (!runCell) return false;
    runCell.sourceMessages.push({ message, index });
    runCell.timeline.steps.push(...buildRunTimelineFromMessages([message], { delegationReceiptExpected }).steps);
    if (runCell.timeline.answerMessageId) {
      const answered = messages
        .map((source, index) => ({ message: source, index }))
        .find(({ message, index }) => (
          isRenderableAssistantAnswer(message)
          && messageId(message, `assistant-${index}`) === runCell.timeline.answerMessageId
        ));
      if (answered) {
        runCell.timeline.steps = markStepsRepeatingAnswer(runCell.timeline.steps, answered.message);
      }
    }
    runCell.timeline.summary = buildRunAggregateSummary(runCell.timeline.steps);
    return true;
  };

  messages.forEach((message, index) => {
    const runId = messageRunId(message);
    const pendingRunId = pendingRun.map(entry => messageRunId(entry.message)).find(Boolean);
    if (runId && pendingRunId && !isSameSessionRunId(runId, pendingRunId)) flushRun();
    if (isRenderableAssistantAnswer(message)) {
      if (message.thinking?.trim()) {
        const answerMessage = assistantAnswerMessage(message);
        const sourceMessages = [
          ...pendingRun,
          { message: assistantReasoningStepMessage(message), index },
        ];
        pushAnsweredRun(sourceMessages, { message: answerMessage, index });
        return;
      }
      if (pendingRun.length > 0) {
        pushAnsweredRun([...pendingRun], { message, index });
        return;
      }
      if (messageRunId(message)) {
        pushAnsweredRun([], { message, index });
        return;
      }
      cells.push({
        kind: 'assistant_final',
        id: messageId(message, `assistant-${index}`),
        message,
        index,
      });
      return;
    }

    if (isCanonicalSessionPresentationInternalItem(message)) return;

    const sessionCompaction = !runId && message.threadItem?.metadata?.manual === true
      && (message.eventType === 'session_compact' || message.sessionItem?.kind === 'context_compaction');
    const firstSequence = message.sessionItem?.first_sequence ?? message.threadItem?.sequence;
    const metadata = message.threadItem?.metadata || message.sessionItem?.payload || {};
    const lateStopResult = runId && stoppedRuns.has(runId) && (
      (['runtime_action_failed', 'child_session'].includes(message.eventType || '')
        && (metadata.action_kind === 'a2a_delegation' || String(metadata.reason || '').startsWith('delegation_'))
        && ['cancelled', 'killed', 'canceled'].includes(message.eventStatus || ''))
      || (message.eventType === 'agent_task_notification'
        && (metadata.runtime_result_integration_page === true || metadata.task_type === 'runtime_result_integration')));
    const afterTerminal = !lateStopResult && firstSequence != null && firstSequence > (runId
      ? terminalSequences.get(runId) ?? Infinity : turnTerminalSequence ?? Infinity);
    if (!sessionCompaction && !afterTerminal && (
      isStreamingAssistantMessage(message)
      || isCanonicalSessionProcessItem(message)
      || isDisclosureStepMessage(message)
    )) {
      if (runId) turnTerminalSequence = terminalSequences.get(runId);
      if (!appendLateProcessToAnsweredRun(message, index)) pendingRun.push({ message, index });
      return;
    }

    flushRun();
    if (message.role === 'user') {
      answeredRuns.clear();
      turnStartedAt = message.timestamp;
      turnHasRun = false;
      turnTerminalSequence = undefined;
      cells.push({
        kind: 'user_turn',
        id: messageId(message, `user-${index}`),
        message,
        index,
      });
      return;
    }

    if (message.role === 'event' || afterTerminal) {
      if (message.sessionItem?.kind === 'run' || isCanonicalRunTerminal(message)) turnTerminalSequence = terminalSequences.get(runId!);
      if (isCanonicalRunTerminal(message)
        && !cells.some(cell => cell.kind === 'active_run' && isSameSessionRunId(cell.runId, messageRunId(message)))) {
        cells.push(buildRunCell(runIndex++, [{ message, index }], undefined, false, turnStartedAt, delegationReceiptExpected));
      }
      cells.push({
        kind: 'boundary',
        id: messageId(message, `boundary-${index}`),
        title: message.threadItem?.item_type || message.eventTitle || message.eventType || 'Session event',
        summary: message.content || message.eventReason || message.eventNextStep,
        message,
        index,
      });
    }
  });

  flushRun();
  return cells;
}

function processCellTurnId(
  cell: Extract<ThreadTimelineCell, { kind: 'active_run' }>,
): string | null {
  for (const { message } of cell.sourceMessages) {
    const scope = message.sessionItem?.scope;
    const scopedTurnId = scope && 'turn_id' in scope ? scope.turn_id : null;
    const turnId = scopedTurnId || message.eventTurnId || message.threadItem?.turn_id;
    if (typeof turnId === 'string' && turnId.trim()) return turnId.trim();
  }
  return null;
}

function processCellsShareTurn(
  current: Extract<ThreadTimelineCell, { kind: 'active_run' }>,
  next: Extract<ThreadTimelineCell, { kind: 'active_run' }>,
): boolean {
  if (current.runId && next.runId && !isSameSessionRunId(current.runId, next.runId)) return false;
  const currentTurnId = processCellTurnId(current);
  const nextTurnId = processCellTurnId(next);
  if (currentTurnId && nextTurnId) return currentTurnId === nextTurnId;
  return !current.runId || !next.runId || isSameSessionRunId(current.runId, next.runId);
}

function mergeProcessCells(
  current: Extract<ThreadTimelineCell, { kind: 'active_run' }>,
  next: Extract<ThreadTimelineCell, { kind: 'active_run' }>,
  messages: AgentChatMessage[],
  turnStartedAt?: string,
  delegationReceiptExpected = true,
): Extract<ThreadTimelineCell, { kind: 'active_run' }> {
  const sources = new Map<string | number, { message: AgentChatMessage; index: number }>();
  const toolContentSize = (message: AgentChatMessage) => JSON.stringify([
    message.toolName, message.toolArgs, message.toolResult, message.toolRawResult, message.toolMeta, message.artifacts,
  ]).length;
  for (const entry of [...current.sourceMessages, ...next.sourceMessages]) {
    const key = entry.message.sessionItem?.id || entry.message.id || entry.index;
    const existing = sources.get(key);
    if (!existing || toolContentSize(entry.message) >= toolContentSize(existing.message)) sources.set(key, entry);
  }
  const sourceMessages = [...sources.values()];
  const answerMessageId = next.timeline.answerMessageId || current.timeline.answerMessageId;
  const answer = answerMessageId
    ? messages
        .map((message, index) => ({ message, index }))
        .find(({ message, index }) => (
          isRenderableAssistantAnswer(message)
          && messageId(message, `assistant-${index}`) === answerMessageId
        ))
    : undefined;
  const merged = buildRunCell(0, sourceMessages, answer, false, turnStartedAt, delegationReceiptExpected);
  return {
    ...merged,
    id: current.id,
  };
}

function coalesceProcessCellsByUserTurn(
  cells: ThreadTimelineCell[],
  messages: AgentChatMessage[],
  delegationReceiptExpected: boolean,
): ThreadTimelineCell[] {
  const coalesced: ThreadTimelineCell[] = [];
  const processIndexByRunId = new Map<string, number>();
  let currentProcessIndex: number | null = null;
  let turnStartedAt: string | undefined;
  let insideAcceptedUserTurn = false;

  cells.forEach((cell) => {
    if (cell.kind === 'user_turn') {
      processIndexByRunId.clear();
      insideAcceptedUserTurn = true;
      currentProcessIndex = null;
      turnStartedAt = cell.message.timestamp;
      coalesced.push(cell);
      return;
    }
    if (cell.kind === 'assistant_final') {
      insideAcceptedUserTurn = false;
      currentProcessIndex = null;
      coalesced.push(cell);
      return;
    }
    if (cell.kind !== 'active_run') {
      coalesced.push(cell);
      return;
    }
    // Answers and file cards do not end a run's identity. Live delivery and
    // transcript replay can place more of the same run after either surface.
    const existingIndex = cell.runId ? processIndexByRunId.get(cell.runId) : undefined;
    if (existingIndex != null) {
      const existing = coalesced[existingIndex];
      if (existing.kind === 'active_run') {
        coalesced[existingIndex] = mergeProcessCells(existing, cell, messages, existing.timeline.startedAt, delegationReceiptExpected);
        return;
      }
    }
    if (cell.runId) processIndexByRunId.set(cell.runId, coalesced.length);
    if (!insideAcceptedUserTurn) {
      coalesced.push(cell);
      return;
    }
    if (currentProcessIndex == null) {
      currentProcessIndex = coalesced.length;
      coalesced.push(cell);
      return;
    }

    const current = coalesced[currentProcessIndex];
    if (current.kind !== 'active_run' || !processCellsShareTurn(current, cell)) {
      currentProcessIndex = coalesced.length;
      coalesced.push(cell);
      return;
    }

    // Canonical lifecycle boundaries remain independently available, but they
    // cannot split one accepted user turn into multiple process disclosures.
    if (cell.runId) processIndexByRunId.set(cell.runId, currentProcessIndex);
    coalesced[currentProcessIndex] = mergeProcessCells(current, cell, messages, turnStartedAt, delegationReceiptExpected);
  });

  return coalesced;
}

type ActiveRunCell = Extract<ThreadTimelineCell, { kind: 'active_run' }>;

/** A run that finished well and says so for itself: it has its own run id and its own typed duration (a cell without
 * them has no time of its own to add), and it is not live, not waiting on a colleague, not a half-loaded page. */
function isSettledDoneRun(cell: ActiveRunCell): boolean {
  const { timeline } = cell;
  return timeline.status === 'done' && Boolean(cell.runId) && timeline.durationIsFinal === true && timeline.durationMs != null
    && !cell.phase && !cell.totalsUnknown && !timeline.statusUnknown && !timeline.delegationInFlight && !timeline.phase;
}

/** Whether the conversation draws this boundary cell: the same test AgentChatSection renders it by (its own item, else
 * the one normalized from its event fields). */
function boundaryIsDrawn(cell: Extract<ThreadTimelineCell, { kind: 'boundary' }>, operatorView: boolean): boolean {
  const { message } = cell;
  if (message.eventType === 'remote_a2a_artifacts' && message.artifacts?.length) return true;
  const item = message.threadItem || normalizeThreadItemPayload({
    eventType: message.eventType, content: message.content, status: message.eventStatus, tool_name: message.toolName,
    action: message.eventAction, title: message.eventTitle, runtime_task_id: message.eventRuntimeTaskId,
    child_session_id: message.eventChildSessionId, permission_request: message.sessionPermissionRequest,
  });
  return Boolean(item) && (shouldRenderThreadItemInConversation(item!, operatorView)
    || (message.role === 'tool_call' && item!.audience === 'user' && ['tool_call', 'tool_result'].includes(item!.item_type)));
}

/** v3 w4 (contract §4/§17): settled runs that answer one member message, with nothing drawn between them (no member
 * message, no reply, no card), are one summary line with every step in order. The time is the sum of each run's own
 * typed duration, never the wall clock between them, and a run's time is added once: another cell of a run already in
 * the line joins it without adding the time again. A boundary that draws nothing (a run or turn marker) does not
 * separate runs and stays where it is; a card does, so it keeps its place between the lines. Only settled "done" runs
 * merge: a live run keeps its live line, and a stopped or failed run keeps its own line so 已停止 / 没做完 stays on the
 * run it belongs to. The merged cell carries no single run id: its record opens from its own steps. */
export function mergeSettledRunsOfOneTurn(cells: ThreadTimelineCell[], operatorView: boolean): ThreadTimelineCell[] { // exported for its unit test
  const merged: ThreadTimelineCell[] = [];
  let open = -1;
  let openRuns: string[] = [];
  for (const cell of cells) {
    if (cell.kind === 'boundary' && !boundaryIsDrawn(cell, operatorView)) { merged.push(cell); continue; }
    const settled = cell.kind === 'active_run' && isSettledDoneRun(cell);
    const head = open >= 0 ? merged[open] : undefined;
    if (cell.kind === 'active_run' && settled && head?.kind === 'active_run') {
      const again = openRuns.some(runId => isSameSessionRunId(runId, cell.runId));
      const steps = [...head.timeline.steps, ...cell.timeline.steps];
      const completedAt = [head.timeline.completedAt, cell.timeline.completedAt].filter((value): value is string => Boolean(value))
        .sort((left, right) => Date.parse(right) - Date.parse(left))[0];
      merged[open] = {
        ...head,
        ...(again ? {} : { runId: undefined }),
        sourceMessages: [...head.sourceMessages, ...cell.sourceMessages],
        timeline: {
          ...head.timeline,
          completedAt,
          durationMs: head.timeline.durationMs! + (again ? 0 : cell.timeline.durationMs!),
          steps,
          summary: buildRunAggregateSummary(steps),
          answerMessageId: cell.timeline.answerMessageId ?? head.timeline.answerMessageId,
        },
      };
      if (!again) openRuns.push(cell.runId!);
      continue;
    }
    open = settled ? merged.length : -1;
    openRuns = settled ? [(cell as ActiveRunCell).runId!] : [];
    merged.push(cell);
  }
  return merged;
}

const CANONICAL_RUN_TERMINAL_LIFECYCLES = new Set(['completed', 'failed', 'killed', 'cancelled', 'needs_reconciliation']);

function isCanonicalRunTerminal(message: AgentChatMessage): boolean {
  const item = message.sessionItem;
  return (item?.kind === 'run' && CANONICAL_RUN_TERMINAL_LIFECYCLES.has(item.lifecycle)
    && terminalRuntimePhaseForSessionEvent(item.kind, item.lifecycle, item.payload) !== 'awaiting_approval')
    || (item?.kind === 'runtime_failure' && item.scope.level === 'run' && item.lifecycle === 'recorded')
    || isAppliedRunCancel(message);
}

function isFiniteTimelineTime(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function runApprovalStatus(messages: AgentChatMessage[], runId?: string | null): 'waiting' | 'running' | null {
  if (!runId) return null;
  if (messages.some(message => isSameSessionRunId(messageRunId(message), runId)
    && isCanonicalRunTerminal(message))) return null;
  const runMessages = messages.filter(message => isSameSessionRunId(messageRunId(message), runId));
  const run = runMessages.find(message => message.sessionItem?.kind === 'run')?.sessionItem;
  if (run && terminalRuntimePhaseForSessionEvent('run', run.lifecycle, run.payload) === 'awaiting_approval') return 'waiting';
  if (run?.lifecycle === 'waiting' && run.payload?.reason_code !== 'tool_permission_required') return null;
  // The member has decided once the matching control is accepted, even while
  // the old run.waiting item and the resolve HTTP response are still in flight.
  const accepted = new Map(runMessages.filter(message => message.sessionItem?.kind === 'control_input'
    && ['accepted', 'applied'].includes(message.sessionItem.lifecycle)
    && message.sessionItem.payload.kind === 'permission_response')
    .map(message => [readString(message.sessionItem!.payload, ['permission_item_id'], ''), message.sessionItem!]));
  if (runMessages.some(message => message.eventStatus === 'session_permission_required'
    && message.sessionPermissionRequest && !accepted.has(message.sessionPermissionRequest.permission_request_id))) return 'waiting';
  if (run?.lifecycle === 'waiting') {
    const permissionId = readString(run.payload, ['permission_item_id'], '');
    return permissionId && accepted.has(permissionId) ? 'running' : 'waiting';
  }
  // A later admission/start is progress beyond this decision, even if the
  // active-run read still says suspended. Do not reuse the initial queued item.
  if (run && ['queued', 'running'].includes(run.lifecycle) && runMessages.some(message => {
    const control = accepted.get(message.sessionPermissionRequest?.permission_request_id || '');
    return control && run.last_sequence > control.last_sequence;
  })) return 'running';
  return null;
}

function acceptedPermissionStatus(status?: string | null): string {
  return !status || ['suspended', 'waiting', 'awaiting_approval'].includes(status) ? 'running' : status;
}

function excludeMemberApprovalWait(cell: ThreadTimelineCell, messages: AgentChatMessage[]): ThreadTimelineCell {
  if (cell.kind !== 'active_run' || !cell.runId || cell.timeline.statusUnknown) return cell;
  const runMessages = messages.filter(message => isSameSessionRunId(messageRunId(message), cell.runId));
  const permissions = runMessages.filter(message => message.sessionItem?.kind === 'tool_permission'
    && message.sessionPermissionRequest && !message.sessionItem.payload.enterprise_approval_id);
  if (!permissions.length) return cell;
  const startedAtMs = Date.parse(cell.timeline.startedAt || '');
  // Live phase boundaries have no event timestamp; they cannot invalidate
  // the approval clock sample carried by the run's timestamped events.
  const completedAtMs = cell.timeline.durationIsFinal ? Date.parse(cell.timeline.completedAt || '')
    : Math.max(...runMessages.map(message => Date.parse(message.sessionItem?.terminalAt || message.timestamp || '')).filter(Number.isFinite));
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(completedAtMs)
    || (cell.timeline.durationIsFinal && cell.timeline.durationMs == null)) return cell;
  // Item reduction preserves the first occurrence, including control.accepted
  // after control.applied. Pair by permission identity, never by nearby prose.
  const acceptedByPermission = new Map<string, number>();
  for (const message of runMessages) {
    const item = message.sessionItem;
    if (item?.kind !== 'control_input' || item.payload.kind !== 'permission_response') continue;
    const id = readString(item.payload, ['permission_item_id'], '');
    const acceptedAt = Date.parse(item.occurredAt);
    if (id && Number.isFinite(acceptedAt)) acceptedByPermission.set(id,
      Math.min(acceptedByPermission.get(id) ?? Infinity, acceptedAt));
  }
  const spans = permissions.map(message => {
    const item = message.sessionItem!;
    const terminalAt = Date.parse(item.terminalAt || '');
    const end = acceptedByPermission.get(item.id)
      ?? (Number.isFinite(terminalAt) ? terminalAt : completedAtMs);
    return [Math.max(startedAtMs, Date.parse(item.occurredAt)), Math.min(completedAtMs, end)];
  }).sort((left, right) => left[0] - right[0]);
  let previousEnd = startedAtMs;
  let waitingMs = 0;
  for (const [start, end] of spans) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
    waitingMs += Math.max(0, end - Math.max(start, previousEnd));
    previousEnd = Math.max(previousEnd, end);
  }
  // Preserve the existing start. For live work the existing duration/end pair
  // is a transcript clock sample; the renderer advances it with its own clock.
  // An unanswered permission extends to the sample, or to the terminal stop.
  return { ...cell, timeline: { ...cell.timeline,
    completedAt: new Date(completedAtMs).toISOString(),
    durationMs: Math.max(0, (cell.timeline.durationIsFinal ? cell.timeline.durationMs! : completedAtMs - startedAtMs) - waitingMs),
  } };
}


/** A stored `run_cancelled` frame (the backend keeps it as a boundary item) ends the run it follows
 * before it answered. When the stop lands between tools no step is marked stopped, so the steps alone
 * would read "done"; a stop while the run waited for the member would read "waiting". The run's own
 * terminal fact makes either read stopped. The frame can sit behind other boundary cells (a warning,
 * a notice): it still ends this run, up to the next cell that is not a boundary. */
function applyLegacyStopEvidence(cells: ThreadTimelineCell[]): ThreadTimelineCell[] {
  return cells.map((cell, index) => {
    if (cell.kind !== 'active_run' || cell.timeline.answerMessageId
      || (cell.timeline.status !== 'done' && cell.timeline.status !== 'blocked')) return cell;
    for (const next of cells.slice(index + 1)) {
      if (next.kind !== 'boundary') break;
      if (next.message.eventType === 'run_cancelled') return { ...cell, timeline: { ...cell.timeline, status: 'cancelled' } };
    }
    return cell;
  });
}

function applyCanonicalRunTerminalEvidence(
  cells: ThreadTimelineCell[],
  messages: AgentChatMessage[],
  activeRunId?: string | null,
  activeRunStatus?: string | null,
  runtimeTasks: Record<string, unknown>[] = [],
  sessionRunId?: string | null,
  runtimeEvidencePending = false,
): ThreadTimelineCell[] {
  const firstUserCell = cells.findIndex(cell => cell.kind === 'user_turn');
  const firstSequence = messages.reduce((first, message) => Math.min(first,
    message.sessionItem?.first_sequence ?? message.threadItem?.sequence ?? Infinity), Infinity);
  const startsMidTurn = Number.isFinite(firstSequence) && firstSequence > 1;
  // X2 B / X5a: the store retains a queued/running event's server timestamp
  // as started_at. A continuation first seen as cancelling has no such start;
  // its terminal must use the runtime task span, never the control timestamp.
  const runStartByRunId = new Map<string, string>();
  const canonicalTerminalRunIds = new Set(messages.filter(isCanonicalRunTerminal).map(messageRunId));
  for (const message of messages) {
    const item = message.sessionItem;
    const startedAt = item?.payload?.started_at;
    if (item?.kind !== 'run' || !isFiniteTimelineTime(startedAt)) continue;
    const runId = messageRunId(message);
    if (runId && !runStartByRunId.has(runId)) runStartByRunId.set(runId, startedAt);
  }
  const terminalByRunId = new Map<string, { sequence: number; startedAt: string; runtimeStartedAt?: string; clockUnknown?: boolean; completedAtMs: number; status: RunTimelineSnapshot['status'] }>();
  messages.forEach((message) => {
    const item = message.sessionItem;
    // R26a: retain the backend failure event, but reuse completed handoff
    // presentation. X2/X5a keep it running only until the colleague settles.
    const completedAction = message.eventType === 'runtime_action_completed' && ['completed', 'done'].includes(message.eventStatus || '');
    const appliedCancel = isAppliedRunCancel(message);
    const lifecycle = appliedCancel ? 'cancelled' : completedAction ? 'completed' : item?.kind === 'runtime_failure' ? isRunningTaskReadStop(message) ? 'completed' : 'failed'
      : item?.kind === 'run' ? item.lifecycle : null;
    if (!lifecycle || (!completedAction && !isCanonicalRunTerminal(message))) return;
    const runId = messageRunId(message);
    if (completedAction && canonicalTerminalRunIds.has(runId)) return;
    const completedAtMs = Date.parse(item?.terminalAt || message.timestamp || item?.occurredAt || '');
    if (!runId || !Number.isFinite(completedAtMs)) return;
    const rawSequence = item?.terminalSequence ?? item?.last_sequence ?? message.threadItem?.sequence;
    const sequence = typeof rawSequence === 'number' && Number.isFinite(rawSequence) && rawSequence > 0 ? rawSequence : Infinity;
    const previous = terminalByRunId.get(runId);
    if (previous && previous.sequence <= sequence && !appliedCancel) return;
    const status: RunTimelineSnapshot['status'] = lifecycle === 'failed' || lifecycle === 'needs_reconciliation'
      ? 'failed'
      : lifecycle === 'cancelled' || lifecycle === 'killed'
        ? 'cancelled'
        : 'done';
    terminalByRunId.set(runId, { sequence, startedAt: readString(item?.payload ?? {}, ['started_at'], ''),
      runtimeStartedAt: item?.payload?.task_type === 'delegation' ? readString(item.payload, ['started_at'], '') : undefined,
      clockUnknown: item?.payload?.task_type === 'delegation' && item.payload.started_at == null,
      completedAtMs, status });
  });
  // X2 r3 D: a cell on a mid-turn page whose totals are unknown renders no
  // status either — including the early returns below (no run binding, no
  // authoritative status source). A full load keeps the pre-X2 legacy rule.
  const pageTotalsUnknown = (index: number): boolean =>
    startsMidTurn && (firstUserCell < 0 || index < firstUserCell);
  const unknownTotalsCell = (cell: Extract<ThreadTimelineCell, { kind: 'active_run' }>, index: number)
    : Extract<ThreadTimelineCell, { kind: 'active_run' }> => pageTotalsUnknown(index)
      ? { ...cell, totalsUnknown: true, timeline: { ...cell.timeline, statusUnknown: true } }
      : cell;
  return cells.map((cell, index) => {
    if (cell.kind !== 'active_run') return cell;
    const runId = cell.runId || (cell.sourceMessages.length > 0 ? normalizeSessionRunId(sessionRunId) : null);
    if (!runId) return unknownTotalsCell(cell, index);
    const terminal = terminalByRunId.get(runId);
    const nativeReplyPendingTerminal = !terminal && messages.some(message => message.sessionItem?.kind === 'assistant_final'
      && message.sessionItem.completedEventId && message.sessionItem.payload?.legacy !== true
      && isSameSessionRunId(messageRunId(message), runId));
    const approvalStatus = runApprovalStatus(messages, runId);
    const awaitingApproval = approvalStatus === 'waiting';
    const liveStatus = activeRunStatus && activeRunId && isSameSessionRunId(runId, activeRunId)
      ? activeRunStatus : null;
    const task = runtimeTasks.find(task => isSameSessionRunId(readString(task, ['runtime_task_id', 'id'], ''), runId));
    // Historical compatibility rows have no saved run span. Reuse the
    // existing unknown presentation until the workbench's persisted task
    // arrives, rather than first painting an inferred status and duration.
    if (!terminal && !task && runtimeEvidencePending && cell.timeline.completedAt) return {
      ...cell, timeline: { ...cell.timeline, statusUnknown: true },
    };
    const observedStatus = readString(task ?? {}, ['status'], '') || liveStatus;
    const canonicalStatus = terminal?.status || (approvalStatus === 'running'
      ? runtimeStatusKey(acceptedPermissionStatus(observedStatus))
      : approvalStatus || (observedStatus ? runtimeStatusKey(observedStatus) : null));
    const status = canonicalStatus ? (canonicalStatus === 'waiting' ? 'blocked' : canonicalStatus === 'stopped' ? 'cancelled'
      : canonicalStatus === 'done' ? 'done' : canonicalStatus) : terminal?.status;
    if (nativeReplyPendingTerminal && (!canonicalStatus || canonicalStatus === 'done')) return { ...cell, runId,
      timeline: { ...cell.timeline, status: 'running', completedAt: undefined, durationIsFinal: false } };
    if (!status) return unknownTotalsCell(cell, index);
    // X2 B: a terminal run's duration comes from the run's own typed start
    // (payload started_at, else the run item's first event) to its typed
    // terminal time — computed the same way live and after reload. A run
    // still in flight keeps the accepted-input/queued clock: re-anchoring the
    // live clock at the run start would move the visible jump from the
    // terminal to the run start (X2 r2 item 8 trade-off, not taken).
    const runTypedStartedAt = terminal?.runtimeStartedAt || terminal?.startedAt
      || runStartByRunId.get(runId) || readString(task ?? {}, ['started_at'], '');
    const startedAt = (terminal && runTypedStartedAt && Number.isFinite(Date.parse(runTypedStartedAt)) ? runTypedStartedAt : undefined)
      || [cell.timeline.startedAt,
        ...(!terminal ? [readString(task ?? {}, ['started_at', 'created_at'], '')] : [])]
        .filter((value): value is string => Boolean(value && Number.isFinite(Date.parse(value))))
        .sort((left, right) => Date.parse(left) - Date.parse(right))[0];
    if (status === 'running' || status === 'blocked') return { ...cell, runId, timeline: { ...cell.timeline, status, startedAt,
      ...(awaitingApproval ? { durationIsFinal: false, completedAt: undefined } : {}),
    } };
    const taskCompletedAtMs = Date.parse(readString(task ?? {}, ['completed_at'], ''));
    const completedAtMs = terminal?.completedAtMs ?? (Number.isFinite(taskCompletedAtMs)
      ? taskCompletedAtMs : Date.parse(cell.timeline.completedAt || ''));
    const startedAtMs = Date.parse(startedAt || '');
    const durationMs = terminal?.clockUnknown ? undefined : Number.isFinite(startedAtMs) && Number.isFinite(completedAtMs)
      ? Math.max(completedAtMs - startedAtMs, 0)
      : cell.timeline.durationMs;
    // A newest-first page may begin halfway through this finished run. Its
    // totals are unknown until the existing backfill reaches the input; the
    // block renders neither a status, a count nor a clock (X2 r2 D: the
    // first rendered status of a block is its final status), and its first
    // appearance waits for the page that completes the turn.
    const totalsUnknown = startsMidTurn && (firstUserCell < 0 || index < firstUserCell);
    return {
      ...cell,
      runId,
      phase: undefined,
      totalsUnknown,
      timeline: {
        ...cell.timeline,
        status,
        startedAt: totalsUnknown ? undefined : startedAt,
        completedAt: totalsUnknown ? undefined : Number.isFinite(completedAtMs) ? new Date(completedAtMs).toISOString() : undefined,
        durationMs: totalsUnknown ? undefined : durationMs,
        steps: totalsUnknown ? [] : cell.timeline.steps,
        summary: totalsUnknown ? undefined : cell.timeline.summary,
        durationIsFinal: Boolean(terminal || Number.isFinite(taskCompletedAtMs)),
        ...(totalsUnknown ? { statusUnknown: true as const } : {}),
      },
    };
  });
}

function stableStringify(value: unknown): string {
  if (value == null) return '';
  const seen = new WeakSet<object>();
  try {
    return JSON.stringify(value, (_key, nested) => {
      if (!nested || typeof nested !== 'object') return nested;
      if (seen.has(nested)) return '[Circular]';
      seen.add(nested);
      if (Array.isArray(nested)) return nested;
      return Object.keys(nested as Record<string, unknown>)
        .sort()
        .reduce<Record<string, unknown>>((acc, key) => {
          acc[key] = (nested as Record<string, unknown>)[key];
          return acc;
        }, {});
    });
  } catch {
    return String(value);
  }
}

function threadTimelineInputSignature(input: BuildThreadTimelineInput): string {
  return stableStringify({
    activeSession: input.activeSession,
    runtimeSummary: input.runtimeSummary,
    sessionIndex: input.sessionIndex,
    sessionWorkbench: input.sessionWorkbench,
    sessionWorkbenchLoading: input.sessionWorkbenchLoading,
    branchLineage: input.branchLineage,
    isWaiting: input.isWaiting,
    isStreaming: input.isStreaming,
    activeRunStatus: input.activeRunStatus ?? null,
    activeRunId: normalizeSessionRunId(input.activeRunId) || null,
    runtimePhase: input.runtimePhase ?? null,
    terminalTranscriptPending: input.terminalTranscriptPending ?? false,
  });
}

function sameCellIdentity(previous: ThreadTimelineCell, next: ThreadTimelineCell): boolean {
  if (previous.kind !== next.kind || previous.id !== next.id) return false;
  if (previous.kind === 'user_turn' && next.kind === 'user_turn') {
    return previous.index === next.index && previous.message === next.message;
  }
  if (previous.kind === 'assistant_final' && next.kind === 'assistant_final') {
    return previous.index === next.index && previous.message === next.message;
  }
  if (previous.kind === 'boundary' && next.kind === 'boundary') {
    return previous.index === next.index && previous.title === next.title && previous.summary === next.summary;
  }
  if (previous.kind === 'active_run' && next.kind === 'active_run') {
    if (previous.runId !== next.runId) return false;
    if (previous.phase !== next.phase) return false;
    if (previous.timeline.status !== next.timeline.status) return false;
    // X2 r3: presentation flags must participate — a reused cell cannot keep
    // a stale delegationInFlight/statusUnknown when only the audience or the
    // page boundary changed.
    if (Boolean(previous.timeline.delegationInFlight) !== Boolean(next.timeline.delegationInFlight)) return false;
    if (Boolean(previous.timeline.statusUnknown) !== Boolean(next.timeline.statusUnknown)) return false;
    if (previous.timeline.phase !== next.timeline.phase) return false;
    if (previous.timeline.startedAt !== next.timeline.startedAt) return false;
    if (previous.timeline.completedAt !== next.timeline.completedAt) return false;
    if (previous.timeline.durationMs !== next.timeline.durationMs) return false;
    if (previous.timeline.durationIsFinal !== next.timeline.durationIsFinal) return false;
    if (previous.timeline.answerMessageId !== next.timeline.answerMessageId) return false;
    if (previous.timeline.steps.length !== next.timeline.steps.length) return false;
    if (previous.timeline.steps.some((step, index) => (
      step.id !== next.timeline.steps[index]?.id || step.status !== next.timeline.steps[index]?.status
    ))) return false;
    if (previous.sourceMessages.length !== next.sourceMessages.length) return false;
    return previous.sourceMessages.every((entry, index) => (
      entry.index === next.sourceMessages[index]?.index && entry.message === next.sourceMessages[index]?.message
    ));
  }
  return false;
}

function reuseStableTimelineCells(
  previousModel: ThreadTimelineModel | null,
  nextModel: ThreadTimelineModel,
): ThreadTimelineModel {
  if (!previousModel || previousModel.cells.length === 0 || nextModel.cells.length === 0) return nextModel;
  let reusedAny = false;
  const nextCells = nextModel.cells.map((cell, index) => {
    const previous = previousModel.cells[index];
    if (!previous || !sameCellIdentity(previous, cell)) return cell;
    reusedAny = true;
    return previous;
  });
  return reusedAny ? { ...nextModel, cells: nextCells } : nextModel;
}

export function createThreadTimelineCache(): ThreadTimelineCache {
  return {
    previousInputSignature: null,
    previousMessages: null,
    previousModel: null,
  };
}

export function buildThreadTimeline(input: BuildThreadTimelineInput): ThreadTimelineModel {
  const delegationReceiptExpected = String(input.activeSession?.audience_kind || '') !== 'group';
  const sessionRunId = input.activeSession?.read_only === true
    && input.activeSession?.session_kind === 'delegation_run'
    && !input.messages.some(message => messageRunId(message))
    ? readString(input.activeSession ?? {}, ['runtime_task_id'], '') : null;
  const cells = applyCanonicalRunTerminalEvidence(
    applyLegacyStopEvidence(coalesceProcessCellsByUserTurn(buildCells(input.messages, delegationReceiptExpected), input.messages, delegationReceiptExpected)),
    input.messages,
    null, null, input.sessionWorkbench?.runtime_tasks, sessionRunId,
    Boolean(input.sessionWorkbenchLoading) && !input.isWaiting && !input.isStreaming && !input.activeRunStatus,
  );
  const latestUserIndex = latestUserMessageIndex(input.messages);
  const latestTurnAnswered = hasAssistantAnswerAfterLatestUser(input.messages);
  const latestAnsweredRunId = latestTurnAnswered
    ? messageRunId([...input.messages].reverse().find(isRenderableAssistantAnswer))
    : null;
  let currentRun = currentHeaderRun(cells, getSessionId(input.activeSession), normalizeSessionRunId(input.activeRunId),
    input.activeRunStatus, input.sessionWorkbench?.active_run);
  const currentRunId = normalizeSessionRunId(input.activeRunId) || currentRun?.runId
    || messageRunId(input.messages.slice(latestUserMessageIndex(input.messages) + 1).reverse().find(message => messageRunId(message)))
    || sessionRunId;
  const currentTask = input.sessionWorkbench?.runtime_tasks?.find(task => isSameSessionRunId(
    readString(task, ['runtime_task_id', 'id'], ''), currentRunId));
  const approvalStatus = runApprovalStatus(input.messages, currentRunId);
  const awaitingApproval = approvalStatus === 'waiting';
  const taskLifecycle = awaitingApproval ? '' : readString(currentTask ?? {}, ['status'], '');
  if (taskLifecycle && !CANONICAL_RUN_TERMINAL_LIFECYCLES.has(currentRun?.lifecycle || '')
    && (!currentRun || CANONICAL_RUN_TERMINAL_LIFECYCLES.has(taskLifecycle))) {
    currentRun = { runId: currentRunId, lifecycle: taskLifecycle };
  }
  const latestUser = input.messages[latestUserIndex];
  // A late boundary or active-run read can still describe the preceding turn
  // while POST /runs is pending. Keep that run's evidence without assigning it
  // to the input being sent. A new run's own terminal remains authoritative.
  const pendingSendState = (latestUser?.sendState === 'sending' || latestUser?.sendState === 'queued')
    && !latestTurnAnswered && (!currentRun || (!isSameSessionRunId(messageRunId(latestUser), currentRun.runId)
      && input.messages.slice(0, latestUserIndex).some(message => isSameSessionRunId(messageRunId(message), currentRun?.runId))))
    ? latestUser.sendState : null;
  if (pendingSendState) currentRun = null;
  const activeRunId = pendingSendState ? null
    : normalizeSessionRunId(input.activeRunId) || normalizeSessionRunId(currentRun?.runId);
  const terminalAnswerOwnsActiveRun = Boolean(
    latestAnsweredRunId && activeRunId && isSameSessionRunId(latestAnsweredRunId, activeRunId),
  );
  const activeRunStatus = pendingSendState || CANONICAL_RUN_TERMINAL_LIFECYCLES.has(currentRun?.lifecycle || '')
    ? null : mainTurnActiveRunStatus(input, cells);
  const runtimePhaseValue = String(input.runtimePhase || '').trim();
  const terminalDeliveryPending = !pendingSendState && (Boolean(input.terminalTranscriptPending) || input.isWaiting || input.isStreaming) && (runtimePhaseValue === 'done'
    || runtimeStatusKey(currentRun?.lifecycle || activeRunStatus || '') === 'done')
    && latestUserMessageIndex(input.messages) >= 0
    && !latestTurnAnswered;
  const retainedProcessRun = !pendingSendState && keepProcessRunActive(cells, { ...input, activeRunId }, activeRunStatus, terminalDeliveryPending, delegationReceiptExpected);
  const trailingUserTurn = Boolean(pendingSendState) || cells.at(-1)?.kind === 'user_turn';
  const acceptedUserTurnPending = trailingUserTurn && (latestUser?.sendState === 'sending'
    || latestUser?.sendState === 'queued'
    || (latestUser?.sessionItem?.kind === 'human_input' && latestUser.sessionItem.lifecycle === 'accepted'));
  const interruptedUserTurn = trailingUserTurn && runtimePhaseValue === 'cancelled'
    && !input.isWaiting && !input.isStreaming && !acceptedUserTurnPending;
  const unresolvedUserTurn = trailingUserTurn
    && input.messages[latestUserMessageIndex(input.messages)]?.sendState !== 'failed'
    && !input.isWaiting
    && !input.isStreaming
    && !activeRunStatus
    && (!runtimePhaseValue || runtimePhaseValue === 'idle' || acceptedUserTurnPending);
  const pendingRunCell = terminalAnswerOwnsActiveRun || CANONICAL_RUN_TERMINAL_LIFECYCLES.has(currentRun?.lifecycle || '')
    ? null
    : buildPendingRunCell({ ...input, activeRunId,
      ...(pendingSendState ? { runtimePhase: pendingSendState === 'queued' ? 'queued' : '' } : {}),
    }, runtimePhaseValue === 'idle' && !input.activeRunId
      ? activeRunStatus : currentRun?.lifecycle || activeRunStatus, unresolvedUserTurn || Boolean(pendingSendState), interruptedUserTurn);
  if (pendingRunCell && !retainedProcessRun && (pendingSendState || !hasOpenRunCell(cells))) {
    cells.push(pendingSendState === 'queued'
      ? { ...pendingRunCell, timeline: { ...pendingRunCell.timeline, phase: 'queued' } }
      : pendingRunCell);
  }
  const livePhase = pendingSendState ? pendingSendState === 'queued' ? 'queued' : null : liveRunPhase(input);
  if (livePhase) {
    for (let index = cells.length - 1; index >= 0; index -= 1) {
      const cell = cells[index];
      if (cell.kind !== 'active_run') continue;
      if (cell.timeline.status === 'running' || cell.timeline.status === 'blocked') {
        const waiting = WAITING_HEADER_PHASES.has(livePhase);
        cells[index] = { ...cell, phase: livePhase, timeline: waiting ? { ...cell.timeline,
          status: 'blocked', steps: cell.timeline.steps.map((step) => step.status === 'running'
            ? { ...step, status: 'blocked' } : step),
        } : cell.timeline };
      }
      break;
    }
  }
  ensureOpenRunDisclosureContinuity(cells, input);
  const sessionIndex = input.sessionIndex && !Array.isArray(input.sessionIndex) ? input.sessionIndex : null;
  const sessionWorkbench = input.sessionWorkbench && !Array.isArray(input.sessionWorkbench) ? input.sessionWorkbench : null;
  const runtimeSummary = input.runtimeSummary || null;
  const headerRunId = pendingSendState ? null : currentRun?.runId || messageRunId(input.messages.slice(latestUserMessageIndex(input.messages) + 1)
    .reverse().find(message => messageRunId(message)));
  const blockedRun = sessionWorkbench?.runtime_tasks?.find(task => isSameSessionRunId(
    readString(task, ['runtime_task_id', 'id'], ''), headerRunId));
  const runLifecycle = pendingSendState ? undefined : input.messages.some(message => isAppliedRunCancel(message)
    && isSameSessionRunId(messageRunId(message), headerRunId)) ? 'cancelled' : CANONICAL_RUN_TERMINAL_LIFECYCLES.has(currentRun?.lifecycle || '')
    ? currentRun?.lifecycle : approvalStatus === 'running'
      ? acceptedPermissionStatus(readString(blockedRun ?? {}, ['status'], '') || input.activeRunStatus || activeRunStatus || currentRun?.lifecycle)
      : approvalStatus || readString(blockedRun ?? {}, ['status'], '') || currentRun?.lifecycle;
  const guidance = runLifecycle === 'needs_reconciliation'
    ? readString(asRecord(blockedRun?.user_blocker) ?? {}, ['next_action'], '') : '';
  const runDisplay = runLifecycle ? runtimeStatusKey(runLifecycle) : null;
  const replyAwaitingTerminal = cells.some(cell => cell.kind === 'active_run' && cell.timeline.status === 'running'
    && cell.timeline.answerMessageId && !cell.timeline.durationIsFinal);
  const terminalStatePending = terminalDeliveryPending || replyAwaitingTerminal || (!runDisplay && !latestTurnAnswered
    && input.messages[latestUserMessageIndex(input.messages)]?.sessionItem?.kind === 'human_input'
    && getHeaderStatus(cells, input.isWaiting, input.isStreaming, activeRunStatus, input.runtimePhase) === 'complete');
  const headerStatus = pendingSendState ? 'running' : terminalStatePending ? 'running' : runDisplay
    ? runDisplay === 'done' ? 'complete' : runDisplay === 'stopped' ? 'cancelled' : runDisplay
    : livePhase
    ? livePhaseHeaderStatus(livePhase)
    : terminalDeliveryPending
      ? 'running'
      : unresolvedUserTurn
        ? 'running'
        : getHeaderStatus(cells, input.isWaiting, input.isStreaming, activeRunStatus, input.runtimePhase);
  // X2 r2 E: while the latest turn's block shows the running label because a
  // colleague is still working on its delegated task, the conversation header
  // must not say 完成 either. Presentation only, latest turn only — the
  // model statuses, the placeholder and the sidebar's server status stay as
  // they are. Group sessions never receive the colleague's terminal receipt
  // for local V1 rows (shared_group_history), so the label must not apply
  // there or a finished block would read 运行中 for good.
  const settledCells = applyCanonicalRunTerminalEvidence(cells, input.messages, activeRunId, runLifecycle, sessionWorkbench?.runtime_tasks,
      sessionRunId)
      .map(cell => terminalStatePending && cell.kind === 'active_run'
        && cell.sourceMessages.some(({ index }) => index > latestUserIndex)
        && (!headerRunId || !cell.runId || isSameSessionRunId(cell.runId, headerRunId))
        && cell.timeline.status === 'done'
        ? { ...cell, timeline: { ...cell.timeline, status: 'running' as const }, phase: undefined }
        : cell)
      .map(cell => (cell.kind === 'active_run' && delegationReceiptExpected
        && cell.timeline.status === 'done' && !cell.timeline.statusUnknown
        && cell.timeline.steps.some(stepDelegationStillInProgress))
        ? { ...cell, timeline: { ...cell.timeline, delegationInFlight: true, durationIsFinal: false } }
        : cell);
  const hireDraftIds = [...new Set(input.messages.flatMap(message => (
    message.toolMeta?.kind === 'hr_preview' && message.toolMeta.blueprintId ? [message.toolMeta.blueprintId] : [])))];
  const lastUserCell = settledCells.map(cell => cell.kind === 'user_turn' ? 1 : 0).lastIndexOf(1);
  const latestTurnHandoffInFlight = delegationReceiptExpected && headerStatus === 'complete'
    && settledCells.slice(lastUserCell + 1).some(cell => cell.kind === 'active_run'
      && !cell.timeline.statusUnknown && cell.timeline.steps.some(stepDelegationStillInProgress));

  return {
    cells: mergeSettledRunsOfOneTurn(settledCells.map(cell => excludeMemberApprovalWait(cell, input.messages))
      .filter(cell => {
        if (cell.kind !== 'boundary' || !isRunningTaskReadStop(cell.message)) return true;
        // This notice describes current waiting. The check rows retain their
        // earlier observations; only typed terminals for every observed task
        // can clear the separate notice.
        const checks = input.messages.filter(message => isSameSessionRunId(messageRunId(message), messageRunId(cell.message))
          && message.toolMemberSummary?.kind === 'colleague_result'
          && message.toolMemberSummary.state === 'in_progress');
        return !checks.length || checks.some(message => !message.toolTaskTerminalStatus);
      })
      .filter(cell => cell.kind !== 'active_run' || cell.timeline.status !== 'done'
        || cell.totalsUnknown
        || cell.timeline.steps.length > 0
        || cell.sourceMessages.some(({ message }) => message.artifacts?.length)), Boolean(input.activeSession?.operator_view)),
    header: {
      title: getSessionTitle(input.activeSession),
      status: latestTurnHandoffInFlight ? 'running' as const : headerStatus,
      ...(pendingSendState === 'queued' ? { phase: 'queued' } : {}),
      modelLabel: runtimeSummary?.model?.label || runtimeSummary?.model?.name || null,
      ...(guidance ? { guidance } : {}),
      ...(hireDraftIds.length > 0 ? { hireDraftIds } : {}),
    },
  };
}

export function buildThreadTimelineCached(
  input: BuildThreadTimelineInput,
  cache: ThreadTimelineCache,
): ThreadTimelineModel {
  const messagesUnchanged = cache.previousMessages === input.messages;
  const signature = !cache.previousModel || messagesUnchanged ? threadTimelineInputSignature(input) : null;
  if (
    cache.previousModel
    && messagesUnchanged
    && cache.previousInputSignature === signature
  ) {
    return cache.previousModel;
  }

  const nextModel = reuseStableTimelineCells(cache.previousModel, buildThreadTimeline(input));
  cache.previousMessages = input.messages;
  cache.previousInputSignature = signature;
  cache.previousModel = nextModel;
  return nextModel;
}
