import SessionPermissionActions from './SessionPermissionActions';
export { permissionOnceOnlyMessageKey } from './SessionPermissionActions';
import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  IconChevronLeft,
  IconChevronRight,
  IconDownload,
  IconExternalLink,
  IconFileText,
  IconLoader2,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import { useMutation, useQuery } from '@tanstack/react-query';

import MarkdownRenderer from '../../components/MarkdownRenderer';
import AuthenticatedImage from '../../components/AuthenticatedImage';
import ThinkingDisclosure from './ThinkingDisclosure';
import { createTurnGrouper, formatMessageTime } from './ConversationTurn';
import { useShowProcessDetail } from '../../utils/processDetailPreference';
import type { AgentPermissions } from '../../api/domains/agents';
import { assistantNameForDisplay, assistantNameForViewer, useAssistantAgentId, wearsAssistantFace } from '../assistant/assistantScope';
import AskUserQuestionCard from './AskUserQuestionCard';
import PlanModeRequestCard from './PlanModeRequestCard';
import CopyMessageButton from './CopyMessageButton';
import MessageBranchActions from './MessageBranchActions';
import PlanCard from './PlanCard';
import RunDisclosureBlock from './RunDisclosureBlock';
import SlashCommandMenu from './SlashCommandMenu';
import ChatWorkLedgerDock from './ChatWorkLedgerDock';
import RemoteA2AWorkControls from '../../components/RemoteA2AWorkControls';
import { composerShortcutText, getComposerIntentLabel, getSessionPermissionModeLabel, sessionPermissionModeOptions, sessionPermissionModeVisible } from './sessionComposerShortcuts';
import { SessionTransportStatus } from './SessionTransportStatus';
import type { ChatTransportPhase } from './chatTransportRecovery';
import { SessionWorkbenchHeader, settledRunHidesNotice } from '../session-workbench/SessionWorkbenchChrome';
import { sessionTitleForUser } from '../session-workbench/sessionTitlePresentation';
import { buildSessionHistoryProps } from './sessionHistoryProps';
import { shouldRenderThreadItemInConversation, ThreadItemRenderer } from '../session-workbench/ThreadItemRenderer';
import { normalizeThreadItemPayload } from '../session-workbench/threadItemReducer';
import { SessionComposer, type ComposerActionKey } from '../session-workbench/SessionComposer';
import { ProjectContextPicker, type SelectedProjectContext } from '../session-workbench/ProjectContextPicker';
import HelloGreeting from '../assistant/HelloGreeting';
import { MemberMessageBody } from '../session-workbench/PastedCredentialNotice';
import {
  SessionAgentTeamCloseControl,
  SessionAgentTeamMemberControls,
} from '../session-workbench/SessionAgentTeamControls';
import {
  useOperatorInspectorReveal,
  useResponsiveRuntimePanel,
  useThreadItemRuntimeController,
} from '../session-workbench/threadItemRuntimeController';
import type { ThreadItem } from '../../api/domains/threadItems.generated';
import {
  buildSessionRightPanelModel,
  buildThreadTimeline,
  buildThreadTimelineCached,
  createThreadTimelineCache,
  buildWorkflowRunWindowModel,
  type RuntimeConsoleSegmentKey,
  type RuntimeConsoleWaiterModel,
  type RuntimeSectionItemModel,
  type WorkflowRunActionModel,
  type WorkspaceDocumentGroupModel,
  type WorkspaceDocumentModel,
  type ThreadTimelineModel,
} from '../session-workbench/timelineModel';
import {
  chatApi,
  type RecordSessionFeedbackInput,
  type SessionDecisionTrace,
} from '../../api/domains/chat';
import { ccParityApi, type SessionContextUsage, type SessionWorkbench } from '../../api/domains/ccParity';
import { planApi } from '../../api/domains/plans';
import {
  cancelWorkflowRun,
  decideWorkflowGate,
  getWorkflowPreview,
  previewWorkflowCandidate,
  repairWorkflowRun,
  startWorkflow,
  submitWorkflowPromotionProposal,
} from '../../api/domains/workflows';
import { showAppToast } from '../../components/AppDialogs';
import { operatorSessionRequestOptions } from './useOperatorAuthorityLifecycle';
import type { ToolCallMeta, WorkflowPreviewToolMeta } from './toolResultEnvelope';
import {
  agentChatMessageRunId,
  buildComposerRuntimePresentation,
  computeComposerHeight,
  isA2ASession,
  isDraftHumanChatSession,
  isTranscriptOnlySession,
  isSameSessionRunId,
  shouldUseWritableSessionSurface,
  terminalRuntimePhaseForSessionEvent,
  type AgentChatMessage,
  type ChatArtifactPart,
  type ChatRuntimeSummary,
  type RuntimePhase,
  type SessionPermissionRequest,
} from './chatRuntime';
import {
  buildBranchLineageRows,
  pickFocusedCheckpointIdForScroll,
  sessionCheckpointId,
  SessionGitLine,
  type BranchLineageItem,
  type SessionScrollCheckpointAnchor,
} from './SessionLineageSurface';
import {
  ArtifactCards,
  ArtifactPreviewPanel,
  isUserFacingDeliveryArtifact,
} from './ArtifactSurface';
import { useArtifactPreview } from './useArtifactPreview';
import { rememberCanvasClosed, useAutoOpenResult } from './useAutoOpenResult';
import DetailedRecordDrawer from './DetailedRecordDrawer';
import MemberWaiterLines from './MemberWaiterLines';
import FailureFollowUp, { isFailureCard, stepsDoneBefore, turnSteps } from './FailureFollowUp';
import { DelegationCards } from './DelegationCard';
import type { SessionMessageOptions } from './ArtifactContinuation';
import {
  isRuntimeRecord,
  isTeamMemberSession,
  runtimeItemDisplayLabel,
  SessionRuntimePanel,
  setRuntimeLinkHighlight,
  stringValue,
  subagentWorkerRecoveryModel,
  teamMemberRoleLabel,
  teamMemberSessionLabel,
  runtimeStatusLabel,
  WorkflowRunFocusPanel,
} from './SessionRuntimePanel';
import { InlinePlanCard, StructuredToolResultBody } from './StructuredToolResult';
import { isDedicatedToolCardMessage } from './chatDisclosureReducer';
import {
  AssistantMessageBody, assistantReplyForDisplay,
  shouldCollapseAssistantSupplement,
  isSupersededCreationCard,
} from './CanonicalCardAssistantSupplement';
import { SessionToolEffectRecoveryBanner, sessionToolEffectRecoveryModel } from './SessionToolEffectRecovery';
import { buildMessageFeedbackInput } from './messageFeedback';
import {
  buildReadOnlySessionCommandDetails, checkpointId, checkpointLabel, commandPanelTypeLabel,
  payloadSummary, type ReadOnlySessionCommandPanelProps,
} from './sessionCommandPanelPresentation';

type AttachedFile = {
  name: string;
  text: string;
  path?: string;
  imageUrl?: string;
};

const TRANSPORT_BANNER_STYLE = {
  padding: '7px 16px',
  borderTop: '1px solid rgba(245,158,11,0.3)',
  background: 'rgba(245,158,11,0.08)',
  fontSize: '12px',
  color: 'rgb(180,100,0)',
} as const;

export type SessionPermissionMode = 'auto' | 'default' | 'bypassPermissions';
const EMPTY_CHAT_MESSAGES: AgentChatMessage[] = [];

function isForbiddenOperatorResponse(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  return Number((error as { status?: unknown }).status) === 403;
}

type ConversationBranchMode =
  | 'fork'
  | 'branch'
  | 'edit'
  | 'insert_before'
  | 'insert_after'
  | 'reply'
  | 'regenerate'
  | 'side_question';

export interface SessionCommandCheckpoint {
  checkpoint_event_id?: string | null;
  event_id?: string | null;
  sequence?: number | string | null;
  turn_index?: number | string | null;
  role?: string | null;
  content?: string | null;
  created_at?: string | null;
}

export type SessionRewindMode = 'conversation' | 'workspace' | 'both';

export const SESSION_REWIND_MODE_OPTIONS: Array<{ value: SessionRewindMode; label: string; description: string }> = [
  { value: 'conversation', label: 'Conversation', description: 'Rewind only the chat projection' },
  { value: 'workspace', label: 'Workspace', description: 'Restore only workspace files' },
  { value: 'both', label: 'Both', description: 'Rewind chat and restore files' },
];

export function normalizeSessionRewindMode(value: unknown): SessionRewindMode {
  return value === 'workspace' || value === 'both' ? value : 'conversation';
}

export function buildSessionRewindCommandArgs(
  checkpointEventId: string,
  mode: SessionRewindMode = 'conversation',
  confirmWorkspaceRestore = false,
  expectedLastSequence?: number | null,
): Record<string, unknown> {
  return {
    checkpoint_event_id: checkpointEventId,
    mode,
    ...(confirmWorkspaceRestore ? { confirm_workspace_restore: true } : {}),
    ...(typeof expectedLastSequence === 'number' ? { expected_last_sequence: expectedLastSequence } : {}),
  };
}

export type SessionCommandControlType =
  | 'checkpoint_selector'
  | 'projection_status'
  | 'context_panel'
  | 'usage_panel'
  | 'export_panel'
  | 'side_question'
  | 'permissions_panel'
  | 'workspace_restore_confirmation'
  | 'resume_picker';

export interface SessionCommandControlState {
  type: SessionCommandControlType;
  title: string;
  message?: string;
  command?: string;
  level?: 'success' | 'error' | 'info';
  checkpoints?: SessionCommandCheckpoint[];
  payload?: Record<string, unknown> | null;
}

interface AgentChatSectionProps {
  agentId?: string | null;
  agent: any;
  currentUser: any;
  principalScopeKey?: string;
  isAdmin: boolean;
  operatorReason?: string;
  onOperatorAuthorityDenied?: (error: unknown) => void;
  onLoadAllSessions: () => void;
  onCreateNewSession: () => void;
  sessionsLoading: boolean;
  sessions: any[];
  activeSession: any | null;
  sessionTransitionPending?: boolean;
  branchLineage?: BranchLineageItem[];
  branchLineageLoading?: boolean;
  onSelectBranchSession?: (sessionId: string) => void | Promise<unknown>;
  wsConnected: boolean;
  transportPhase?: ChatTransportPhase;
  transportReconnectAttempt?: number;
  onReconnectTransport?: () => void;
  allSessions: any[];
  allSessionsLoading: boolean;
  allUserFilter: string;
  onSetAllUserFilter: (value: string) => void;
  onSelectSession: (session: any) => void;
  onDeleteSession: (sessionId: string) => void;
  historyContainerRef: React.RefObject<HTMLDivElement | null>;
  onHistoryScroll: () => void;
  historyMsgs: AgentChatMessage[];
  historyMessagesSessionId: string | null;
  showHistoryScrollBtn: boolean;
  onScrollHistoryToBottom: () => void;
  chatContainerRef: React.RefObject<HTMLDivElement | null>;
  onChatScroll: () => void;
  chatMessages: AgentChatMessage[];
  chatMessagesSessionId: string | null;
  runtimeSummary: ChatRuntimeSummary | null;
  agentPermissions?: AgentPermissions | null;
  transportNotice: string | null;
  isWaiting: boolean;
  /** Turn lifecycle phase for the active session (§3 seam 1). Rendering seams 2-4 consume this. */
  runtimePhase?: RuntimePhase;
  terminalTranscriptPending?: boolean;
  activeRunStatus?: string | null;
  activeRunId?: string | null;
  runtimeBudget?: React.ComponentProps<typeof SessionTransportStatus>['runtimeBudget'];

  chatEndRef: React.RefObject<HTMLDivElement | null>;
  showScrollBtn: boolean;
  onScrollToBottom: () => void;
  agentExpired: boolean;
  attachedFiles: AttachedFile[];
  onRemoveAttachedFile: (index: number) => void;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onHandleChatFile: (e: React.ChangeEvent<HTMLInputElement>) => void;
  uploading: boolean;
  attachmentRemovalPending?: boolean;
  uploadProgress: number;
  uploadAbortRef: React.RefObject<(() => void) | null>;
  chatInputRef: React.RefObject<HTMLTextAreaElement | null>;
  chatInput: string;
  onSetChatInput: (value: string) => void;
  onHandlePaste: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void;
  onSendChatMsg: (options?: SessionMessageOptions) => void | Promise<unknown>;
  onBranchMessage?: (message: AgentChatMessage, mode: ConversationBranchMode, content?: string) => void | Promise<unknown>;
  /** Sends an explicit message (not from the composer) — used by inline cards. */
  onSendMessage?: (text: string, options?: SessionMessageOptions) => void | Promise<unknown>;
  onAnswerQuestion?: (itemId: string, text: string) => Promise<unknown>;
  /**
   * Approves a Plan Mode entry request: sends the given reason as a message
   * carrying `plan_mode_requested=true` so the existing entry path activates
   * Plan Mode. Used by the inline plan-mode-request approval card.
   */
  onEnterPlanMode?: (reason: string) => void | Promise<unknown>;
  planModeRequested?: boolean;
  onTogglePlanMode?: () => void;
  goalModeRequested?: boolean;
  onToggleGoalMode?: () => void;
  sessionPermissionMode?: SessionPermissionMode;
  onSetSessionPermissionMode?: (mode: SessionPermissionMode) => void | Promise<unknown>;
  sessionCommandControl?: SessionCommandControlState | null;
  onDismissSessionCommandControl?: () => void;
  onRunSessionCommand?: (command: string, args?: Record<string, unknown>) => void | Promise<unknown>;
  onResolveSessionPermission?: (
    request: SessionPermissionRequest,
    action: 'allow_once' | 'allow_session' | 'deny',
  ) => void | Promise<unknown>;
  isStreaming: boolean;
  canAbortGeneration?: boolean;
  onAbortGeneration: () => void;
  sessionOnly?: boolean;
}

type Translate = ReturnType<typeof useTranslation>['t'];

const PLAN_ID_RE = /\bplan_id\s*[=:]\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i;

export function extractPlanIdFromPlanModeMessage(content: string | null | undefined): string | null {
  if (!content) return null;
  return content.match(PLAN_ID_RE)?.[1] ?? null;
}

export function isClarificationCardAnsweredByLaterUserMessage(messages: AgentChatMessage[], index: number): boolean {
  const message = messages[index];
  if (message?.role !== 'tool_call' || message.toolMeta?.kind !== 'user_clarification') return false;
  return message.toolMeta.answered === true;
}

export function isInlineToolCardMessage(message: AgentChatMessage): boolean {
  return message.role === 'tool_call' && (
    isDedicatedToolCardMessage(message)
    || Boolean(message.artifacts?.some((artifact) => isUserFacingDeliveryArtifact(artifact, 'tool')))
  );
}

export function findRetryAnchorMessage(
  messages: AgentChatMessage[],
  errorIndex: number,
): AgentChatMessage | null {
  for (let index = Math.min(errorIndex, messages.length) - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === 'user') return message.transcriptEventId ? message : null;
  }
  return null;
}
function recordValue(value: unknown): Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function workspaceRestoreConfirmationArgs(control: SessionCommandControlState): {
  checkpointEventId: string;
  mode: SessionRewindMode;
  expectedLastSequence: number | null;
} {
  const payload = recordValue(control.payload);
  const uiAction = recordValue(payload.ui_action);
  const debugPayload = recordValue(payload.debug_payload);
  const checkpoint = recordValue(payload.checkpoint);
  const checkpointEventId = String(
    uiAction.checkpoint_event_id
      || debugPayload.checkpoint_event_id
      || checkpoint.checkpoint_event_id
      || '',
  ).trim();
  const mode = normalizeSessionRewindMode(
    uiAction.requested_mode
      || debugPayload.requested_mode
      || payload.requested_mode,
  );
  const rewindGuard = recordValue(payload.rewind_guard);
  const rawSequence = rewindGuard.last_sequence;
  const expectedLastSequence = typeof rawSequence === 'number'
    ? rawSequence
    : (typeof rawSequence === 'string' && rawSequence.trim() ? Number(rawSequence) : null);
  return {
    checkpointEventId,
    mode,
    expectedLastSequence: Number.isFinite(expectedLastSequence) ? expectedLastSequence : null,
  };
}

export function SessionCommandControlPanel({
  control,
  onDismiss,
  onRunCommand,
  onContinueSession,
  rewindUnavailableReason,
  contextUsage, agentUsage, agentPermissions, sessionPermissionMode = 'auto',
}: {
  control?: SessionCommandControlState | null;
  onDismiss: () => void;
  onRunCommand: (command: string, args?: Record<string, unknown>) => void | Promise<unknown>;
  onContinueSession?: (content: string) => void | Promise<unknown>;
  rewindUnavailableReason?: string | null;
} & ReadOnlySessionCommandPanelProps) {
  const { t } = useTranslation();
  const checkpoints = control?.checkpoints || [];
  const checkpointIds = checkpoints.map(checkpointId);
  const availableCheckpointIds = checkpointIds.filter(Boolean);
  const defaultFocusedCheckpointId = availableCheckpointIds.length
    ? availableCheckpointIds[availableCheckpointIds.length - 1]
    : null;
  const [focusedCheckpointId, setFocusedCheckpointId] = React.useState<string | null>(defaultFocusedCheckpointId);
  const [rewindMode, setRewindMode] = React.useState<SessionRewindMode>('conversation');
  React.useEffect(() => {
    setFocusedCheckpointId((current) => {
      if (current && checkpointIds.includes(current)) return current;
      return defaultFocusedCheckpointId;
    });
  }, [defaultFocusedCheckpointId, checkpointIds.join('|')]);
  if (!control) return null;
  const hideInternalDetails = control.type === 'resume_picker'
    || control.type === 'projection_status'
    || control.type === 'workspace_restore_confirmation'
    || control.type === 'checkpoint_selector';
  const details = buildReadOnlySessionCommandDetails(control, {
    contextUsage, agentUsage, agentPermissions, sessionPermissionMode,
  }, getSessionPermissionModeLabel(sessionPermissionMode, t)) ?? (hideInternalDetails ? [] : payloadSummary(control.payload));
  const resumeQuery = control.type === 'resume_picker'
    && control.payload?.interrupted === true
    && typeof control.payload.next_query === 'string'
    ? control.payload.next_query.trim()
    : '';
  const confirmationArgs = control.type === 'workspace_restore_confirmation'
    ? workspaceRestoreConfirmationArgs(control)
    : null;
  const rewindGuard = recordValue(control.payload?.rewind_guard);
  const rawExpectedSequence = rewindGuard.last_sequence;
  const expectedLastSequence = typeof rawExpectedSequence === 'number'
    ? rawExpectedSequence
    : (typeof rawExpectedSequence === 'string' && rawExpectedSequence.trim() ? Number(rawExpectedSequence) : null);
  const hasPanelBody = checkpoints.length > 0 || details.length > 0 || Boolean(confirmationArgs) || Boolean(resumeQuery);
  return (
    <section data-testid="session-command-control-panel" className="session-tui-command-panel">
      <div className={`session-tui-command-panel-header ${hasPanelBody ? 'has-body' : ''}`}>
        <div style={{ minWidth: 0 }}>
          <div className="session-tui-kicker">
            {commandPanelTypeLabel(control.type, t)}
          </div>
          <div className="session-tui-row-title">
            {control.title}
          </div>
          {control.message ? (
            <div className="session-tui-row-meta">
              {control.message}
            </div>
          ) : null}
        </div>
        <button
          type="button"
          aria-label={t('common.close', 'Close')}
          onClick={onDismiss}
          className="session-tui-icon-button"
        >
          ×
        </button>
      </div>
      {checkpoints.length > 0 ? (
        <div className="session-tui-command-panel-body">
          <div className="session-tui-rewind-mode-group" role="group" aria-label="Rewind mode">
            {SESSION_REWIND_MODE_OPTIONS.map(option => (
              <button
                key={option.value}
                type="button"
                data-testid={`session-rewind-mode-${option.value}`}
                data-rewind-mode={option.value}
                aria-pressed={rewindMode === option.value}
                title={t(`sessionWorkbench.commandPanel.rewindMode.${option.value}Description`, option.description)}
                onClick={() => setRewindMode(option.value)}
                className={`session-tui-rewind-mode-button ${rewindMode === option.value ? 'is-active' : ''}`}
              >
                {t(`sessionWorkbench.commandPanel.rewindMode.${option.value}`, option.label)}
              </button>
            ))}
          </div>
          <div data-testid="session-checkpoint-rail" className="session-tui-checkpoint-rail">
            {checkpoints.map((checkpoint, index) => {
              const id = checkpointId(checkpoint);
              const isFocused = Boolean(id && id === focusedCheckpointId);
              return (
                <button
                  key={id || index}
                  type="button"
                  data-session-action="focus-checkpoint"
                  data-checkpoint-id={id || undefined}
                  aria-pressed={isFocused}
                  title={checkpointLabel(checkpoint, index)}
                  disabled={!id}
                  onClick={() => id && setFocusedCheckpointId(id)}
                  className={`session-tui-checkpoint-node ${isFocused ? 'is-focused' : ''}`}
                />
              );
            })}
          </div>
          <div className="session-tui-checkpoint-list">
            {checkpoints.map((checkpoint, index) => {
              const id = checkpointId(checkpoint);
              const isFocused = Boolean(id && id === focusedCheckpointId);
              return (
                <div key={id || index} className={`session-tui-checkpoint-row-shell ${isFocused ? 'is-focused' : ''}`}>
                  <button
                    type="button"
                    data-testid="session-checkpoint-row"
                    data-session-action="focus-checkpoint"
                    data-checkpoint-id={id || undefined}
                    aria-pressed={isFocused}
                    disabled={!id}
                    onClick={() => id && setFocusedCheckpointId(id)}
                    className="session-tui-checkpoint-row"
                  >
                    {checkpointLabel(checkpoint, index)}
                  </button>
                  {isFocused && id ? (
                    <div className="session-tui-checkpoint-actions">
                      <button
                        type="button"
                        data-testid="session-checkpoint-rewind-action"
                        data-session-command="rewind"
                        data-rewind-mode={rewindMode}
                        disabled={Boolean(rewindUnavailableReason)}
                        title={rewindUnavailableReason || undefined}
                        onClick={() => onRunCommand(
                          'rewind',
                          buildSessionRewindCommandArgs(
                            id,
                            rewindMode,
                            false,
                            Number.isFinite(expectedLastSequence) ? expectedLastSequence : null,
                          ),
                        )}
                      >
                        {t('sessionWorkbench.rewind.sameSessionHere', 'Rewind this session here')}
                      </button>
                      <button
                        type="button"
                        data-testid="session-checkpoint-branch-action"
                        data-session-command="branch"
                        onClick={() => onRunCommand('branch', { anchor_event_id: id })}
                      >
                        {t('sessionWorkbench.rewind.branchNewSession', 'Branch into new session')}
                      </button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
          {rewindUnavailableReason ? (
            <div className="session-tui-row-meta" role="status">{rewindUnavailableReason}</div>
          ) : null}
        </div>
      ) : null}
      {confirmationArgs ? (
        <div className="session-tui-command-panel-body">
          <div className="session-tui-confirm-row">
            <button
              type="button"
              data-testid="session-workspace-restore-confirm-action"
              data-session-command="rewind"
              data-rewind-mode={confirmationArgs.mode}
              disabled={!confirmationArgs.checkpointEventId || Boolean(rewindUnavailableReason)}
              title={rewindUnavailableReason || undefined}
              onClick={() => onRunCommand(
                'rewind',
                buildSessionRewindCommandArgs(
                  confirmationArgs.checkpointEventId,
                  confirmationArgs.mode,
                  true,
                  confirmationArgs.expectedLastSequence,
                ),
              )}
            >
              {t('sessionWorkbench.commandPanel.confirmRestore', 'Confirm restore')}
            </button>
            <button
              type="button"
              data-testid="session-workspace-restore-cancel-action"
              onClick={onDismiss}
            >
              {t('common.cancel', 'Cancel')}
            </button>
          </div>
        </div>
      ) : null}
      {resumeQuery && onContinueSession ? (
        <div className="session-tui-command-panel-body">
          <div className="session-tui-confirm-row">
            <button
              type="button"
              data-testid="session-resume-continue-action"
              onClick={() => {
                onDismiss();
                void onContinueSession(t('sessionWorkbench.commandPanel.resumeContinuePrompt', resumeQuery));
              }}
            >
              {t('sessionWorkbench.commandPanel.continue', 'Continue')}
            </button>
          </div>
        </div>
      ) : null}
      {details.length > 0 ? (
        <dl className="session-tui-command-details">
          {details.map(([key, value]) => (
            <React.Fragment key={key}>
              <dt>{key}</dt>
              <dd>{value}</dd>
            </React.Fragment>
          ))}
        </dl>
      ) : null}
    </section>
  );
}

function getChatMessageKey(message: AgentChatMessage, index: number, prefix = 'message'): string {
  return String(
    message.transcriptEventId
    || message.messageId
    || message.id
    || `${prefix}-${index}`,
  );
}

function buildPreviousUserCheckpointMap(messages: AgentChatMessage[]): Map<number, AgentChatMessage> {
  const checkpoints = new Map<number, AgentChatMessage>();
  let previousUserCheckpoint: AgentChatMessage | null = null;
  messages.forEach((message, index) => {
    if (message.role === 'assistant' && previousUserCheckpoint) {
      checkpoints.set(index, previousUserCheckpoint);
    }
    if (message.role === 'user' && message.transcriptEventId) {
      previousUserCheckpoint = message;
    }
  });
  return checkpoints;
}

function SessionHydratingState({ label }: { label: string }) {
  return (
    <div
      data-testid="session-loading-state"
      role="status"
      aria-live="polite"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '8px',
        minHeight: '160px',
        color: 'var(--text-tertiary)',
        fontSize: '12px',
      }}
    >
      <IconLoader2 size={15} stroke={1.7} style={{ animation: 'spin 0.8s linear infinite' }} />
      <span>{label}</span>
    </div>
  );
}

interface ChatMessageItemProps {
  viewerUserId?: string;
  /** v3-cards: the viewer owns the colleague this conversation is with (files they send are saved in their materials). */
  ownsColleague?: boolean;
  msg: AgentChatMessage;
  i: number;
  isLeft: boolean;
  checkpointMessage?: AgentChatMessage | null;
  effectiveAgentId: string | null;
  onOpenArtifact: (artifact: ChatArtifactPart) => void | Promise<unknown>;
  onDownloadArtifact: (artifact: ChatArtifactPart) => void | Promise<unknown>;
  onBranchMessage?: (message: AgentChatMessage) => void | Promise<unknown>;
  onFeedbackMessage?: (message: AgentChatMessage, label: RecordSessionFeedbackInput['label']) => void | Promise<unknown>;
  onRewindMessage?: (message: AgentChatMessage) => void | Promise<unknown>;
  t: Translate;
  operatorView?: boolean; operatorReason?: string;
  collapseAssistantContent?: boolean;
  /** The row sits inside a ConversationTurn, which owns the face, name and time. */
  inTurn?: boolean;
}

export function sessionAuthorizedInlineImageUrl(
  src: string | undefined,
  operatorView: boolean,
  operatorReason?: string,
): string | undefined {
  if (!src || !operatorView) return src;
  const normalizedReason = operatorReason?.trim() ?? '';
  if (!normalizedReason) return undefined;
  const parsed = new URL(src, 'http://hiveclaw.invalid');
  parsed.searchParams.set('operator_view', 'true');
  parsed.searchParams.set('operator_reason', normalizedReason);
  return /^[a-z][a-z\d+.-]*:/i.test(src)
    ? parsed.toString()
    : `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

const ChatMessageItem = React.memo(function ChatMessageItem({
  msg,
  i,
  isLeft,
  checkpointMessage,
  effectiveAgentId,
  onOpenArtifact,
  onDownloadArtifact,
  onBranchMessage,
  onFeedbackMessage,
  onRewindMessage,
  t,
  operatorView = false,
  operatorReason,
  collapseAssistantContent = false,
  viewerUserId,
  inTurn = false,
  ownsColleague = false,
}: ChatMessageItemProps) {
  const showProcessDetail = useShowProcessDetail();
  const senderName = assistantNameForDisplay(msg.sender_name || '', t('assistant.title', 'My Assistant'));
  const extension = msg.fileName?.split('.').pop()?.toLowerCase() ?? '';
  const fileIcon =
    extension === 'pdf'
      ? '📄'
      : extension === 'csv' || extension === 'xlsx' || extension === 'xls'
        ? '📊'
        : extension === 'docx' || extension === 'doc'
          ? '📝'
          : '📎';
  const authorizedImageUrl = sessionAuthorizedInlineImageUrl(msg.imageUrl, operatorView, operatorReason);
  const isImage = !!authorizedImageUrl && ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(extension);
  const inlinePlanId = isLeft && msg.role === 'assistant' ? extractPlanIdFromPlanModeMessage(msg.content) : null;
  const artifactCardProps = {
    agentId: effectiveAgentId, onOpenArtifact, onDownloadArtifact, operatorView, operatorReason,
  };

  // The colleague's time sits in the turn head; the user's sits under the bubble.
  const timeStr = inTurn ? '' : formatMessageTime(msg.timestamp);
  const timestampHtml = (
    <div
      className={`session-tui-message-meta ${isLeft ? 'align-left' : 'align-right'}`}
    >
      {timeStr}
      {msg.content && <CopyMessageButton text={msg.role === 'assistant' ? assistantReplyForDisplay(msg.content) : msg.content} />}
      <MessageBranchActions
        message={msg}
        checkpointMessage={checkpointMessage}
        isLeft={isLeft}
        onBranchMessage={onBranchMessage}
        onFeedbackMessage={onFeedbackMessage}
        onRewindMessage={onRewindMessage}
      />
    </div>
  );

  return (
    <div
      data-session-message-id={msg.transcriptEventId || msg.id || undefined}
      data-session-message-index={i}
      className={`session-tui-render-cell session-tui-message-row ${isLeft ? 'session-tui-message-row-assistant' : 'session-tui-message-row-user'}${inTurn ? ' v3-msg-in-turn' : ' v3-msg'}`}
    >
      {!inTurn && (
        <div className="session-tui-message-avatar">
          {isLeft ? (senderName ? senderName[0] : 'A') : 'U'}
        </div>
      )}
      <div className="session-tui-message-bubble">
        {!inTurn && isLeft && msg.sender_name && (
          <div className="session-tui-message-sender">
            {senderName}
          </div>
        )}
        {isImage ? (
          <div style={{ marginBottom: '4px' }}>
            <AuthenticatedImage
              src={authorizedImageUrl}
              alt={msg.fileName}
              style={{ maxWidth: '200px', maxHeight: '150px', borderRadius: '8px', border: '1px solid var(--border-subtle)' }}
              loading="lazy"
              pendingClassName="session-tui-image-pending"
            />
          </div>
        ) : (
          msg.fileName && (
            <div
              className="session-tui-file-chip"
              style={{ marginBottom: msg.content ? '4px' : '0' }}
            >
              <span>{fileIcon}</span>
              <span
                style={{
                  fontWeight: 500,
                  color: 'var(--text-primary)',
                  maxWidth: '200px',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {msg.fileName}
              </span>
            </div>
          )
        )}
        {/* v3: reasoning is not part of the reply; it shows only in the detailed-process view. */}
        {msg.thinking && showProcessDetail && (
          <ThinkingDisclosure thinking={msg.thinking} streaming={Boolean((msg as any)._streaming)} />
        )}
        {msg.role === 'assistant' ? (
          <AssistantMessageBody
            content={msg.content}
            streaming={Boolean((msg as any)._streaming)}
            supplemental={collapseAssistantContent}
            supplementalLabel={t('agent.chat.canonicalCardSupplement', 'Agent supplemental notes')}
          />
        ) : (
          <MemberMessageBody message={msg} />
        )}
        {msg.sendState && <div role="status" data-testid="message-send-status">
          {msg.sendState === 'queued' ? t('agent.aware.workQueued', 'Queued')
            : msg.sendState === 'sending' ? t('agent.chat.sending', 'Sending…') : <>
            {msg.sessionItem?.payload.reason_code === 'terminal_boundary_dead_letter'
              ? t('agent.chat.previousRunUnfinished', 'The previous task did not end normally. This conversation cannot continue. Please start a new conversation and try again.')
              : msg.sendError || t('agent.chat.sendRefused', 'Not sent: this message could not be accepted.')}
            {msg.retrySend && <button type="button" onClick={msg.retrySend}>{t('common.retry', 'Retry')}</button>}
          </>}
        </div>}
        {msg.role === 'user' && msg.inputAttachmentFailures?.map((file, index) => <div
          key={`${file.name}-${index}`} className="session-tui-file-chip" role="status"
        >
          <span>📎 {file.name}</span>
          <span>{t('companyMessaging.fileUnavailable')}</span>
        </div>)}
        {msg.role === 'user' && <ArtifactCards
          {...artifactCardProps}
          artifacts={msg.inputAttachments}
          viewerUserId={viewerUserId}
          ownsColleague={ownsColleague}
        />}
        <ArtifactCards
          {...artifactCardProps}
          artifacts={msg.artifacts}
          context="assistant"
        />
        {inlinePlanId && effectiveAgentId && !operatorView && (
          <div style={{ marginTop: '10px', minWidth: 'min(520px, 100%)' }} data-testid="chat-inline-plan-card">
            <InlinePlanCard agentId={effectiveAgentId} planId={inlinePlanId} />
          </div>
        )}
      </div>
      {timestampHtml}
    </div>
  );
});

function AgentChatSection({
  agentId,
  agent,
  currentUser,
  principalScopeKey = '',
  isAdmin,
  operatorReason = '',
  onOperatorAuthorityDenied,
  onLoadAllSessions,
  onCreateNewSession,
  sessionsLoading,
  sessions,
  activeSession: selectedActiveSession,
  sessionTransitionPending = false,
  branchLineage = [],
  branchLineageLoading = false,
  onSelectBranchSession,
  wsConnected,
  transportPhase = wsConnected ? 'connected' : 'reconnecting',
  transportReconnectAttempt = 0,
  onReconnectTransport,
  allSessions,
  allSessionsLoading,
  allUserFilter,
  onSetAllUserFilter,
  onSelectSession,
  onDeleteSession,
  historyContainerRef,
  onHistoryScroll,
  historyMsgs,
  historyMessagesSessionId,
  showHistoryScrollBtn,
  onScrollHistoryToBottom,
  chatContainerRef,
  onChatScroll,
  chatMessages,
  chatMessagesSessionId,
  runtimeSummary: selectedRuntimeSummary,
  agentPermissions,
  transportNotice,
  isWaiting: selectedIsWaiting,
  runtimePhase: selectedRuntimePhase = 'idle',
  terminalTranscriptPending = false,
  activeRunStatus: selectedActiveRunStatus,
  activeRunId: selectedActiveRunId,
  runtimeBudget,

  chatEndRef,
  showScrollBtn,
  onScrollToBottom,
  agentExpired,
  attachedFiles,
  onRemoveAttachedFile,
  fileInputRef,
  onHandleChatFile,
  uploading,
  attachmentRemovalPending = false,
  uploadProgress,
  uploadAbortRef,
  chatInputRef,
  chatInput,
  onSetChatInput,
  onHandlePaste,
  onSendChatMsg,
  onBranchMessage,
  onSendMessage,
  onAnswerQuestion,
  onEnterPlanMode,
  planModeRequested = false,
  onTogglePlanMode,
  goalModeRequested = false,
  onToggleGoalMode,
  sessionPermissionMode = 'auto',
  onSetSessionPermissionMode,
  sessionCommandControl = null,
  onDismissSessionCommandControl,
  onRunSessionCommand,
  onResolveSessionPermission,
  isStreaming: selectedIsStreaming,
  canAbortGeneration = true,
  onAbortGeneration,
  sessionOnly = false,
}: AgentChatSectionProps) {
  const { t } = useTranslation();
  const assistantAgentId = useAssistantAgentId(currentUser);
  const activeSession = sessionTransitionPending ? null : selectedActiveSession;
  const runtimeSummary = sessionTransitionPending ? null : selectedRuntimeSummary;
  const isWaiting = sessionTransitionPending ? false : selectedIsWaiting;
  const runtimePhase = sessionTransitionPending ? 'idle' : selectedRuntimePhase;
  const activeRunStatus = sessionTransitionPending ? null : selectedActiveRunStatus;
  const activeRunId = sessionTransitionPending ? null : selectedActiveRunId;
  const isStreaming = sessionTransitionPending ? false : selectedIsStreaming;
  const effectiveAgentId = agentId ? String(agentId) : (agent?.id ? String(agent.id) : null);

  const isReadOnlySession = !!activeSession && !shouldUseWritableSessionSurface(activeSession as any, currentUser?.id);
  const transcriptOnlySession = isTranscriptOnlySession(activeSession, currentUser?.id);
  const isDraftSession = isDraftHumanChatSession(activeSession as any);
  const canMutateSession = Boolean(activeSession) && !isReadOnlySession && agent?.action_capabilities?.can_use !== false;
  const canAnswerQuestion = canMutateSession || (activeSession?.session_kind === 'delegation_run'
    && !activeSession.operator_view && !!currentUser?.id && activeSession.user_id === currentUser.id && !agentExpired
    && agent?.action_capabilities?.can_use !== false
    && ['manage', 'use'].includes(agentPermissions?.access_level || agent?.access_level || ''));
  const baseCanUseComposer = canMutateSession && !agentExpired;
  const activeSessionId = activeSession?.id ? String(activeSession.id) : null;
  const operatorView = activeSession?.operator_view === true;
  const normalizedOperatorReason = operatorReason.trim();
  const operatorReadEnabled = !operatorView || Boolean(isAdmin && normalizedOperatorReason);
  const showRuntimePanel = useShowProcessDetail() || operatorView; // v3 w2: members see the rail only with 显示详细过程 on
  const runtimePanelMounted = Boolean(activeSession && operatorReadEnabled && showRuntimePanel);
  const sessionAuthorityMode = operatorView ? 'operator' : 'owner';
  const operatorReasonQueryKey = operatorView ? [normalizedOperatorReason] : [];
  const sessionOperatorOptions = operatorSessionRequestOptions(operatorView, normalizedOperatorReason);
  const guardOperatorRead = React.useCallback(async <T,>(request: Promise<T>): Promise<T> => {
    try {
      return await request;
    } catch (error) {
      if (operatorView && isForbiddenOperatorResponse(error)) onOperatorAuthorityDenied?.(error);
      throw error;
    }
  }, [onOperatorAuthorityDenied, operatorView]);
  const { data: sessionWorkbenchData, isLoading: sessionWorkbenchLoading, refetch: refetchSessionWorkbench } = useQuery({
    queryKey: ['chat-session-workbench', effectiveAgentId, activeSessionId, sessionAuthorityMode, ...operatorReasonQueryKey],
    queryFn: () => guardOperatorRead(
      ccParityApi.getSessionWorkbench(effectiveAgentId!, activeSessionId!, sessionOperatorOptions),
    ),
    // A draft session has no durable runtime to ask the server about.
    enabled: Boolean(effectiveAgentId && activeSessionId && !isDraftSession && operatorReadEnabled),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
  const sessionWorkbenchBase = operatorReadEnabled && sessionWorkbenchData && !Array.isArray(sessionWorkbenchData) ? sessionWorkbenchData : null;
  const toolEffectRecovery = sessionToolEffectRecoveryModel(sessionWorkbenchBase);
  const canUseComposer = baseCanUseComposer && !toolEffectRecovery.blocked;
  const resourceOperatorOptions = React.useMemo(
    () => (operatorView ? { operatorView: true, reason: normalizedOperatorReason } : undefined),
    [normalizedOperatorReason, operatorView],
  );
  const visibleHistoryMsgs = operatorReadEnabled && historyMessagesSessionId === activeSessionId ? historyMsgs : EMPTY_CHAT_MESSAGES;
  const visibleChatMessages = operatorReadEnabled && chatMessagesSessionId === activeSessionId ? chatMessages : EMPTY_CHAT_MESSAGES;
  const visibleTimeline = isReadOnlySession ? visibleHistoryMsgs : visibleChatMessages;
  const normalizedActiveRunStatus = String(activeRunStatus || '').trim().toLowerCase();
  const permissionRejectionSequence = React.useCallback((request: SessionPermissionRequest) => visibleTimeline.reduce((sequence, message) => {
    const item = message.sessionItem;
    return item?.kind === 'control_input' && item.lifecycle === 'rejected' && item.payload.kind === 'permission_response'
      && item.payload.permission_item_id === request.permission_request_id
      && isSameSessionRunId(agentChatMessageRunId(message), request.runtime_task_id || activeRunId)
      ? Math.max(sequence, item.last_sequence) : sequence;
  }, 0), [activeRunId, visibleTimeline]);
  const permissionDecisionAccepted = React.useCallback((request: SessionPermissionRequest) => {
    const runId = request.runtime_task_id || activeRunId;
    const rejectedSequence = permissionRejectionSequence(request);
    return visibleTimeline.some(message => message.sessionItem?.kind === 'tool_permission' && message.sessionItem.lifecycle === 'waiting'
      && message.sessionPermissionRequest?.permission_request_id === request.permission_request_id
      && isSameSessionRunId(agentChatMessageRunId(message), runId))
      && visibleTimeline.some(message => message.sessionItem?.kind === 'control_input'
        && ['accepted', 'applied'].includes(message.sessionItem.lifecycle) && message.sessionItem.payload.kind === 'permission_response'
        && message.sessionItem.payload.permission_item_id === request.permission_request_id
        && message.sessionItem.last_sequence > rejectedSequence && isSameSessionRunId(agentChatMessageRunId(message), runId));
  }, [activeRunId, permissionRejectionSequence, visibleTimeline]);
  const keepPermissionApplying = React.useCallback((request: SessionPermissionRequest) => {
    const runId = request.runtime_task_id || activeRunId;
    const terminalStatuses = ['completed', 'failed', 'cancelled', 'killed', 'stopped', 'needs_reconciliation'];
    const task = sessionWorkbenchBase?.runtime_tasks?.find(task => isSameSessionRunId(String(task.runtime_task_id || task.id || ''), runId));
    if ((isSameSessionRunId(runId, activeRunId) && terminalStatuses.includes(normalizedActiveRunStatus))
      || (task && terminalStatuses.includes(String(task.status)))) return false;
    const permission = visibleTimeline.find(message => message.sessionPermissionRequest?.permission_request_id === request.permission_request_id
      && isSameSessionRunId(agentChatMessageRunId(message), runId))?.sessionItem;
    return !visibleTimeline.some(message => {
      const item = message.sessionItem;
      if (!item || !isSameSessionRunId(agentChatMessageRunId(message), runId)) return false;
      if (item.kind === 'runtime_failure' && item.scope.level === 'run' && item.lifecycle === 'recorded') return true;
      if (item.kind !== 'run') return false;
      const terminal = terminalRuntimePhaseForSessionEvent(item.kind, item.lifecycle, item.payload);
      if (['done', 'failed', 'cancelled'].includes(terminal || '') || item.lifecycle === 'killed') return true;
      if (permissionDecisionAccepted(request)) return false;
      if (item.payload?.reason_code === 'company_approval_required') return true;
      if (item.lifecycle === 'waiting') return item.payload?.reason_code !== 'tool_permission_required'
        || item.payload.permission_item_id !== request.permission_request_id;
      return Boolean(permission && ['queued', 'running'].includes(item.lifecycle) && item.last_sequence > permission.last_sequence);
    });
  }, [activeRunId, normalizedActiveRunStatus, permissionDecisionAccepted, sessionWorkbenchBase, visibleTimeline]);
  const unfinishedRunStatus = ['created', 'pending', 'queued', 'running', 'started', 'in_progress', 'resuming',
    'waiting', 'waiting_user', 'suspended', 'resumable'].includes(normalizedActiveRunStatus);
  const rewindUnavailableReason = isStreaming
    || isWaiting
    || unfinishedRunStatus
    ? t(
      'sessionWorkbench.rewind.activeRunBlocked',
      'Stop the current turn before rewinding. Creating a new branch session remains available.',
    )
    : null;
  const {
    selectedId: selectedThreadItemId,
    selectedItem: selectedThreadItem,
    selectItem: selectThreadItem,
    clearSelection: clearThreadItemSelection,
    inspectorRevealRequest: threadItemRevealRequest,
  } = useThreadItemRuntimeController(activeSessionId, visibleTimeline);

  const [runtimePanelCollapsed, setRuntimePanelCollapsed] = useResponsiveRuntimePanel(operatorView ? 'operator' : 'user');
  useOperatorInspectorReveal(threadItemRevealRequest, setRuntimePanelCollapsed);
  const [focusedWorkflow, setFocusedWorkflow] = React.useState<RuntimeSectionItemModel | null>(null);
  const [focusedGitCheckpointId, setFocusedGitCheckpointId] = React.useState<string | null>(null);
  const gitScrollFrameRef = React.useRef<number | null>(null);
  const childAuthorityIdentity = operatorView
    ? (operatorReadEnabled
        ? `operator:${principalScopeKey}:${currentUser?.id ?? ''}:${currentUser?.role ?? ''}:${effectiveAgentId ?? ''}:${activeSessionId ?? ''}:${normalizedOperatorReason}`
        : 'operator:unavailable')
    : `owner:${principalScopeKey}:${currentUser?.id ?? ''}:${currentUser?.role ?? ''}:${effectiveAgentId ?? ''}:${activeSessionId ?? ''}`;
  const [projectContext, setProjectContext] = React.useState<{ scope: string; selection: SelectedProjectContext | null } | null>(null);
  const [projectSending, setProjectSending] = React.useState(false);
  const [projectPickerOpen, setProjectPickerOpen] = React.useState(false);
  const [projectSendError, setProjectSendError] = React.useState('');
  const projectAttempt = React.useRef<{ fingerprint: string; inputId: string } | null>(null);
  const projectScopeRef = React.useRef(childAuthorityIdentity);
  projectScopeRef.current = childAuthorityIdentity;
  const selectedProjectContext = projectContext?.scope === childAuthorityIdentity ? projectContext.selection : null;
  React.useEffect(() => { setProjectSending(false); setProjectSendError(''); projectAttempt.current = null; }, [childAuthorityIdentity]);
  const { artifactPreview, closeArtifactPreview, downloadArtifactFile, openArtifact } = useArtifactPreview({
    authorityIdentity: childAuthorityIdentity,
    effectiveAgentId,
    guardOperatorRead,
    operatorView,
    resourceOperatorOptions,
  });
  // v3-cards: the canvas opens by itself on desktop when a result appears.
  useAutoOpenResult({ enabled: operatorReadEnabled && !operatorView && !isDraftSession && (isReadOnlySession ? historyMessagesSessionId : chatMessagesSessionId) === activeSessionId, sessionId: activeSessionId, messages: visibleTimeline, openArtifact, authorityKey: childAuthorityIdentity });
  const previousChildAuthorityIdentityRef = React.useRef(childAuthorityIdentity);
  const checkpointAutoFocusBlockedIdentityRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (previousChildAuthorityIdentityRef.current !== childAuthorityIdentity) {
      checkpointAutoFocusBlockedIdentityRef.current = childAuthorityIdentity;
    }
    previousChildAuthorityIdentityRef.current = childAuthorityIdentity;
    setFocusedWorkflow(null);
    setFocusedGitCheckpointId(null);
    clearThreadItemSelection();
  }, [childAuthorityIdentity, clearThreadItemSelection]);

  const composerRuntime = buildComposerRuntimePresentation(runtimeSummary);
  const runtimeUsageLabel = composerRuntime.contextUsedPercent !== null && composerRuntime.contextUsedPercent >= 75
    ? t('agent.chat.composer.contextUsage', 'Context {{percent}}%', { percent: composerRuntime.contextUsedPercent })
    : '';
  const runtimeUsageTitle = composerRuntime.contextUsedPercent !== null && composerRuntime.contextUsedPercent >= 75
    ? t(
      'agent.chat.composer.contextUsageTitle',
      '{{percent}}% of this conversation context is in use.',
      { percent: composerRuntime.contextUsedPercent },
    )
    : '';
  const agentDisplayName = agent?.agent_class === 'internal_system' && agent?.name === '__system_hr__'
    ? t('agentCreate.hrAgentName', 'HR Agent')
    : effectiveAgentId === assistantAgentId
      ? assistantNameForDisplay(agent?.name || '', t('assistant.title')) || t('assistant.title')
      : assistantNameForViewer({ name: agent?.name || '', agentId: effectiveAgentId, assistantAgentId, t });
  const permissionModeLabel = getSessionPermissionModeLabel(sessionPermissionMode, t);
  const permissionModeVisible = sessionPermissionModeVisible(agent, sessionPermissionMode, planModeRequested, goalModeRequested);
  const projectContextAvailable = !operatorView && !isDraftSession && activeSession?.audience_kind !== 'group' && Boolean(currentUser?.id && activeSessionId);
  // Remote A2A work is on demand (retrospective §7.3): nothing remote renders
  // on the default chat surface; the "+" menu keeps reply / cancel / recover
  // reachable. Closing only hides the panel so an unconfirmed request keeps
  // its nonce; a conversation change unmounts the instance.
  const [remoteWorkPanel, setRemoteWorkPanel] = React.useState<{ scope: string; open: boolean } | null>(null);
  const remoteWorkMounted = remoteWorkPanel?.scope === childAuthorityIdentity;
  const remoteWorkOpen = Boolean(remoteWorkMounted && remoteWorkPanel?.open);
  // Remote A2A is frozen (complete plan, remote A2A rows): offer it only where loaded data says the work is remote (a remote colleague, or files remote work returned).
  const sessionHasRemoteWork = agent?.agent_type === 'remote_a2a' || visibleTimeline.some((message) => message.eventType === 'remote_a2a_artifacts');
  const remoteWorkAvailable = sessionHasRemoteWork && !operatorView && Boolean(effectiveAgentId && activeSession?.id && !isDraftSession)
    && (canUseComposer || (agent?.deactivation_reason === 'retirement_pending'
      && (activeSession?.user_id === currentUser?.id || activeSession?.audience_kind === 'group')));
  const remoteWorkElement = remoteWorkMounted ? (
    <RemoteA2AWorkControls key={`remote-work:${childAuthorityIdentity}`} agentId={effectiveAgentId!}
      sessionId={String(activeSession!.id)} open={remoteWorkOpen}
      onClose={() => setRemoteWorkPanel({ scope: childAuthorityIdentity, open: false })} />
  ) : null;
  const composerIntentLabel = getComposerIntentLabel(planModeRequested, goalModeRequested, t);
  const modelBadgeLabel = composerRuntime.modelLabel || t('agent.chat.composer.currentModel', 'Current model');
  const modelBadgeTitle = [modelBadgeLabel, runtimeUsageTitle].filter(Boolean).join(' · ');

  const focusChatInput = React.useCallback(() => {
    setTimeout(() => chatInputRef.current?.focus(), 0);
  }, [chatInputRef]);

  const setComposerAction = React.useCallback(
    (action: ComposerActionKey) => {
      if (action === 'upload') {
        fileInputRef.current?.click();
        return;
      }
      if (action === 'plan') {
        onTogglePlanMode?.();
        focusChatInput();
        return;
      }
      if (action === 'goal') {
        onToggleGoalMode?.();
        focusChatInput();
        return;
      }
      if (action === 'schedule') {
        onSetChatInput(composerShortcutText(action));
        focusChatInput();
        return;
      }
      if (action === 'project') { setProjectPickerOpen(true); focusChatInput(); return; }
      if (action === 'remote') {
        // A real toggle: the menu entry opens the panel or hides it again.
        setRemoteWorkPanel((panel) => (panel?.scope === childAuthorityIdentity && panel.open
          ? { scope: childAuthorityIdentity, open: false } : { scope: childAuthorityIdentity, open: true }));
        focusChatInput();
      }
    },
    [childAuthorityIdentity, fileInputRef, focusChatInput, onSetChatInput, onToggleGoalMode, onTogglePlanMode],
  );

  const sendFromComposer = React.useCallback(async () => {
    if (attachmentRemovalPending) return;
    if (!selectedProjectContext) { onSendChatMsg(); return; }
    if (projectSending) return;
    if (chatInput.trim().startsWith('/')) { setProjectSendError(t('projects.contextCommandUnsupported')); return; }
    const scope = childAuthorityIdentity;
    const fingerprint = JSON.stringify([scope, selectedProjectContext, chatInput, attachedFiles, planModeRequested, goalModeRequested, sessionPermissionMode]);
    const request = projectAttempt.current?.fingerprint === fingerprint ? projectAttempt.current
      : { fingerprint, inputId: globalThis.crypto.randomUUID() };
    projectAttempt.current = request;
    setProjectSending(true); setProjectSendError('');
    try {
      const accepted = await onSendChatMsg({ inputId: request.inputId, expectedSessionId: activeSessionId || undefined,
        parts: [{ ...selectedProjectContext }] });
      if (projectScopeRef.current !== scope) return;
      if (accepted === true) { setProjectContext(null); projectAttempt.current = null; }
      else setProjectSendError(t('projects.contextSendUnconfirmed'));
    } catch { if (projectScopeRef.current === scope) setProjectSendError(t('projects.contextSendUnconfirmed')); }
    finally { if (projectScopeRef.current === scope) setProjectSending(false); }
  }, [onSendChatMsg, selectedProjectContext, projectSending, chatInput, attachedFiles, planModeRequested, goalModeRequested,
    sessionPermissionMode, childAuthorityIdentity, activeSessionId, attachmentRemovalPending, t]);

  const composerPlaceholder =
    attachedFiles.length > 0
        ? t('agent.chat.askAboutFile', { name: attachedFiles.length === 1 ? attachedFiles[0].name : `${attachedFiles.length} files` })
        : visibleChatMessages.length === 0
          ? t('v3Shell.composer.placeholderEmpty', 'Hand me anything, or drag files in')
          : t('v3Shell.composer.placeholder', 'Hand it to {{name}}…', { name: agentDisplayName });

	  const startBranchAction = React.useCallback(
	    async (message: AgentChatMessage) => {
	      if (!onBranchMessage) return;
	      await onBranchMessage(message, 'branch');
	    },
	    [onBranchMessage],
	  );

  const submitMessageFeedback = React.useCallback(
    async (message: AgentChatMessage, label: RecordSessionFeedbackInput['label']) => {
      const sessionId = activeSession?.id ? String(activeSession.id) : null;
      if (!effectiveAgentId || !sessionId || !message.id) return;
      const messageId = String(message.id);
      try {
        const input = buildMessageFeedbackInput(messageId, label, message.sessionItem);
        await chatApi.recordSessionFeedback(effectiveAgentId, sessionId, input);
        showAppToast(t('agent.chat.feedback.recorded', 'Feedback recorded.'), 'success');
      } catch (error: any) {
        showAppToast(
          t('agent.chat.feedback.failed', 'Failed to record feedback: {{message}}', {
            message: error?.message || String(error),
          }),
          'error',
        );
      }
    },
    [activeSession?.id, effectiveAgentId, t],
  );

	  const rewindFromMessage = React.useCallback(
	    async (message: AgentChatMessage) => {
	      if (!message.transcriptEventId || !onRunSessionCommand || rewindUnavailableReason) return;
	      await onRunSessionCommand('rewind', { checkpoint_event_id: String(message.transcriptEventId) });
	    },
	    [onRunSessionCommand, rewindUnavailableReason],
	  );

  const requestSubagentRetry = React.useCallback(
    async (worker: RuntimeSectionItemModel) => {
      if (!onSendMessage || !subagentWorkerRecoveryModel(worker).canRequestNewWorker) return;
      const workerLabel = runtimeItemDisplayLabel(worker, 'Sub-agent worker');
      const evidence = worker.summary ? ` 已有失败证据：${worker.summary}` : '';
      await onSendMessage(
        `请检查一次性 Sub-agent“${workerLabel}”失败的原因。若确认不会重复外部副作用，请保留已有证据，并以同一任务要求创建一个新的 Worker 重试；不要复用或继续原 Worker。${evidence}`,
      );
    },
    [onSendMessage],
  );

  React.useEffect(() => {
    const input = chatInputRef.current;
    if (!input) return;
    input.style.height = '0px';
    const nextHeight = computeComposerHeight(input.scrollHeight);
    input.style.height = `${nextHeight}px`;
    input.style.overflowY = nextHeight >= 160 ? 'auto' : 'hidden';
  }, [chatInput, chatInputRef]);

  const renderEventMessage = React.useCallback(
    (msg: AgentChatMessage, index: number) => {
      if (msg.eventType === 'remote_a2a_artifacts' && msg.artifacts?.length) {
        return <div key={msg.transcriptEventId || msg.id || `remote-files-${index}`} className="session-tui-render-cell">
          <ArtifactCards agentId={effectiveAgentId} artifacts={msg.artifacts} onOpenArtifact={openArtifact}
            onDownloadArtifact={downloadArtifactFile}
            context="assistant" operatorView={operatorView} operatorReason={normalizedOperatorReason} />
        </div>;
      }
      const permissionRequest = msg.sessionPermissionRequest;
      const item = msg.threadItem || normalizeThreadItemPayload({
        id: msg.transcriptEventId || msg.id || `legacy-event-${index}`,
        eventType: msg.eventType,
        content: msg.content,
        status: msg.eventStatus,
        tool_name: msg.toolName,
        action: msg.eventAction,
        title: msg.eventTitle,
        runtime_task_id: msg.eventRuntimeTaskId,
        child_session_id: msg.eventChildSessionId,
        permission_request: permissionRequest,
        created_at: msg.timestamp,
      });
      if (!item) return null;
      if (!shouldRenderThreadItemInConversation(item, Boolean(activeSession?.operator_view))
        && !(msg.role === 'tool_call' && item.audience === 'user'
          && (item.item_type === 'tool_call' || item.item_type === 'tool_result'))) return null;
      // In a group conversation only the requester sees the proposal and the
      // resolve actions; everyone else waits for their decision.
      const permissionReadOnly = activeSession?.audience_kind === 'group'
        && permissionRequest != null
        && permissionRequest.requested_by_user_id !== currentUser?.id;
      const permissionActions = canAnswerQuestion && permissionRequest && msg.eventStatus === 'session_permission_required' ? (
        <SessionPermissionActions
          permissionRequest={permissionRequest}
          decisionAccepted={permissionDecisionAccepted(permissionRequest)}
          keepApplying={keepPermissionApplying(permissionRequest)}
          rejectionSequence={permissionRejectionSequence(permissionRequest)}
          readOnly={permissionReadOnly}
          onResolveSessionPermission={onResolveSessionPermission}
          showArgumentDetails={false}
          t={t}
        />
      ) : null;
      const retryAnchor = !toolEffectRecovery.blocked
        && item.event_type !== 'source_access_notice'
        && (item.item_type === 'error' ? item.user_action?.kind === 'retry_turn'
          : item.item_type === 'warning' && item.item_data.retryable)
        ? findRetryAnchorMessage(visibleTimeline, index)
        : null;
      const recoveryActions = canMutateSession && retryAnchor && onBranchMessage ? (
        <button
          type="button"
          className={isFailureCard(item) ? 'btn btn-primary' : 'btn btn-secondary'}
          data-testid="thread-item-retry-turn"
          onClick={() => void onBranchMessage(retryAnchor, 'edit', retryAnchor.content)}
        >
          {t('sessionWorkbench.threadItem.retryTurn', 'Retry turn')}
        </button>
      ) : null;

      return (
        <div
          key={`event-${getChatMessageKey(msg, index, 'event')}`}
          className="session-tui-render-cell"
          style={{ marginBottom: '8px' }}
          data-runtime-link-id={msg.eventRuntimeTaskId || msg.eventChildSessionId || undefined}
          onMouseEnter={() => setRuntimeLinkHighlight(msg.eventRuntimeTaskId || msg.eventChildSessionId, true)}
          onMouseLeave={() => setRuntimeLinkHighlight(msg.eventRuntimeTaskId || msg.eventChildSessionId, false)}
        >
          <ThreadItemRenderer
            item={item}
            selected={selectedThreadItemId === item.id}
            onSelect={item.audience === 'operator' && activeSession?.operator_view ? selectThreadItem : undefined}
            approvalActions={permissionActions}
            approvalArguments={item.item_type === 'approval_request' && !permissionReadOnly
              ? permissionRequest?.arguments
              : undefined}
            actions={recoveryActions || isFailureCard(item) ? <>{recoveryActions}<FailureFollowUp item={item} stepsDone={stepsDoneBefore(visibleTimeline, index)} steps={turnSteps(visibleTimeline, index)} /></> : undefined}
          />
        </div>
      );
    },
    [activeSession?.operator_view, activeSession?.audience_kind, currentUser?.id, canMutateSession, canAnswerQuestion, onBranchMessage, onResolveSessionPermission, keepPermissionApplying, permissionDecisionAccepted, permissionRejectionSequence, selectThreadItem, selectedThreadItemId, t, toolEffectRecovery.blocked, visibleTimeline, effectiveAgentId, openArtifact, downloadArtifactFile, operatorView, normalizedOperatorReason],
  );

  const renderInlinePlanToolCall = (msg: AgentChatMessage, index: number) => {
    if (isSupersededCreationCard(visibleTimeline, index)) return null;
    const questionForAnotherReader = activeSession?.audience_kind === 'group'
      && msg.toolMeta?.kind === 'user_clarification' && msg.toolMeta.requestedByUserId !== currentUser?.id;
    return (
    <div
      key={`tool-inline-${getChatMessageKey(msg, index, 'tool')}`}
      className="session-tui-render-cell"
      style={{ marginBottom: '8px' }}
      data-testid="chat-inline-plan-tool-call"
    >
      <StructuredToolResultBody
        toolName={msg.toolName}
        toolMeta={msg.toolMeta}
        toolResult={msg.toolResult}
        toolRawResult={msg.toolRawResult}
        agentId={canMutateSession && !questionForAnotherReader ? effectiveAgentId ?? undefined : undefined}
        sessionId={activeSession?.id}
        agentName={agent?.name}
        submitted={isClarificationCardAnsweredByLaterUserMessage(visibleTimeline, index)}
        questionItemId={msg.transcriptEventId || undefined}
        onAnswerQuestion={canAnswerQuestion && !questionForAnotherReader ? onAnswerQuestion : undefined}
        onSendMessage={canMutateSession ? onSendMessage : undefined}
        onEnterPlanMode={canMutateSession ? onEnterPlanMode : undefined}
      />
      {canAnswerQuestion && msg.sessionPermissionRequest && (
        <SessionPermissionActions
          permissionRequest={msg.sessionPermissionRequest}
          decisionAccepted={permissionDecisionAccepted(msg.sessionPermissionRequest)}
          keepApplying={keepPermissionApplying(msg.sessionPermissionRequest)}
          rejectionSequence={permissionRejectionSequence(msg.sessionPermissionRequest)}
          readOnly={activeSession?.audience_kind === 'group' && msg.sessionPermissionRequest.requested_by_user_id !== currentUser?.id}
          onResolveSessionPermission={onResolveSessionPermission}
          t={t}
        />
      )}
      <ArtifactCards
        agentId={effectiveAgentId}
        artifacts={msg.artifacts}
        onOpenArtifact={openArtifact}
        onDownloadArtifact={downloadArtifactFile}
        context="tool"
        operatorView={operatorView} operatorReason={normalizedOperatorReason}
      />
    </div>
    );
  };
	  const renderConversationMessage = (
    message: AgentChatMessage,
    index: number,
    isLeft: boolean,
    checkpointByIndex: Map<number, AgentChatMessage>,
  ) => {
	    if (message.role === 'event') {
	      return renderEventMessage(message, index);
    }
    if (message.role === 'tool_call') {
      if (isInlineToolCardMessage(message)) return renderInlinePlanToolCall(message, index);
      return null;
    }
	    if (message.role === 'assistant' && !message.content?.trim()) {
	      return null;
	    }
	    return (
	      <ChatMessageItem
	        key={getChatMessageKey(message, index, isLeft ? 'assistant' : 'user')}
	        msg={message}
	        i={index}
	        isLeft={isLeft}
	        checkpointMessage={message.role === 'assistant' ? checkpointByIndex.get(index) || null : null}
          viewerUserId={currentUser?.id}
          ownsColleague={viewerOwnsColleague}
          effectiveAgentId={effectiveAgentId}
          onOpenArtifact={openArtifact}
          onDownloadArtifact={downloadArtifactFile}
          onBranchMessage={canMutateSession ? startBranchAction : undefined}
          onFeedbackMessage={canMutateSession ? submitMessageFeedback : undefined}
          onRewindMessage={canMutateSession && !rewindUnavailableReason ? rewindFromMessage : undefined}
          t={t}
          operatorView={operatorView} operatorReason={normalizedOperatorReason}
          collapseAssistantContent={shouldCollapseAssistantSupplement(visibleTimeline, index)}
          inTurn={isLeft}
	      />
	    );
	  };

  // v3-cards: ask a colleague that did not finish to look again (design .dele).
  const retryDelegation = canMutateSession && onSendMessage
    ? (name: string) => void onSendMessage(t('v3Cards.delegation.retryMessage', 'Please ask {{name}} to look at it once more.', { name }))
    : undefined;

  // Mirrors the upload endpoint: the colleague's owner (owner_user_id, else creator_id) is who the saved material belongs to.
  const colleagueOwnerId = [agent?.owner_user_id, agent?.creator_id].find((value) => value);
  const viewerOwnsColleague = Boolean(currentUser?.id && colleagueOwnerId && String(colleagueOwnerId) === String(currentUser.id));

  const renderConversationMessages = (
    messages: AgentChatMessage[],
    resolveIsLeft: (message: AgentChatMessage, index: number) => boolean,
    timelineModel?: ThreadTimelineModel,
  ) => {
    const nodes: React.ReactNode[] = [];
    const checkpointByIndex = buildPreviousUserCheckpointMap(messages);
    const model = timelineModel ?? buildThreadTimeline({
      messages,
      activeSession,
      runtimeSummary,
      isWaiting: false,
      isStreaming: false,
      activeRunStatus: null,
      runtimePhase,
    });
    const boundaryMessageIndexes = new Set(model.cells.filter(cell => cell.kind === 'boundary').map(cell => cell.index));

    // v3: everything one colleague says in a row (the process line, the answer,
    // the cards) sits in one turn with one face, one name and one time.
    const colleagueName = assistantNameForViewer({ name: agent?.name || '', agentId: effectiveAgentId, assistantAgentId, t });
    const colleagueTone = wearsAssistantFace(effectiveAgentId, assistantAgentId, agent?.name) ? 'ink' as const : undefined;
    const { join: joinTurn, flush: flushTurn } = createTurnGrouper(nodes, { id: effectiveAgentId || colleagueName, name: colleagueName, tone: colleagueTone });

    const lastRunCell = [...model.cells].reverse().find((cell) => cell.kind === 'active_run'); // only the latest stopped run offers 接着做
    model.cells.forEach((cell) => {
      if (cell.kind === 'user_turn' || cell.kind === 'assistant_final') {
        const isLeft = resolveIsLeft(cell.message, cell.index);
        const node = renderConversationMessage(cell.message, cell.index, isLeft, checkpointByIndex);
        // Delegation cards follow the final reply they belong to, inside the same turn.
        const delegationCards = cell.kind === 'assistant_final' ? (
          <DelegationCards key={`final-${cell.index}-dele`} source={cell.message.runSourceMessages || []} onRetry={retryDelegation} />
        ) : null;
        if (isLeft && node && cell.message.role !== 'event' && cell.message.role !== 'tool_call') {
          joinTurn(String(cell.index), node, cell.message);
          if (delegationCards) joinTurn(`${cell.index}:delegation`, delegationCards);
          return;
        }
        flushTurn();
        nodes.push(node, delegationCards);
        return;
      }
      if (cell.kind === 'active_run') {
        joinTurn(
          cell.id,
          <div
            key={cell.id}
            className="session-tui-render-cell session-tui-active-run-cell v3-run-cell"
            data-testid="active-run-cell"
          >
            <RunDisclosureBlock
              timeline={cell.timeline}
              presentationKey={activeSessionId && (cell.runId || cell.timeline.startedAt)
                ? `${activeSessionId}:${cell.runId || cell.timeline.startedAt}`
                : null}
              viewerOwnsSession={!operatorView && activeSession?.audience_kind !== 'group'
                && Boolean(currentUser?.id) && String(activeSession?.user_id ?? '') === String(currentUser.id)}
              agentId={effectiveAgentId} runId={cell.runId}
              onStop={canAbortGeneration ? onAbortGeneration : undefined}
              onContinue={canMutateSession && onSendMessage && cell === lastRunCell ? (message) => void onSendMessage(message) : undefined}
            />
            {cell.sourceMessages.filter(entry => !boundaryMessageIndexes.has(entry.index)).map((entry) => (
              entry.message.role === 'event'
                ? renderEventMessage(entry.message, entry.index)
                : isInlineToolCardMessage(entry.message)
                  ? renderInlinePlanToolCall(entry.message, entry.index)
                  : null
            ))}
            <DelegationCards source={cell.sourceMessages.map((entry) => entry.message)} onRetry={retryDelegation} />
          </div>,
        );
        return;
      }
      // v3 fix: an event boundary (the failure card) is the colleague's turn too: same column, the turn's own gap above it.
      const node = renderConversationMessage(cell.message, cell.index, resolveIsLeft(cell.message, cell.index), checkpointByIndex);
      if (cell.message.role === 'event') joinTurn(`${cell.index}:boundary`, node); else { flushTurn(); nodes.push(node ?? renderEventMessage(cell.message, cell.index)); }
    });
    flushTurn();

    return nodes;
  };

  React.useEffect(() => {
    setFocusedWorkflow(null);
  }, [activeSessionId]);
  const activeSessionHydrating = Boolean(activeSessionId) && (
    isReadOnlySession ? historyMessagesSessionId !== activeSessionId : chatMessagesSessionId !== activeSessionId
  );
  const branchLineageRowsForGitLine = React.useMemo(
    () => (operatorReadEnabled && branchLineage.length > 1 ? buildBranchLineageRows(branchLineage) : []),
    [branchLineage, operatorReadEnabled],
  );
  const gitLineAxisSessionId = React.useMemo(() => {
    const activeLineageItem = branchLineage.find((item) => String(item.id) === String(activeSessionId || ''));
    const activeLineageBranch = activeLineageItem?.branch || {};
    const activeLineageRootId = activeLineageItem?.root_session_id || stringValue(activeLineageBranch.root_session_id);
    if (activeLineageRootId) return String(activeLineageRootId);
    if (activeSession?.root_session_id) return String(activeSession.root_session_id);
    const rootRow = branchLineageRowsForGitLine.find((row) => row.depth === 0);
    return rootRow?.id ? String(rootRow.id) : activeSessionId;
  }, [activeSession?.root_session_id, activeSessionId, branchLineage, branchLineageRowsForGitLine]);
  const shouldUseGitLineAxisSession = Boolean(
    branchLineage.length > 1
      && gitLineAxisSessionId
      && activeSessionId
      && String(gitLineAxisSessionId) !== String(activeSessionId),
  );
  const { data: sessionIndexData } = useQuery({
    queryKey: ['chat-session-index', effectiveAgentId, activeSessionId, sessionAuthorityMode, ...operatorReasonQueryKey],
    queryFn: () => guardOperatorRead(
      chatApi.getSessionIndex(effectiveAgentId!, activeSessionId!, sessionOperatorOptions),
    ),
    enabled: Boolean(effectiveAgentId && activeSessionId && !isDraftSession && operatorReadEnabled),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
  const { data: sessionDecisionData, refetch: refetchSessionDecisions } = useQuery({
    queryKey: ['chat-session-decisions', effectiveAgentId, activeSessionId, sessionAuthorityMode, ...operatorReasonQueryKey],
    queryFn: () => guardOperatorRead(
      chatApi.listSessionDecisions(effectiveAgentId!, activeSessionId!, sessionOperatorOptions),
    ),
    enabled: Boolean(effectiveAgentId && activeSessionId && !isDraftSession && !transcriptOnlySession && runtimePanelMounted), // v3 w2: only the rail reads decisions
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
  const sessionDecisions = operatorReadEnabled && Array.isArray(sessionDecisionData)
    ? sessionDecisionData as SessionDecisionTrace[]
    : [];
  const submitDecisionFeedback = React.useCallback(
    async (decision: SessionDecisionTrace, label: RecordSessionFeedbackInput['label']) => {
      if (!effectiveAgentId || !activeSessionId) return;
      try {
        await chatApi.recordSessionFeedback(effectiveAgentId, activeSessionId, {
          label,
          decision_id: decision.id,
        });
        await refetchSessionDecisions?.();
        showAppToast(t('agent.chat.feedback.recorded', 'Feedback recorded.'), 'success');
      } catch (error: any) {
        showAppToast(
          t('agent.chat.feedback.failed', 'Failed to record feedback: {{message}}', {
            message: error?.message || String(error),
          }),
          'error',
        );
      }
    },
    [activeSessionId, effectiveAgentId, refetchSessionDecisions, t],
  );
  const handleWorkflowAction = React.useCallback(
    async (action: WorkflowRunActionModel) => {
      if (!effectiveAgentId || !action.runId) return;
      try {
        if (action.action === 'cancel') {
          await cancelWorkflowRun(effectiveAgentId, action.runId);
        } else if (action.action === 'promote') {
          await submitWorkflowPromotionProposal(effectiveAgentId, action.runId);
        } else if (action.action === 'approve_gate' || action.action === 'reject_gate') {
          if (!action.stepId) throw new Error('Workflow gate step is missing');
          await decideWorkflowGate(
            effectiveAgentId,
            action.runId,
            action.stepId,
            action.action === 'approve_gate' ? 'approve' : 'reject',
          );
        } else {
          await repairWorkflowRun(effectiveAgentId, action.runId);
        }
        await refetchSessionWorkbench();
        showAppToast(t('sessionWorkbench.workflowRunWindow.actionQueued', 'Workflow action queued.'), 'success');
      } catch (error: any) {
        showAppToast(
          t('sessionWorkbench.workflowRunWindow.actionFailed', 'Workflow action failed: {{message}}', {
            message: error?.message || String(error),
          }),
          'error',
        );
      }
    },
    [effectiveAgentId, refetchSessionWorkbench, t],
  );
  const { data: sessionContextUsageData } = useQuery({
    queryKey: ['chat-session-context-usage', effectiveAgentId, activeSessionId, sessionAuthorityMode, ...operatorReasonQueryKey],
    queryFn: () => guardOperatorRead(
      ccParityApi.getSessionContextUsage(effectiveAgentId!, activeSessionId!, sessionOperatorOptions),
    ),
    enabled: Boolean(effectiveAgentId && activeSessionId && !isDraftSession && !transcriptOnlySession && operatorReadEnabled),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
  const { data: gitLineAxisSessionIndexData, isLoading: gitLineAxisSessionIndexLoading } = useQuery({
    queryKey: ['chat-session-index', effectiveAgentId, gitLineAxisSessionId, 'gitline-axis', sessionAuthorityMode, ...operatorReasonQueryKey],
    queryFn: () => guardOperatorRead(
      chatApi.getSessionIndex(effectiveAgentId!, gitLineAxisSessionId!, sessionOperatorOptions),
    ),
    enabled: Boolean(effectiveAgentId && gitLineAxisSessionId && shouldUseGitLineAxisSession && operatorReadEnabled),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
  // The branch-axis workbench is only a checkpoints fallback — fetch it just
  // when the axis session index came back without checkpoints (plan D3).
  const gitLineAxisIndexMissingCheckpoints = Boolean(
    gitLineAxisSessionIndexData
      && !(
        Array.isArray((gitLineAxisSessionIndexData as { checkpoints?: unknown[] })?.checkpoints)
        && ((gitLineAxisSessionIndexData as { checkpoints?: unknown[] }).checkpoints as unknown[]).length > 0
      ),
  );
  const { data: gitLineAxisSessionWorkbenchData, isLoading: gitLineAxisSessionWorkbenchLoading } = useQuery({
    queryKey: ['chat-session-workbench', effectiveAgentId, gitLineAxisSessionId, 'gitline-axis', sessionAuthorityMode, ...operatorReasonQueryKey],
    queryFn: () => guardOperatorRead(
      ccParityApi.getSessionWorkbench(effectiveAgentId!, gitLineAxisSessionId!, sessionOperatorOptions),
    ),
    enabled: Boolean(effectiveAgentId && gitLineAxisSessionId && shouldUseGitLineAxisSession && gitLineAxisIndexMissingCheckpoints && operatorReadEnabled),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
  const sessionIndex = operatorReadEnabled && sessionIndexData && !Array.isArray(sessionIndexData) ? sessionIndexData : null;
  const sessionContextUsage = operatorReadEnabled && sessionContextUsageData && !Array.isArray(sessionContextUsageData)
    ? sessionContextUsageData as SessionContextUsage
    : null;
  const sessionWorkbench = React.useMemo<SessionWorkbench | null>(() => {
    if (!sessionWorkbenchBase) return null;
    if (!sessionContextUsage) return sessionWorkbenchBase;
    return {
      ...sessionWorkbenchBase,
      context_usage: sessionContextUsage,
    };
  }, [sessionContextUsage, sessionWorkbenchBase]);
  const gitLineAxisSessionIndex = operatorReadEnabled && gitLineAxisSessionIndexData && !Array.isArray(gitLineAxisSessionIndexData)
    ? gitLineAxisSessionIndexData
    : null;
  const gitLineAxisSessionWorkbench = operatorReadEnabled && gitLineAxisSessionWorkbenchData && !Array.isArray(gitLineAxisSessionWorkbenchData)
    ? gitLineAxisSessionWorkbenchData
    : null;
  const getCheckpointsFromSessionSurfaces = React.useCallback((
    indexData: typeof sessionIndex,
    workbenchData: SessionWorkbench | null,
  ): Array<Record<string, unknown>> => {
    const indexCheckpoints = Array.isArray(indexData?.checkpoints) ? indexData.checkpoints : [];
    if (indexCheckpoints.length > 0) return indexCheckpoints;
    const workbenchCheckpoints = Array.isArray(workbenchData?.turn?.checkpoints)
      ? workbenchData.turn.checkpoints
      : [];
    return workbenchCheckpoints;
  }, []);
  const activeSessionGitCheckpoints = React.useMemo<Array<Record<string, unknown>>>(() => (
    getCheckpointsFromSessionSurfaces(sessionIndex, sessionWorkbench)
  ), [getCheckpointsFromSessionSurfaces, sessionIndex, sessionWorkbench]);
  const gitLineAxisSessionCheckpoints = React.useMemo<Array<Record<string, unknown>>>(() => (
    getCheckpointsFromSessionSurfaces(gitLineAxisSessionIndex, gitLineAxisSessionWorkbench)
  ), [getCheckpointsFromSessionSurfaces, gitLineAxisSessionIndex, gitLineAxisSessionWorkbench]);
  const sessionGitCheckpoints = React.useMemo<Array<Record<string, unknown>>>(() => {
    if (shouldUseGitLineAxisSession && gitLineAxisSessionCheckpoints.length > 0) {
      return gitLineAxisSessionCheckpoints;
    }
    return activeSessionGitCheckpoints;
  }, [activeSessionGitCheckpoints, gitLineAxisSessionCheckpoints, shouldUseGitLineAxisSession]);
  const sessionGitLineLoading = branchLineageLoading || Boolean(
    shouldUseGitLineAxisSession
      && gitLineAxisSessionCheckpoints.length === 0
      && (gitLineAxisSessionIndexLoading || gitLineAxisSessionWorkbenchLoading),
  );
  const checkpointIdSignature = React.useMemo(
    () => sessionGitCheckpoints.map(sessionCheckpointId).filter(Boolean).join('|'),
    [sessionGitCheckpoints],
  );
  const activeRunRecord = sessionWorkbench?.active_run && isRuntimeRecord(sessionWorkbench.active_run)
    ? sessionWorkbench.active_run
    : null;
  const runtimeRecord = runtimeSummary?.runtime as Record<string, unknown> | undefined;
  const activeRuntimeTaskId = stringValue(
    activeRunRecord?.runtime_task_id
      || activeRunRecord?.id
      || runtimeRecord?.runtime_task_id
      || runtimeRecord?.task_id,
  );
  const teamMemberWindow = isTeamMemberSession(activeSession)
    ? {
        memberName: teamMemberSessionLabel(activeSession),
        memberRole: teamMemberRoleLabel(activeSession),
        status: activeRunStatus || stringValue(activeRunRecord?.status) || 'idle',
        sessionId: activeSessionId || '',
      }
    : null;
  const liveRunStatus = String(activeRunRecord?.status || activeRunStatus || '').toLowerCase();
  const sessionWorkLedgerLive = isWaiting || isStreaming || ['running', 'pending', 'queued'].includes(liveRunStatus);
  const escapeAttrValue = React.useCallback((value: string) => {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
    return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  }, []);
  const findCheckpointMessageElement = React.useCallback(
    (scrollRoot: HTMLElement, checkpoint: Record<string, unknown>, index: number): HTMLElement | null => {
      const id = sessionCheckpointId(checkpoint);
      const target = id
        ? scrollRoot.querySelector<HTMLElement>(`[data-session-message-id="${escapeAttrValue(id)}"]`)
        : null;
      if (target) return target;

      const fallbackNodes = scrollRoot.querySelectorAll<HTMLElement>('[data-session-message-index]');
      return fallbackNodes[Math.max(0, Math.min(index, fallbackNodes.length - 1))] || null;
    },
    [escapeAttrValue],
  );
  const syncFocusedGitCheckpointFromScroll = React.useCallback(() => {
    const scrollRoot = isReadOnlySession ? historyContainerRef.current : chatContainerRef.current;
    if (!scrollRoot || sessionGitCheckpoints.length === 0) return;

    const rootRect = scrollRoot.getBoundingClientRect();
    const viewportCenterY = rootRect.top + rootRect.height / 2;
    const anchors = sessionGitCheckpoints
      .map((checkpoint, index) => {
        const id = sessionCheckpointId(checkpoint);
        const element = id ? findCheckpointMessageElement(scrollRoot, checkpoint, index) : null;
        if (!id || !element) return null;
        return {
          id,
          top: element.getBoundingClientRect().top,
        };
      })
      .filter((anchor): anchor is SessionScrollCheckpointAnchor => Boolean(anchor));
    const nextFocusedId = pickFocusedCheckpointIdForScroll(anchors, viewportCenterY);
    if (!nextFocusedId) return;
    setFocusedGitCheckpointId((current) => (current === nextFocusedId ? current : nextFocusedId));
  }, [
    chatContainerRef,
    findCheckpointMessageElement,
    historyContainerRef,
    isReadOnlySession,
    sessionGitCheckpoints,
  ]);
  const trackGitCheckpointFromScroll = React.useCallback(() => {
    if (gitScrollFrameRef.current !== null) return;
    if (typeof window === 'undefined') return;
    const scheduleFrame = typeof window.requestAnimationFrame === 'function'
      ? window.requestAnimationFrame.bind(window)
      : (callback: FrameRequestCallback) => window.setTimeout(() => callback(Date.now()), 0);
    gitScrollFrameRef.current = scheduleFrame(() => {
      gitScrollFrameRef.current = null;
      syncFocusedGitCheckpointFromScroll();
    });
  }, [syncFocusedGitCheckpointFromScroll]);
  React.useEffect(() => () => {
    if (gitScrollFrameRef.current === null || typeof window === 'undefined') return;
    if (typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(gitScrollFrameRef.current);
    } else {
      window.clearTimeout(gitScrollFrameRef.current);
    }
    gitScrollFrameRef.current = null;
  }, []);
  React.useEffect(() => {
    if (!checkpointIdSignature) {
      setFocusedGitCheckpointId(null);
      return;
    }
    if (checkpointAutoFocusBlockedIdentityRef.current === childAuthorityIdentity) return;
    trackGitCheckpointFromScroll();
  }, [activeSessionId, checkpointIdSignature, childAuthorityIdentity, trackGitCheckpointFromScroll, visibleTimeline.length]);
  const navigateGitCheckpoint = React.useCallback((checkpoint: Record<string, unknown>, index: number) => {
    checkpointAutoFocusBlockedIdentityRef.current = null;
    const id = sessionCheckpointId(checkpoint);
    if (id) setFocusedGitCheckpointId(id);
    const scrollRoot = (isReadOnlySession ? historyContainerRef.current : chatContainerRef.current);
    if (!scrollRoot) return;
    findCheckpointMessageElement(scrollRoot, checkpoint, index)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [chatContainerRef, findCheckpointMessageElement, historyContainerRef, isReadOnlySession]);
  const handleHistoryScroll = React.useCallback(() => {
    onHistoryScroll();
    checkpointAutoFocusBlockedIdentityRef.current = null;
    trackGitCheckpointFromScroll();
  }, [onHistoryScroll, trackGitCheckpointFromScroll]);
  const handleChatScroll = React.useCallback(() => {
    onChatScroll();
    checkpointAutoFocusBlockedIdentityRef.current = null;
    trackGitCheckpointFromScroll();
  }, [onChatScroll, trackGitCheckpointFromScroll]);
  const threadTimelineCacheRef = React.useRef(createThreadTimelineCache());
  const threadTimelineModel = React.useMemo(
    () => buildThreadTimelineCached({
      messages: visibleTimeline,
      activeSession,
      runtimeSummary,
      sessionIndex,
      sessionWorkbench,
      sessionWorkbenchLoading,
      branchLineage,
      isWaiting,
      isStreaming,
      activeRunStatus,
      activeRunId,
      runtimePhase,
      terminalTranscriptPending,
    }, threadTimelineCacheRef.current),
    [
      activeRunStatus,
      activeRunId,
      activeSession,
      branchLineage,
      isStreaming,
      isWaiting,
      runtimePhase,
      terminalTranscriptPending,
      runtimeSummary,
      sessionIndex,
      sessionWorkbench,
      sessionWorkbenchLoading,
      visibleTimeline,
    ],
  );
  // Stream completion clears the transport run before the session run settles.
  // Keep its projected identity; command-only progress has no run to stop.
  const projectedRun = [...threadTimelineModel.cells].reverse().find(cell => cell.kind === 'active_run');
  const hasUnfinishedRun = (Boolean(activeRunId?.trim()) && unfinishedRunStatus)
    || (threadTimelineModel.header.status !== 'waiting' && Boolean(projectedRun?.runId)
      && projectedRun?.timeline.status === 'running');
  const showDetailAuditBrowser = !sessionOnly && isAdmin;
  const detailSessionRows = allSessions;
  const detailSessionsLoading = allSessionsLoading;
  const renderHistoryFrame = (children: React.ReactNode) => (
    <div className="session-tui-history-frame">
      <SessionGitLine
        activeSessionId={activeSessionId}
        axisSessionId={gitLineAxisSessionId || activeSessionId}
        checkpoints={sessionGitCheckpoints}
        focusedCheckpointId={operatorReadEnabled ? focusedGitCheckpointId : null}
        lineage={branchLineage}
        loading={sessionGitLineLoading}
        rewindAnchorCheckpointId={
          ((sessionIndex as Record<string, unknown> | null)?.active_projection as Record<string, unknown> | null)
            ?.projection_reason === 'rewind'
            ? String(
                ((sessionIndex as Record<string, unknown> | null)?.active_projection as Record<string, unknown>)
                  ?.checkpoint_event_id || '',
              ) || null
            : null
        }
        onNavigateCheckpoint={navigateGitCheckpoint}
        onNavigateBranch={onSelectBranchSession}
      />
      <div className="session-tui-history-content">
        {children}
      </div>
    </div>
  );
  const renderTeamMemberWindowHeader = () => {
    if (!teamMemberWindow) return null;
    const roleSuffix = teamMemberWindow.memberRole ? ` · ${teamMemberWindow.memberRole}` : '';
    return (
      <div
        data-testid="session-team-member-window"
        style={{
          display: 'grid',
          gap: '7px',
          marginBottom: '12px',
          padding: '10px 12px',
          border: '1px solid var(--border-subtle)',
          borderRadius: '8px',
          background: 'var(--bg-secondary)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="session-tui-kicker">
              {t('sessionWorkbench.teamMemberWindow.breadcrumb', 'Main > Agent: {{name}}', { name: teamMemberWindow.memberName })}
            </div>
            <strong style={{ display: 'block', marginTop: '3px', fontSize: '13px', color: 'var(--text-primary)' }}>
              {teamMemberWindow.memberName}{roleSuffix}
            </strong>
          </div>
          <span
            data-testid="session-active-session-tab"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              minHeight: '24px',
              padding: '3px 8px',
              borderRadius: '999px',
              border: '1px solid var(--border-subtle)',
              background: 'var(--bg-primary)',
              color: 'var(--text-secondary)',
              fontSize: '11px',
              whiteSpace: 'nowrap',
            }}
            title={teamMemberWindow.sessionId}
          >
            <span
              aria-hidden="true"
              style={{
                display: 'inline-block',
                width: '6px',
                height: '6px',
                borderRadius: '50%',
                background: teamMemberWindow.status === 'failed' ? 'rgb(220,38,38)' : 'var(--accent-primary)',
              }}
            />
            {runtimeStatusLabel(teamMemberWindow.status, t)}
          </span>
        </div>
      </div>
    );
  };
  const formatDetailSessionTime = (session: any) => {
    const raw = session.last_message_at || session.updated_at || session.created_at;
    if (!raw) return '';
    try {
      return new Date(raw).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    } catch {
      return '';
    }
  };
  return (
    <div
      data-testid="session-workbench"
      className={`session-chat-workbench session-tui-shell ${sessionOnly ? 'session-only session-tui-shell-session-only' : 'session-tui-shell-managed'}`}
    >
      {showDetailAuditBrowser && (
        <aside className="detail-session-browser" data-testid="detail-session-browser">
          <div className="detail-session-browser-header">
            <div>
              <div className="detail-session-browser-title">{t('agent.chat.allUsers', 'All Users')}</div>
              <div className="detail-session-browser-subtitle">{agentDisplayName || t('agent.chat.session', 'Session')}</div>
            </div>
          </div>
          <input
            className="detail-session-filter"
            value={allUserFilter}
            onChange={(event) => onSetAllUserFilter(event.target.value)}
            placeholder={t('agent.chat.filterUsers', 'Filter users or sources...')}
          />
          <div className="detail-session-list">
            {detailSessionsLoading ? (
              <div className="detail-session-empty">{t('common.loading', 'Loading')}</div>
            ) : detailSessionRows.length === 0 ? (
              <div className="detail-session-empty">{t('agent.chat.noSessionsYet', 'No conversations yet.')}</div>
            ) : (
              detailSessionRows
                .filter((session: any) => {
                  if (!allUserFilter.trim()) return true;
                  const q = allUserFilter.trim().toLowerCase();
                  return [session.title, session.username, session.source_channel, session.peer_agent_name]
                    .filter(Boolean)
                    .some((value) => String(value).toLowerCase().includes(q));
                })
                .map((session: any) => {
                  const isActive = activeSession?.id && String(activeSession.id) === String(session.id);
                  const sourceLabel = session.source_channel && session.source_channel !== 'web' ? String(session.source_channel).toUpperCase() : '';
                  return (
                    <div key={session.id} className={`detail-session-row ${isActive ? 'active' : ''}`}>
                      <button
                        type="button"
                        className="detail-session-row-main"
                        onClick={() => onSelectSession(session)}
                      >
                        <span className="detail-session-row-title">{sessionTitleForUser(session, t('agent.chat.session', 'Session'), t('agent.chat.delegation', 'Delegation'), t('assistant.title', 'My Assistant'))}</span>
                        <span className="detail-session-row-meta">
                          {(session.username || sourceLabel) ? `${session.username || sourceLabel} · ` : ''}
                          {formatDetailSessionTime(session)}
                          {session.message_count ? ` · ${session.message_count}` : ''}
                        </span>
                      </button>
                      {!session.operator_view && String(session.user_id || '') === String(currentUser?.id || '') && (
                        <button
                          type="button"
                          className="detail-session-row-action"
                          aria-label={t('chat.removeNamedSession', 'Remove conversation from list: {{name}}', { name: sessionTitleForUser(session, t('agent.chat.session', 'Session'), t('agent.chat.delegation', 'Delegation'), t('assistant.title', 'My Assistant')) })}
                          title={t('chat.removeSession', 'Remove from list')}
                          onClick={() => onDeleteSession(String(session.id))}
                        >
                          <IconTrash size={13} stroke={1.8} />
                        </button>
                      )}
                    </div>
                  );
                })
            )}
          </div>
        </aside>
      )}
      <div className="session-tui-center">
        {operatorReadEnabled && (
          <SessionWorkbenchHeader
            model={{ ...threadTimelineModel.header, title: sessionTitleForUser(activeSession, threadTimelineModel.header.title, t('agent.chat.delegation', 'Delegation'), t('assistant.title', 'My Assistant')) }}
            history={effectiveAgentId && agent?.access_level !== 'operator' ? buildSessionHistoryProps({
              agentId: effectiveAgentId, sessions, loading: sessionsLoading, activeSession, headerStatus: threadTimelineModel.header.status,
              currentUserId: currentUser?.id ? String(currentUser.id) : null, onRemoveSession: isAdmin ? undefined : onDeleteSession,
              onNewSession: onCreateNewSession, canManage: (agent as any)?.action_capabilities?.can_manage === true,
            }) : undefined}
          />
        )}
        {activeSession?.operator_view && operatorReadEnabled && (
          <div className="session-operator-view" data-testid="session-operator-view" role="status">
            <strong>{t('agent.chat.operatorView', 'Operator View')}</strong>
            <span>{t('agent.chat.operatorViewDesc', 'Audited, read-only access to another user’s session.')}</span>
          </div>
        )}
        {sessionTransitionPending ? (
          <SessionHydratingState label={t('agent.chat.startingNewSession', 'Starting a new conversation…')} />
        ) : !activeSession || !operatorReadEnabled ? (
          <div
            style={{
              flex: 1,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexDirection: 'column',
              gap: '12px',
              padding: '32px',
            }}
          >
            <div style={{ fontSize: '28px', opacity: 0.6 }}>💬</div>
            <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)', textAlign: 'center', lineHeight: 1.5 }}>
              {t('agent.chat.startConversation', { name: agentDisplayName })}
            </div>
            {agent?.access_level !== 'operator' && (
              <button className="btn btn-primary" onClick={onCreateNewSession} style={{ fontSize: '13px' }}>
                {t('agent.chat.newSession')}
              </button>
            )}
            <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)' }}>
              {t('agent.chat.fileSupport')}
            </div>
          </div>
        ) : isReadOnlySession ? (
          <>
            <div ref={historyContainerRef} onScroll={handleHistoryScroll} className="session-tui-history">
              {renderHistoryFrame(
                <>
                  {renderTeamMemberWindowHeader()}
                  <div
                    style={{
                      fontSize: '11px',
                      color: 'var(--text-tertiary)',
                      marginBottom: '12px',
                      padding: '4px 8px',
                      background: 'var(--bg-secondary)',
                      borderRadius: '4px',
                      display: 'inline-block',
                    }}
                  >
                    {isA2ASession(activeSession as any) ? `🤖 ${t('agent.chat.delegatedConversation', 'Delegated conversation')} · ${sessionTitleForUser(activeSession, t('agent.chat.session', 'Session'), t('agent.chat.delegation', 'Delegation'), t('assistant.title', 'My Assistant'))}` : t('agent.chat.readOnlyConversation', 'Read-only · {{name}}', { name: activeSession.username || t('common.user', 'User') })}
                  </div>
                  {operatorReadEnabled && focusedWorkflow ? (
                    <WorkflowRunFocusPanel
                      workflow={focusedWorkflow}
                      onClose={() => setFocusedWorkflow(null)}
                      onSelectSession={onSelectBranchSession}
                    />
                  ) : activeSessionHydrating ? (
                    <SessionHydratingState label={t('agent.chat.transport.initializing', 'Loading durable session history...')} />
                  ) : (() => {
                      const isA2A = isA2ASession(activeSession as any);
                      const thisAgentName = agent?.name;
                      const thisAgentPid = isA2A && thisAgentName ? visibleHistoryMsgs.find((message) => message.sender_name === thisAgentName)?.participant_id : null;
                      return renderConversationMessages(
                        visibleHistoryMsgs,
                        (message) => (isA2A && thisAgentPid ? message.participant_id !== thisAgentPid : message.role === 'assistant'),
                      );
                    })()}
                </>,
              )}
            </div>
            {showHistoryScrollBtn && (
              <button
                onClick={onScrollHistoryToBottom}
                style={{
                  position: 'absolute',
                  bottom: '20px',
                  right: '20px',
                  width: '32px',
                  height: '32px',
                  borderRadius: '50%',
                  background: 'var(--bg-elevated)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-secondary)',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '16px',
                  boxShadow: '0 2px 8px rgba(0,0,0,0.3)',
                  zIndex: 10,
                }}
                title={t('agent.chat.scrollToBottom', 'Scroll to bottom')} aria-label={t('agent.chat.scrollToBottom', 'Scroll to bottom')}
              >
                ↓
              </button>
            )}
          </>
        ) : (
          <>
            <div ref={chatContainerRef} onScroll={handleChatScroll} className="session-tui-history">
              {renderHistoryFrame(
                <>
                  {renderTeamMemberWindowHeader()}
                  {operatorReadEnabled && focusedWorkflow ? (
                    <WorkflowRunFocusPanel
                      workflow={focusedWorkflow}
                      onClose={() => setFocusedWorkflow(null)}
                      onSelectSession={onSelectBranchSession}
                      onWorkflowAction={handleWorkflowAction}
                    />
                  ) : activeSessionHydrating ? (
                    <SessionHydratingState label={t('agent.chat.transport.initializing', 'Loading durable session history...')} />
                  ) : visibleChatMessages.length === 0 && (
                    <HelloGreeting
                      inputValue={chatInput}
                      onPickExample={(text) => { onSetChatInput(text); focusChatInput(); }}
                      fallback={(
                    <div style={{ textAlign: 'center', padding: '60px 20px', color: 'var(--text-tertiary)' }}>
                      <div style={{ fontSize: '13px', marginBottom: '4px' }}>{sessionTitleForUser(activeSession, t('agent.chat.startChat'), t('agent.chat.delegation', 'Delegation'), t('assistant.title', 'My Assistant'))}</div>
                      <div style={{ fontSize: '12px' }}>{t('agent.chat.startConversation', { name: agentDisplayName })}</div>
                      <div style={{ fontSize: '11px', marginTop: '4px', opacity: 0.7 }}>{t('agent.chat.fileSupport')}</div>
                    </div>
                      )}
                    />
                  )}
                  {(!focusedWorkflow || !operatorReadEnabled) && renderConversationMessages(visibleChatMessages, (message) => message.role === 'assistant', threadTimelineModel)}
                  <div ref={chatEndRef} />
                </>,
              )}
            </div>
            {showScrollBtn && (
              <button
                onClick={onScrollToBottom}
                style={{
                  position: 'absolute',
                  bottom: '70px',
                  right: '20px',
                  width: '32px',
                  height: '32px',
                  borderRadius: '50%',
                  background: 'var(--bg-elevated)',
                  border: '1px solid var(--border-default)',
                  color: 'var(--text-secondary)',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '16px',
                  boxShadow: '0 2px 8px rgba(0,0,0,0.3)',
                  zIndex: 10,
                }}
                title={t('agent.chat.scrollToBottom', 'Scroll to bottom')} aria-label={t('agent.chat.scrollToBottom', 'Scroll to bottom')}
              >
                ↓
              </button>
            )}
            {agentExpired ? (
              <div role="alert" style={TRANSPORT_BANNER_STYLE}>
                ⏸ {t('agent.chat.agentExpired', 'This digital employee has expired and is off duty. Ask an administrator to extend its service.')}
              </div>
            ) : transportNotice && !settledRunHidesNotice(
              transportNotice,
              // The five-state header model is the settled truth: once the
              // run reads 已停止 (or finished), the stop-pending notice is stale.
              threadTimelineModel?.header.status ?? activeRunStatus,
              t('agent.chat.stopRecorded', 'Stop request recorded. Waiting for the run to settle.'),
            ) ? (
              <div role="status" aria-live="polite" style={TRANSPORT_BANNER_STYLE}>
                {transportNotice}
              </div>
            ) : !isDraftSession ? (
              <SessionTransportStatus
                phase={transportPhase} runtimeBudget={runtimeBudget}
                attempt={transportReconnectAttempt}
                onReconnect={onReconnectTransport}
              />
            ) : null}
            {toolEffectRecovery.blocked ? <SessionToolEffectRecoveryBanner /> : null}
            <div
              data-testid="session-composer"
              className="session-tui-composer"
            >
              {teamMemberWindow && (
                <div
                  data-testid="session-composer-target"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    padding: '0 2px 7px',
                    fontSize: '11px',
                    color: 'var(--text-tertiary)',
                  }}
                >
                  <span style={{ color: 'var(--text-secondary)', fontWeight: 650 }}>
                    {t('sessionWorkbench.teamMemberWindow.composerTarget', 'Composer target')}
                  </span>
                  <span>
                    {t('sessionWorkbench.teamMemberWindow.composerTargetValue', 'Agent Team member')} · {teamMemberWindow.memberName}
                  </span>
                </div>
              )}
              {!runtimePanelMounted && activeSession?.id && !isDraftSession ? (
                <MemberWaiterLines messages={visibleTimeline} sessionWorkbench={sessionWorkbench} activeSession={activeSession as Record<string, unknown>}
                  activeRunStatus={activeRunStatus} activeRunId={activeRunId} presentationStatus={threadTimelineModel.header.status} onSelectSession={onSelectBranchSession} />
              ) : null}
              {operatorReadEnabled && effectiveAgentId && activeSession?.id && !isDraftSession && (
                <ChatWorkLedgerDock
                  agentId={effectiveAgentId}
                  sessionId={String(activeSession.id)}
                  runtimeTaskId={activeRuntimeTaskId || undefined}
                  live={sessionWorkLedgerLive}
                  runStatus={threadTimelineModel?.header.status ?? liveRunStatus}
                  operatorView={Boolean(activeSession.operator_view)} operatorReason={operatorReason}
                />
              )}
              {effectiveAgentId && activeSession?.id && !isDraftSession && (
                <SlashCommandMenu
                  agentId={effectiveAgentId}
                  sessionId={String(activeSession.id)}
                  inputValue={chatInput}
                  disabled={!canUseComposer}
                  onPickCommand={(_command, template) => {
                    onSetChatInput(template);
                    setTimeout(() => chatInputRef.current?.focus(), 0);
                  }}
                />
              )}
              <SessionCommandControlPanel
                control={sessionCommandControl}
                onDismiss={onDismissSessionCommandControl || (() => undefined)}
                onRunCommand={onRunSessionCommand || (() => undefined)}
                onContinueSession={onSendMessage}
                rewindUnavailableReason={rewindUnavailableReason}
                contextUsage={sessionContextUsage}
                agentUsage={{ usedToday: agent?.tokens_used_today, limitToday: agent?.max_tokens_per_day, usedMonth: agent?.tokens_used_month, limitMonth: agent?.max_tokens_per_month }}
                agentPermissions={agentPermissions} sessionPermissionMode={sessionPermissionMode}
              />
              {projectContextAvailable && (projectPickerOpen || selectedProjectContext) && (
                <ProjectContextPicker key={`project-context:${childAuthorityIdentity}`} scope={{ userId: currentUser.id,
                  tenantId: currentUser.role === 'platform_admin' ? localStorage.getItem('current_tenant_id') || '' : currentUser.tenant_id }}
                  disabled={!canUseComposer || projectSending} selection={selectedProjectContext}
                  open={projectPickerOpen} onClose={() => setProjectPickerOpen(false)}
                  onSelect={selection => { setProjectContext({ scope: childAuthorityIdentity, selection }); setProjectSendError(''); }} />
              )}
              {projectSendError && <p role="alert">{projectSendError}</p>}
              {remoteWorkElement}
              <SessionComposer
                value={chatInput}
                inputRef={chatInputRef}
                fileInputRef={fileInputRef}
                placeholder={composerPlaceholder}
                disabled={!canUseComposer || projectSending || attachmentRemovalPending}
                sendDisabled={runtimePhase === 'compacting'}
                attachments={attachedFiles}
                permissionMode={sessionPermissionMode}
                permissionModeLabel={permissionModeLabel}
                permissionModeVisible={permissionModeVisible}
                permissionOptions={sessionPermissionModeOptions()}
                projectContextAvailable={projectContextAvailable}
                remoteWorkAvailable={remoteWorkAvailable}
                remoteWorkOpen={remoteWorkOpen}
                modelLabel={modelBadgeLabel}
                modelTitle={modelBadgeTitle}
                runtimeUsageLabel={runtimeUsageLabel}
                intentLabel={composerIntentLabel}
                planModeRequested={planModeRequested}
                goalModeRequested={goalModeRequested}
                uploading={uploading}
                uploadProgress={uploadProgress}
                running={(isStreaming || isWaiting || hasUnfinishedRun
                  || threadTimelineModel.cells.some(cell => cell.kind === 'active_run' && cell.timeline.delegationInFlight))
                  && ['running', 'streaming', 'waiting'].includes(threadTimelineModel.header.status)}
                onChange={onSetChatInput}
                onPaste={onHandlePaste}
                onSubmit={sendFromComposer}
                canStop={canAbortGeneration}
                onStop={onAbortGeneration}
                onAction={setComposerAction}
                onPermissionModeChange={(mode) => onSetSessionPermissionMode?.(mode)}
                onFilesSelected={onHandleChatFile}
                onRemoveAttachment={onRemoveAttachedFile}
                onCancelUpload={() => uploadAbortRef.current?.()}
              />
            </div>
          </>
        )}
      </div>
      {/* v3-cards canvas start: a 380 px panel beside the conversation (it floats over it on narrow windows). */}
      {operatorReadEnabled && artifactPreview && (
        <ArtifactPreviewPanel
          key={`artifact-preview:${childAuthorityIdentity}`}
          preview={artifactPreview}
          messages={visibleTimeline}
          agentId={effectiveAgentId || undefined}
          workspaceAuthority={resourceOperatorOptions}
          onWorkspaceAuthorityDenied={onOperatorAuthorityDenied}
          onClose={closeArtifactPreview}
          onDismiss={() => { rememberCanvasClosed(activeSessionId, artifactPreview.artifact); closeArtifactPreview(); }}
          onRetry={() => void openArtifact(artifactPreview.artifact)}
          onDownload={() => void downloadArtifactFile(artifactPreview.artifact)}
          continuation={canUseComposer && !operatorView && !isDraftSession && activeSessionId && onSendMessage
            ? { sessionId: activeSessionId, send: onSendMessage } : undefined}
          viewerUserId={currentUser?.id}
          t={t}
        />
      )}
      {/* v3-cards canvas end; 详细记录 drawer below, opened by openDetailedRecord() from the message list or the failure card */}
      <DetailedRecordDrawer messages={visibleTimeline} sessionId={activeSessionId} live={sessionWorkLedgerLive} activeRunId={activeRunId} />
      {runtimePanelMounted ? (
        <SessionRuntimePanel
          messages={visibleTimeline}
          sessionWorkbench={sessionWorkbench}
          activeSession={activeSession as Record<string, unknown> | null}
          agent={agent as Record<string, unknown> | null}
          activeRunStatus={activeRunStatus}
          activeRunId={activeRunId}
          presentationStatus={threadTimelineModel.header.status}
          presentationPhase={threadTimelineModel.header.phase}
          collapsed={runtimePanelCollapsed}
          onToggleCollapsed={() => setRuntimePanelCollapsed((value) => !value)}
          onOpenDocument={openArtifact}
          onSelectSession={onSelectBranchSession}
          onSelectWorkflowRun={setFocusedWorkflow}
          selectedThreadItem={operatorReadEnabled ? selectedThreadItem : null}
          onClearSelectedThreadItem={clearThreadItemSelection}
          agentId={effectiveAgentId || undefined}
          sessionId={activeSessionId || undefined}
          readOnly={!canMutateSession}
          onGoalChanged={canMutateSession ? () => void refetchSessionWorkbench() : undefined}
          onTeamChanged={canMutateSession ? () => void refetchSessionWorkbench() : undefined}
          onRetrySubagent={canMutateSession ? requestSubagentRetry : undefined}
          sessionDecisions={sessionDecisions}
          onDecisionFeedback={canMutateSession ? submitDecisionFeedback : undefined}
          browserContinuation={canUseComposer && !operatorView && !isDraftSession && activeSessionId && onSendMessage
            ? { sessionId: activeSessionId, send: onSendMessage } : undefined}
        />
      ) : null}
    </div>
  );
}

export default React.memo(AgentChatSection);
