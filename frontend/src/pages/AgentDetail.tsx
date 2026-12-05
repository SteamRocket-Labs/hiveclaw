import { parseUserAttachment, formatComposerAttachments } from './agent-detail/chatAttachments';
import type { SessionMessageOptions } from './agent-detail/ArtifactContinuation';
import React, { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { useParams, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import ConfirmModal from '../components/ConfirmModal';
import type {
    SessionCommandControlState,
    SessionPermissionMode,
} from './agent-detail/AgentChatSection';
import type { BranchLineageItem } from './agent-detail/SessionLineageSurface';
import AgentStatusSection from './agent-detail/AgentStatusSection';
import {
    ACTIVE_RUN_ABSENCE_GRACE_MS,
    activeRunPollInterval,
    applySessionActiveRunObservedState,
    applySessionActiveRunState,
    buildRuntimeSummary,
    buildSessionTranscriptLoadFailureMessage,
    createEmptyTranscriptReplayState,
    isDraftHumanChatSession,
    isTranscriptOnlySession,
    isUnfinishedSessionRun,
    markActiveRunTerminalInRegistry, clearInputRecordedNoticeOnRunEnd, normalizeSessionRunId,
    filterSessionsForAgent,
    hasLocalSessionRuntimeState,
    normalizeRuntimeEventMessage,
    normalizeStoredChatMessage,
    phaseUi,
    replayTranscriptEvents,
    resolvePendingSessionLookup,
    uiForPhase,
    sessionBelongsToAgent,
    shouldPreserveActiveSessionForRequestedId,
    shouldUseWritableSessionSurface,
    defaultSessionChoice,
    shouldIgnoreObservedActiveRun,
    agentChatMessageRunId,
    isSameSessionRunId,
    shouldClearStaleRuntimeState,
    reconcileSessionTranscriptSafely,
    shouldReconcileTranscriptOnActiveRunAbsence,
    shouldReuseSessionTranscriptLoad,
    type AgentChatMessage,
    type ChatTranscriptEventPayload,
    type ChatRuntimeSummary,
    type PendingUserMessage,
    type RuntimePhase,
    type SessionTranscriptLoadDescriptor,
    type SessionPermissionRequest,
    type SessionRunState,
    type SessionUiState,
    type TranscriptReplayState,
} from './agent-detail/chatRuntime';
import { buildPlanModeScopeKey, nextPlanModeRequestedForScope } from './agent-detail/planModeComposer';
import { latestTranscriptSequence, retrySessionRead } from './agent-detail/chatTransportRecovery';
import {
    createSessionMessageStore,
    createPendingUserMessageActions,
    useSessionMessages,
    type ChatMessagesUpdater,
} from './agent-detail/sessionMessageStore';
import { normalizeToolCallResult } from './agent-detail/toolResultEnvelope';
import { sessionRunStateFromPayload, submittedSessionInputIssue, submittedSessionRunState } from './agent-detail/runtimeBudgetState';
import { buildRunTimelineFromMessages, stepDelegationStillInProgress } from './agent-detail/chatDisclosureReducer';
import { agentApi, type AgentCapabilityInstall, type AgentChannelCapability } from '../api/domains/agents';
import { enterpriseApi } from '../api/domains/enterprise';
import { triggerApi } from '../api/domains/triggers';
import { autonomyApi } from '../api/domains/autonomy';
import { chatApi, type ChatSession, type ConversationBranchMode, type SessionHumanInputReceipt, type SessionRun, type SessionStartResponse, type StartSessionRunInput } from '../api/domains/chat';
import { ccParityApi } from '../api/domains/ccParity';
import { ApiError } from '../api/core';
import { useSidebarConversationRefresh } from './agent-detail/useSidebarConversationRefresh';
import { useChatAttachments } from './agent-detail/useChatAttachments';
import { useChatAutoFollow } from './useChatAutoFollow';
import { useAuthStore } from '../stores';
import { useOriginalDraftRemoval } from './agent-detail/useOriginalDraftRemoval';
import EmployeeReadinessControls from '../components/EmployeeReadinessControls';
import { parseSlashCommandInput } from './agent-detail/slashCommand';
import {
    commandResultRecord,
    formatSlashCommandResult,
    getSessionCommandUiAction,
} from './agent-detail/sessionCommandResult';
import {
    useSessionTransportController,
    type SessionTransportCallbacks,
} from './agent-detail/useSessionTransportController';
import { projectSessionSocketEvent } from './agent-detail/sessionSocketEventProjector';
import { applyTranscriptToSessionRuntime } from './agent-detail/sessionTranscriptApplier';
import { buildSessionCommandStatusControl } from './agent-detail/sessionCommandPanelPresentation';
import { AgentDetailErrorBoundary, SessionAccessErrorSurface, SessionResolvingSurface } from './agent-detail/AgentDetailErrorSurfaces';
import { isCanonicalSessionHistory, liveSubscriptionWatermark, loadCanonicalSessionTranscript, nextSessionBackfillNotice, projectCanonicalTranscriptSnapshot, realtimeSubscriptionCursor, reconcileSessionTranscriptTail } from './agent-detail/sessionTranscriptHydration';
import type { CompatibilityMessageTimeline, SessionVisibilityBoundary } from './agent-detail/sessionEventConsumer';
import { buildSessionVisibilityBoundary, createCompatibilityMessageTimeline, installRewindVisibilityBoundary, installRewindVisibilityBoundaryFromStore, seedCompatibilityTimelineIdentities } from './agent-detail/sessionEventConsumer';
import { createSessionEventStore, type SessionEventStore } from './session-workbench/sessionEventStore';
import {
    buildAssignmentHandoff,
    buildAssignmentSessionTitle,
    readAssignmentHandoff,
} from './assignmentHandoff';
import {
    createDraftChatSession,
    dropUntouchedDraftText,
    newSessionLocation,
    readNewSessionDraftRequest,
} from './agent-detail/newSessionNavigation';
import {
    AGENT_DETAIL_TABS,
    DEFAULT_SESSION_PERMISSION_MODE,
    applySessionActiveProjection,
    branchDraftContent,
    buildAgentDetailTabNavigation, buildSessionCommandPanelNavigation,
    buildSessionWorkbenchNavigation,
    checkpointEventIdFromPayload,
    defaultSessionPermissionModeFromAgent,
    draftContentFromCheckpointPayload,
    getAgentDetailHashTab,
    getVisibleAgentDetailTabs,
    isSessionWorkbenchRoute,
    normalizeSessionCommandCheckpoints,
    objectValue,
    rewindMarkerMessage,
    sessionPermissionModeFromSession,
    stringValueFromUnknown,
    trimMessagesBeforeTranscriptEvent,
    withRewindActiveProjection,
    withSessionPermissionMode,
    type AgentDetailTab,
} from './agent-detail/agentDetailPolicy';
import { sessionPanelCommandForUiAction, useReloadableSessionCommandPanel } from './agent-detail/useReloadableSessionCommandPanel';
import {
    createSessionInventoryLoader,
    operatorSessionRequestOptions,
    useOperatorAuthorityCacheLifecycle,
    useOperatorAuthorityLifecycle,
    useOperatorInspectionData,
} from './agent-detail/useOperatorAuthorityLifecycle';
import AgentOperatorReason from './agent-detail/AgentOperatorReason';
import AgentDetailHeader, { AgentDetailSectionFallback, AgentDetailNavigation, AgentCreatedNotice, AgentIdentityProvider, agentStatusKey } from './agent-detail/AgentDetailHeader';
import { sessionTitleForUser } from './session-workbench/sessionTitlePresentation';
import './AgentDetail.css';
const AgentApprovalsSection = lazy(() => import('./agent-detail/AgentApprovalsSection'));
const AgentChatSection = lazy(() => import('./agent-detail/AgentChatSection'));
const AgentWorkflowsSection = lazy(() => import('./agent-detail/AgentWorkflowsSection'));
const AgentActivityLogSection = lazy(() => import('./agent-detail/AgentActivityLogSection'));
const AgentAwareSection = lazy(() => import('./agent-detail/AgentAwareSection'));
const AgentEvolutionSection = lazy(() => import('./agent-detail/AgentEvolutionSection'));
const AgentExtensionsSection = lazy(() => import('./agent-detail/AgentExtensionsSection'));
const AgentKnowledgeSection = lazy(() => import('./agent-detail/AgentKnowledgeSection'));
const AgentBusinessTasksSection = lazy(() => import('./agent-detail/AgentBusinessTasksSection'));
const AgentSettingsSection = lazy(() => import('./agent-detail/AgentSettingsSection'));
const MemberMemory = lazy(() => import('./agent-detail/MemberMemory'));
const ScheduledWork = lazy(() => import('./ScheduledWork'));
const AgentWorkspaceSection = lazy(() => import('./agent-detail/AgentWorkspaceSection'));
const AgentA2ASection = lazy(() => import('./agent-detail/AgentA2ASection'));
const LocalAgents = lazy(() => import('./LocalAgents'));
const LocalAgentChatSection = lazy(() => import('./agent-detail/LocalAgentChatSection'));

export {
    AGENT_DETAIL_TABS,
    applySessionActiveProjection,
    buildAgentDetailTabNavigation, buildSessionCommandPanelNavigation,
    buildSessionWorkbenchNavigation,
    defaultSessionPermissionModeFromAgent,
    getAgentDetailHashTab,
    getVisibleAgentDetailTabs,
    isLocalAgentRuntimeType,
    isSessionWorkbenchRoute,
    readSessionCommandPanel,
    sessionPermissionModeFromSession,
    trimMessagesBeforeTranscriptEvent,
} from './agent-detail/agentDetailPolicy';

function AgentDetailInner() {
    const { t } = useTranslation();
    const { id, sessionId: routeSessionId } = useParams<{ id: string; sessionId?: string }>();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const location = useLocation();
    const validTabs = AGENT_DETAIL_TABS as readonly string[];
    const [activeTab, setActiveTabRaw] = useState<string>(() =>
        routeSessionId ? 'chat' : (getAgentDetailHashTab(location.hash, validTabs) ?? 'status'),
    );
    const querySessionId = new URLSearchParams(location.search).get('session_id');
    const requestedSessionId = routeSessionId ?? querySessionId;
    const isManageMode = new URLSearchParams(location.search).has('manage');
    const consumedNewSessionDraftRequestRef = useRef<string | null>(null);
    const draftTextRef = useRef<{ agentId: string; text: string } | null>(null); // a new conversation's started words (dropUntouchedDraftText)
    // The route still names the conversation 新建对话 left until the router's transition commits; the effect that follows the route must not re-open it meanwhile.
    const leftRouteSessionRef = useRef<string | null>(null);
    const newSessionDraftRequest = readNewSessionDraftRequest(location.state, id);
    const newSessionDraftTransitionPending = Boolean(
        newSessionDraftRequest
        && consumedNewSessionDraftRequestRef.current !== newSessionDraftRequest.requestId,
    );

    // Legacy disguise → canonical session route (§8.4 Legacy Session URL row).
    useEffect(() => {
        if (routeSessionId || !id || !querySessionId || isManageMode) return;
        if (!location.hash.startsWith('#chat') && location.hash !== '') return;
        navigate(buildSessionWorkbenchNavigation(`/agents/${id}`, location.search, querySessionId), { replace: true });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [routeSessionId, id, querySessionId, isManageMode]);

    // Sync URL hash when tab changes
    const setActiveTab = (tab: string, options?: { detailChat?: boolean }) => {
        setActiveTabRaw(tab);
        navigate(buildAgentDetailTabNavigation(location.pathname, location.search, tab, options), { replace: true });
    };
    const selectDetailTab = (tab: string) => setActiveTab(tab, { detailChat: tab === 'chat' });
    useEffect(() => {
        // A canonical /sessions/:id route is the chat workbench even when this
        // page stays mounted from another tab. Hash tabs apply only without one.
        if (routeSessionId) {
            setActiveTabRaw((current) => (current === 'chat' ? current : 'chat'));
            return;
        }
        const nextHashTab = getAgentDetailHashTab(location.hash, validTabs);
        if (nextHashTab) setActiveTabRaw((current) => (current === nextHashTab ? current : nextHashTab));
    }, [location.hash, routeSessionId]);
    const token = useAuthStore((s) => s.token);
    const currentUser = useAuthStore((s) => s.user);
    const [readinessTenant, setReadinessTenant] = useState(() =>
        typeof localStorage === 'undefined' ? '' : localStorage.getItem('current_tenant_id') || '',
    );
    useEffect(() => {
        const changed = (event: StorageEvent) => { if (event.key === 'current_tenant_id') setReadinessTenant(event.newValue || ''); };
        window.addEventListener('storage', changed);
        return () => window.removeEventListener('storage', changed);
    }, []);
    const readinessScopeKey = `${readinessTenant || currentUser?.tenant_id || ''}:${currentUser?.id || ''}`;

    const {
        agent,
        agentError,
        canLoadAgentScopedData,
        canManage,
        canManagePermissions,
        canOperatorInspect,
        denyOperatorAuthority,
        effectiveAgentAuthorityLost,
        isLoading,
        isOperatorOnly,
        isOperatorOnlyRef,
        normalizedOperatorReason,
        operatorAuthorityScope,
        operatorAuthorityScopeRef,
        operatorReason,
        scopedAdminSessionAccess,
        sessionListAuthorityKey,
        sessionListAuthorityKeyRef,
        setOperatorReason,
    } = useOperatorAuthorityLifecycle({ agentId: id, queryClient });
    // ── Aware tab data: triggers ──
    const { data: awareTriggers = [], refetch: refetchTriggers } = useQuery({
        queryKey: ['triggers', id],
        queryFn: () => triggerApi.list(id!),
        enabled: canLoadAgentScopedData && activeTab === 'aware' && currentUser?.role !== 'member',
        refetchInterval: activeTab === 'aware' ? 5000 : false,
    });

    const { data: autonomyOverview, refetch: refetchAutonomy } = useQuery({
        queryKey: ['autonomy-overview', id],
        queryFn: () => autonomyApi.getOverview(id!, { lookbackHours: 24 }),
        enabled: canLoadAgentScopedData && activeTab === 'aware' && currentUser?.role !== 'member',
        refetchInterval: activeTab === 'aware' ? 5000 : false,
    });

    const {
        activityLogs,
        activityOperatorView,
        effectiveActivityOperatorView,
        expandedReflection,
        loadReflectionMessages,
        reflectionMessages,
        reflectionPage,
        reflectionSessions,
        setActivityOperatorView,
        setExpandedReflection,
        setReflectionMessages,
        setReflectionPage,
        setShowAllTriggers,
        showAllTriggers,
        toolFailureSummary,
    } = useOperatorInspectionData({
        activeTab,
        agentId: id,
        canLoadAgentScopedData,
        canOperatorInspect,
        denyOperatorAuthority,
        isOperatorOnly,
        normalizedOperatorReason,
        operatorAuthorityScope,
        operatorAuthorityScopeRef,
    });

    const { data: capabilityInstalls = [] } = useQuery<AgentCapabilityInstall[]>({
        queryKey: ['agent-capability-installs', id],
        queryFn: () => agentApi.getCapabilityInstalls(id!),
        enabled: canLoadAgentScopedData && activeTab === 'status',
        staleTime: 30_000,
    });

    const { data: channelCapabilities = [] } = useQuery<AgentChannelCapability[]>({
        queryKey: ['agent-channel-capabilities', id],
        queryFn: () => agentApi.getChannelCapabilities(id!),
        enabled: canLoadAgentScopedData && activeTab === 'status',
        staleTime: 30_000,
    });

    // Chat history
    // ── Session state (replaces old conversations query) ──────────────────
    const [sessions, setSessions] = useState<any[]>([]);
    const [allSessions, setAllSessions] = useState<any[]>([]);
    const [activeSession, setActiveSession] = useState<any | null>(null);
    const [branchLineage, setBranchLineage] = useState<BranchLineageItem[]>([]);
    const [branchLineageLoading, setBranchLineageLoading] = useState(false);
    const [allUserFilter, setAllUserFilter] = useState<string>('');  // filter by username in All Users
    const [historyMsgs, setHistoryMsgs] = useState<AgentChatMessage[]>([]);
    const historyMessagesRef = useRef<AgentChatMessage[]>([]);
    const updateHistoryMsgs = (next: AgentChatMessage[] | ((previous: AgentChatMessage[]) => AgentChatMessage[])) => {
        const resolved = typeof next === 'function' ? next(historyMessagesRef.current) : next;
        historyMessagesRef.current = resolved;
        setHistoryMsgs(resolved);
    };
    const [historyMessagesSessionId, setHistoryMessagesSessionId] = useState<string | null>(null);
    const [sessionsLoading, setSessionsLoading] = useState(false);
    const [groupDiscoveryUnavailable, setGroupDiscoveryUnavailable] = useState(false);
    const [allSessionsLoading, setAllSessionsLoading] = useState(false);
    const [agentExpired, setAgentExpired] = useState(false);
    const [sessionAccessError, setSessionAccessError] = useState<{ sessionId: string; status: 403 | 404 } | null>(null);
    // Websocket chat state (for 'me' conversation)
    type SessionRuntimeKey = string;
    const sessionUiStateRef = useRef<Record<SessionRuntimeKey, SessionUiState>>({});
    const transcriptReplayStateRef = useRef<Record<SessionRuntimeKey, TranscriptReplayState>>({});
    const sessionCompatibilityTimelinesRef = useRef<Record<SessionRuntimeKey, CompatibilityMessageTimeline>>({});
    const sessionVisibilityBoundariesRef = useRef<Record<SessionRuntimeKey, SessionVisibilityBoundary>>({});
    const transcriptEventsRef = useRef<Record<SessionRuntimeKey, ChatTranscriptEventPayload[]>>({});
    const sessionEventStoresRef = useRef<Record<SessionRuntimeKey, SessionEventStore>>({});
    const sessionEventFullHydrationKeysRef = useRef<Set<SessionRuntimeKey>>(new Set());
    const transcriptBackfillInFlightRef = useRef<Record<SessionRuntimeKey, Promise<number | void> | undefined>>({});
    const terminalTranscriptReadsRef = useRef(new Map<string, Promise<unknown>>());
    const [terminalTranscriptPendingKeys, setTerminalTranscriptPendingKeys] = useState<Set<string>>(new Set());
    const toolCallInvalidateAtRef = useRef<Record<SessionRuntimeKey, number>>({});
    const activeRunStateRef = useRef<Record<SessionRuntimeKey, SessionRunState>>({});
    const pendingUserMessagesRef = useRef<Record<SessionRuntimeKey, PendingUserMessage[]>>({});
    const runtimeActivityAtRef = useRef<Record<SessionRuntimeKey, number>>({});
    const activeSessionIdRef = useRef<string | null>(null);
    const activeOperatorAuthorityScopeRef = useRef<string | null>(null);
    const allSessionsAuthorityScopeRef = useRef<string | null>(null);
    const operatorRuntimeKeysRef = useRef<Set<SessionRuntimeKey>>(new Set());
    const currentAgentIdRef = useRef<string | undefined>(id);
    const sessionMsgAbortRef = useRef<AbortController | null>(null);
    const sessionLoadSeqRef = useRef(0);
    const sessionTranscriptLoadRef = useRef<SessionTranscriptLoadDescriptor | null>(null);
    const locallyTerminalRunIdsRef = useRef<Set<string>>(new Set());
    const locallyTerminalSessionKeysRef = useRef<Set<string>>(new Set());
    const [activeRunStateBySession, setActiveRunStateBySession] = useState<Record<SessionRuntimeKey, SessionRunState>>({});
    const transportCallbacksRef = useRef<SessionTransportCallbacks>({
        onBackfill: () => undefined,
        onLiveTailReady: () => undefined,
        onDisconnected: () => undefined,
        onMessage: () => undefined,
    });
    const activeOperatorSessionAuthorized = activeSession?.operator_view !== true || Boolean(
        operatorAuthorityScope
        && activeOperatorAuthorityScopeRef.current === operatorAuthorityScope,
    );
    const operatorSessionBrowserMode = isManageMode || isOperatorOnly;
    const visibleActiveSession = activeOperatorSessionAuthorized ? activeSession : null;
    const visibleAllSessions = sessionListAuthorityKey
        && allSessionsAuthorityScopeRef.current === sessionListAuthorityKey
        ? allSessions
        : [];
    const visibleBranchLineage = activeOperatorSessionAuthorized ? branchLineage : [];
    const isLiveDelegationSession = (session: any) => session?.session_kind === 'delegation_run'
        && session.runtime_source === 'delegation' && String(session.agent_id) === id && !session.operator_view && !agent?.is_expired;
    const liveDelegationSession = isLiveDelegationSession(activeSession);
    const {
        wsConnected,
        transportPhase,
        transportReconnectAttempt,
        closeSessionSocket,
        getSessionSocket,
        reconnectActiveTransport,
        resetActiveTransportState,
        syncActiveSocketState,
    } = useSessionTransportController({
        enabled: canLoadAgentScopedData && activeTab === 'chat' && Boolean(id && activeSession?.id)
            && activeOperatorSessionAuthorized
            && activeSession?.is_pending_session_lookup !== true && !sessionAccessError,
        agentId: id,
        token,
        activeSession,
        writableSession: !isDraftHumanChatSession(activeSession) && shouldUseWritableSessionSurface(activeSession, currentUser?.id),
        readableSession: !isDraftHumanChatSession(activeSession) && (shouldUseWritableSessionSurface(activeSession, currentUser?.id) || liveDelegationSession),
        isRunActive: (key) => Boolean(activeRunStateRef.current[key]),
        shouldKeepalive: (key) => {
            const uiState = sessionUiStateRef.current[key];
            return Boolean(activeRunStateRef.current[key] || uiState?.isWaiting || uiState?.isStreaming);
        },
        getHighestContiguousSequence: (key) => (
            sessionEventStoresRef.current[key]?.highestContiguousSequence
            ?? latestTranscriptSequence(transcriptEventsRef.current[key] || [])
        ),
        getLiveSubscriptionCursor: (key) => realtimeSubscriptionCursor(sessionEventStoresRef.current[key], latestTranscriptSequence(transcriptEventsRef.current[key] || []), sessionEventFullHydrationKeysRef.current.has(key)),
        getProjectionPhase: (key) => sessionEventStoresRef.current[key]?.projection.phase,
        needsProjectionRecovery: (key) => {
            const store = sessionEventStoresRef.current[key];
            return store?.recoveryRequired === 'full_hydration' || store?.projection.phase === 'gap_detected';
        },
        onAgentExpired: () => setAgentExpired(true),
        onSocketDisposed: (key) => {
            delete sessionUiStateRef.current[key];
            delete pendingUserMessagesRef.current[key];
            delete runtimeActivityAtRef.current[key];
        },
        callbacks: {
            onBackfill: (session, agentId) => transportCallbacksRef.current.onBackfill(session, agentId),
            onLiveTailReady: (input) => transportCallbacksRef.current.onLiveTailReady(input),
            onDisconnected: (input) => transportCallbacksRef.current.onDisconnected(input),
            onMessage: (context) => transportCallbacksRef.current.onMessage(context),
        },
    });
    const buildSessionRuntimeKey = (agentId: string, sessionId: string) => `${agentId}:${sessionId}`;

    const invalidateSessionRuntimeQueries = (agentId: string, sessionId: string, includeActiveRun = true) => {
        if (includeActiveRun) void queryClient.invalidateQueries({ queryKey: ['chat-active-run', agentId, sessionId] });
        void queryClient.invalidateQueries({ queryKey: ['chat-runtime-summary', agentId, sessionId] });
        void queryClient.invalidateQueries({ queryKey: ['chat-session-work-ledger', agentId, sessionId] });
        void queryClient.invalidateQueries({ queryKey: ['chat-session-workbench', agentId, sessionId] });
    };

    const setActiveRunState = (key: SessionRuntimeKey, run: SessionRunState | null) => {
        if (run) {
            setTerminalTranscriptPendingKeys(previous => previous.has(key) ? previous : new Set(previous).add(key));
            runtimeActivityAtRef.current[key] = Date.now();
            locallyTerminalSessionKeysRef.current.delete(key);
            if (run.runId) locallyTerminalRunIdsRef.current.delete(normalizeSessionRunId(run.runId));
        }
        const next = applySessionActiveRunState(activeRunStateRef.current, sessionUiStateRef.current, key, run);
        activeRunStateRef.current = next.activeRuns;
        sessionUiStateRef.current = next.uiStates;
        setActiveRunStateBySession(next.activeRuns);
        if (!run) setTransportNotice(clearInputRecordedNoticeOnRunEnd(inputRecordedNotice(), key === buildSessionRuntimeKey(currentAgentIdRef.current || '', activeSessionIdRef.current || '')));
    };

    const inputRecordedNotice = () => t('agent.chat.inputRecorded', 'Your input is recorded. Follow its application status in this work.');
    const applySubmittedRun = (key: SessionRuntimeKey, payload: SessionStartResponse) => {
        const run = submittedSessionRunState(payload);
        if (run) setActiveRunState(key, run);
        else if (key === buildSessionRuntimeKey(currentAgentIdRef.current || '', activeSessionIdRef.current || '')) {
            if ('dispatch' in payload && payload.dispatch?.kind === 'mailbox') setTransportNotice(inputRecordedNotice());
        }
    };

    const observeActiveRunState = (key: SessionRuntimeKey, run: SessionRunState) => {
        if (!activeRunStateRef.current[key]) {
            setTerminalTranscriptPendingKeys(previous => previous.has(key) ? previous : new Set(previous).add(key));
        }
        runtimeActivityAtRef.current[key] = Date.now();
        const next = applySessionActiveRunObservedState(activeRunStateRef.current, sessionUiStateRef.current, key, run);
        activeRunStateRef.current = next.activeRuns;
        sessionUiStateRef.current = next.uiStates;
        setActiveRunStateBySession(next.activeRuns);
        return next.uiStates[key];
    };

    // Identity-safe terminal bookkeeping lives in chatRuntime (policy owner).
    const markActiveRunTerminal = (key: SessionRuntimeKey, terminalRunId?: string | null): boolean =>
        markActiveRunTerminalInRegistry(locallyTerminalSessionKeysRef.current, locallyTerminalRunIdsRef.current, key, activeRunStateRef.current[key]?.runId ?? null, terminalRunId ?? null, () => setActiveRunState(key, null));

    // Turn lifecycle state machine (§3 seam 1): the RuntimePhase is the single
    // source of truth per session; waiting/streaming booleans are derived views.
    const setSessionPhase = (key: SessionRuntimeKey, phase: RuntimePhase) => {
        sessionUiStateRef.current[key] = uiForPhase(phase);
        const derived = phaseUi(phase);
        if (derived.isWaiting || derived.isStreaming) runtimeActivityAtRef.current[key] = Date.now();
    };

    const sessionPhaseOf = (key: SessionRuntimeKey): RuntimePhase =>
        sessionUiStateRef.current[key]?.phase ?? 'idle';

    const isTerminalTranscriptToolMessage = (message: AgentChatMessage | undefined) => {
        if (!message || message.role !== 'tool_call') return false;
        const kind = message.toolMeta?.kind;
        const toolMeta = message.toolMeta as (typeof message.toolMeta & { blocking?: boolean }) | null | undefined;
        return Boolean(
            toolMeta?.blocking
            || kind === 'user_clarification'
            || kind === 'plan_proposal'
            || kind === 'dynamic_workflow_proposal'
            || kind === 'plan_mode_request'
            || kind === 'create_employee_success'
            || kind === 'hr_preview',
        );
    };
    const applyTranscriptToSession = (
        agentId: string, sessionId: string,
        event: ChatTranscriptEventPayload,
        isActiveRuntime: boolean,
    ) => applyTranscriptToSessionRuntime({
        refs: {
            transcriptEvents: transcriptEventsRef.current,
            eventStores: sessionEventStoresRef.current,
            fullHydrationKeys: sessionEventFullHydrationKeysRef.current,
            replayStates: transcriptReplayStateRef.current,
            compatibilityTimelines: sessionCompatibilityTimelinesRef.current,
            visibilityBoundaries: sessionVisibilityBoundariesRef.current,
            uiStates: sessionUiStateRef.current,
            runtimeActivityAt: runtimeActivityAtRef.current,
            pendingUserMessages: pendingUserMessagesRef.current,
        },
        getActiveRunId: (key) => activeRunStateRef.current[key]?.runId ?? null,
        markActiveRunTerminal,
        isTerminalTranscriptToolMessage,
        mergePendingMessages: mergePendingForSession,
        setChatMessagesSessionId,
        enqueueChatMessagesUpdate: enqueueChatMessagesUpdateForSession,
        setChatMessagesAfterQueued: setChatMessagesAfterQueuedForSession,
        setActivePhase,
        setIsWaiting,
        setIsStreaming,
        parseChatMsg,
    }, agentId, sessionId, event, isActiveRuntime);

    const denySessionRead = (agentId: string, sessionId: string, status: 403 | 404 = 403) => {
        const runtimeKey = buildSessionRuntimeKey(agentId, sessionId);
        transcriptEventsRef.current[runtimeKey] = [];
        delete transcriptReplayStateRef.current[runtimeKey];
        delete sessionCompatibilityTimelinesRef.current[runtimeKey];
        delete sessionVisibilityBoundariesRef.current[runtimeKey];
        delete sessionEventStoresRef.current[runtimeKey];
        delete pendingUserMessagesRef.current[runtimeKey];
        setActiveRunState(runtimeKey, null);
        delete transcriptBackfillInFlightRef.current[runtimeKey];
        sessionEventFullHydrationKeysRef.current.delete(runtimeKey);
        if (currentAgentIdRef.current !== agentId || activeSessionIdRef.current !== sessionId) return;
        sessionLoadSeqRef.current += 1;
        sessionMsgAbortRef.current?.abort();
        sessionTranscriptLoadRef.current = null;
        setSessionAccessError({ sessionId, status });
        setTransportNotice(null);
        setChatMessagesAfterQueuedForSession(sessionId, () => []);
        setChatMessagesSessionId(null);
        setHistoryMessagesSessionId(null);
        updateHistoryMsgs([]);
        setBranchLineage([]);
        setIsWaiting(false);
        setIsStreaming(false);
        syncActivePhase('idle');
    };

    const backfillSessionTranscript = async (sess: any, agentId: string, fresh = false) => {
        const sessionId = String(sess?.id || '');
        if (!sessionId) return;
        const key = buildSessionRuntimeKey(agentId, sessionId);
        const operatorScopeAtRequest = sess?.operator_view ? operatorAuthorityScopeRef.current : null;
        if (sess?.operator_view && (
            !operatorScopeAtRequest
            || activeOperatorAuthorityScopeRef.current !== operatorScopeAtRequest
        )) return;
        if (sess?.operator_view) operatorRuntimeKeysRef.current.add(key);
        const authorityIsCurrent = () => !sess?.operator_view || Boolean(
            operatorScopeAtRequest
            && operatorAuthorityScopeRef.current === operatorScopeAtRequest
            && activeOperatorAuthorityScopeRef.current === operatorScopeAtRequest,
        );
        if (!transcriptReplayStateRef.current[key]) return;
        const inFlight = transcriptBackfillInFlightRef.current[key];
        if (inFlight && !fresh) return inFlight;

        const task: Promise<number | void> = Promise.resolve().then(async () => {
            if (transcriptBackfillInFlightRef.current[key] !== task) return;
            if (sessionEventStoresRef.current[key]?.recoveryRequired === 'full_hydration') {
                delete sessionEventStoresRef.current[key];
                sessionEventFullHydrationKeysRef.current.add(key);
            }
            let afterSequence = sessionEventFullHydrationKeysRef.current.has(key)
                ? 0
                : sessionEventStoresRef.current[key]?.highestContiguousSequence
                    ?? latestTranscriptSequence(transcriptEventsRef.current[key] || []);
            let pageSize = 0;
            do {
                const events = await chatApi.getSessionTranscript(agentId, sessionId, {
                    afterSequence,
                    limit: 1000,
                    schemaVersion: 2,
                    ...operatorSessionRequestOptions(Boolean(sess?.operator_view), normalizedOperatorReason),
                }) as ChatTranscriptEventPayload[];
                if (!authorityIsCurrent() || transcriptBackfillInFlightRef.current[key] !== task) return;
                pageSize = events.length;
                if (pageSize === 0) break;
                const isActiveRuntime = currentAgentIdRef.current === agentId
                    && activeSessionIdRef.current === sessionId;
                events.forEach((event) => applyTranscriptToSession(agentId, sessionId, event, isActiveRuntime));
                const nextSequence = latestTranscriptSequence(events);
                if (nextSequence <= afterSequence) break;
                afterSequence = nextSequence;
            } while (pageSize === 1000);
            if (authorityIsCurrent()) invalidateSessionRuntimeQueries(agentId, sessionId);
            return sessionEventStoresRef.current[key]?.highestContiguousSequence ?? afterSequence;
        }).catch((error) => {
            if (sess?.operator_view) denyOperatorAuthority(error);
            console.warn(`[WS] Durable transcript backfill failed for ${key}:`, error);
            throw error;
        }).finally(() => {
            if (transcriptBackfillInFlightRef.current[key] !== task) return;
            sessionEventFullHydrationKeysRef.current.delete(key);
            delete transcriptBackfillInFlightRef.current[key];
        });
        transcriptBackfillInFlightRef.current[key] = task;
        return task;
    };

    const reconcileTerminalTranscript = (sess: any, agentId: string) => {
        const key = buildSessionRuntimeKey(agentId, String(sess.id));
        if (terminalTranscriptReadsRef.current.has(key)) return;
        setTerminalTranscriptPendingKeys(previous => new Set(previous).add(key));
        reconcileSessionTranscriptSafely(() => reconcileSessionTranscriptTail(
            terminalTranscriptReadsRef.current, key, transcriptBackfillInFlightRef.current[key],
            () => backfillSessionTranscript(sess, agentId, true),
        ).finally(() => {
            sessionMessageStore.flushSession(String(sess.id));
            setTerminalTranscriptPendingKeys(previous => {
                const next = new Set(previous);
                next.delete(key);
                return next;
            });
        }), () => undefined);
    };

    const isWritableSession = (sess: any) => {
        if (!sess) return false;
        return shouldUseWritableSessionSurface(sess, currentUser?.id);
    };

    const fetchMySessions = async (silent = false, agentId: string | undefined = id) => {
        if (!agentId) return [];
        if (isOperatorOnlyRef.current && currentAgentIdRef.current === agentId) {
            setSessions([]);
            return [];
        }
        if (!silent && currentAgentIdRef.current === agentId) setSessionsLoading(true);
        try {
            const [owned, groups] = await Promise.allSettled([
                chatApi.listSessions(agentId, 'mine'),
                chatApi.listSessions(agentId, 'groups'),
            ]);
            if (currentAgentIdRef.current === agentId) setGroupDiscoveryUnavailable(groups.status === 'rejected');
            if (owned.status === 'rejected') throw owned.reason;
            const data = filterSessionsForAgent([
                ...owned.value, ...(groups.status === 'fulfilled' ? groups.value : []),
            ], agentId).sort((a, b) => Date.parse(b.last_message_at || b.created_at) - Date.parse(a.last_message_at || a.created_at));
            if (isOperatorOnlyRef.current && currentAgentIdRef.current === agentId) return [];
            if (currentAgentIdRef.current === agentId) {
                setSessions((prev: any[]) => {
                    const drafts = prev.filter((session: any) => isDraftHumanChatSession(session));
                    return [...drafts, ...data];
                });
            }
            if (!silent && currentAgentIdRef.current === agentId) setSessionsLoading(false);
            // B5 review: a failed groups read is not a confirmed-empty bot — report
            // unreadable so the manual 新对话 stays instead of an auto-draft.
            if (!data.length && groups.status === 'rejected') return null;
            return data;
        } catch {
            if (!silent && currentAgentIdRef.current === agentId) setSessionsLoading(false);
            return null; // null = unreadable; [] = read and genuinely empty
        }
    };

    const fetchAllSessions = createSessionInventoryLoader({
        agentId: id,
        normalizedOperatorReason,
        denyOperatorAuthority,
        operatorAuthorityScopeRef,
        sessionListAuthorityKeyRef,
        allSessionsAuthorityScopeRef,
        currentAgentIdRef,
        setAllSessions,
        setAllSessionsLoading,
    });

    const selectSession = async (sess: any) => {
        const targetAgentId = id;
        if (!targetAgentId) return;
        if (!sessionBelongsToAgent(sess, targetAgentId)) return;
        const operatorScopeAtRequest = sess?.operator_view ? operatorAuthorityScopeRef.current : null;
        if (sess?.operator_view && !operatorScopeAtRequest) return;
        const sessionId = String(sess.id);
        const runtimeKey = buildSessionRuntimeKey(targetAgentId, sessionId);
        if (sess?.operator_view) operatorRuntimeKeysRef.current.add(runtimeKey);
        const runtimeState = sessionUiStateRef.current[runtimeKey] || uiForPhase('idle');
        const activeRunState = activeRunStateRef.current[runtimeKey];
        const writableSession = isWritableSession(sess);
        const liveTranscript = writableSession || isLiveDelegationSession(sess);
        const draftSession = isDraftHumanChatSession(sess);
        const operatorOptions = operatorSessionRequestOptions(Boolean(sess?.operator_view), normalizedOperatorReason);
        const authorityIsCurrent = () => !sess?.operator_view || Boolean(
            operatorScopeAtRequest
            && operatorAuthorityScopeRef.current === operatorScopeAtRequest
            && activeOperatorAuthorityScopeRef.current === operatorScopeAtRequest,
        );
        const transcriptSurface = liveTranscript ? 'chat' : 'history';
        const nextTranscriptLoad: SessionTranscriptLoadDescriptor = {
            key: runtimeKey,
            surface: transcriptSurface,
        };
        setSessionAccessError(null);
        if (activeSessionIdRef.current !== sessionId) dropUntouchedDraftText(draftTextRef, setChatInput);
        activeSessionIdRef.current = sessionId;
        activeOperatorAuthorityScopeRef.current = operatorScopeAtRequest;
        setCreatedAgentId(null);
        if (liveTranscript) {
            setHistoryMessagesSessionId(null);
            setChatMessagesSessionId((current) => (current === sessionId ? current : null));
        } else {
            setChatMessagesSessionId(null);
            setHistoryMessagesSessionId((current) => (current === sessionId ? current : null));
        }
        setTransportNotice(null);
        setSessionCommandControl(null);
        syncActivePhase(
            runtimeState.phase !== 'idle'
                ? runtimeState.phase
                : (activeRunState ? 'resuming' : 'idle'),
        );
        setSessionPermissionMode(sessionPermissionModeFromSession(sess));
        setActiveSession(sess);
        setAgentExpired(false);
        syncActiveSocketState(sess, targetAgentId, !isDraftHumanChatSession(sess) && liveTranscript);

        if (draftSession) {
            sessionMsgAbortRef.current?.abort();
            setChatMessagesAfterQueued(() => []);
            setChatMessagesSessionId(sessionId);
            updateHistoryMsgs([]);
            setHistoryMessagesSessionId(null);
            setBranchLineage([]);
            setIsWaiting(false);
            setIsStreaming(false);
            return;
        }

        // Abort any pending message load and increment sequence
        if (shouldReuseSessionTranscriptLoad(sessionTranscriptLoadRef.current, nextTranscriptLoad)) {
            return;
        }
        sessionMsgAbortRef.current?.abort();
        const controller = new AbortController();
        sessionMsgAbortRef.current = controller;
        const loadSeq = ++sessionLoadSeqRef.current;
        sessionTranscriptLoadRef.current = {
            ...nextTranscriptLoad,
            loadSeq,
        };
        let canonicalHydrationInFlight: Promise<number | void> | undefined;
        let publishedCanonicalSnapshot = false;
        try {
            const publishCanonicalSnapshot = (snapshot: ChatTranscriptEventPayload[]) => {
                if (snapshot.length === 0) return;
                if (controller.signal.aborted || loadSeq !== sessionLoadSeqRef.current) return;
                if (currentAgentIdRef.current !== targetAgentId) return;
                if (activeSessionIdRef.current !== sessionId) return;
                if (!authorityIsCurrent()) return;
                const projected = projectCanonicalTranscriptSnapshot({
                    existing: transcriptEventsRef.current[runtimeKey] || [],
                    snapshot,
                    session: sess,
                    parseMessage: parseChatMsg,
                });
                transcriptEventsRef.current[runtimeKey] = projected.events;
                if (projected.store) sessionEventStoresRef.current[runtimeKey] = projected.store;
                transcriptReplayStateRef.current[runtimeKey] = projected.replay;
                sessionCompatibilityTimelinesRef.current[runtimeKey] = projected.compatibilityTimeline;
                sessionVisibilityBoundariesRef.current[runtimeKey] = projected.visibilityBoundary;
                sessionUiStateRef.current[runtimeKey] = projected.ui;
                syncActivePhase(projected.ui.phase);
                const { messages: preParsed, activeProjection } = projected;
                if (activeProjection.checkpointEventId) {
                    if (activeProjection.draftContent) setChatInput(activeProjection.draftContent);
                    if (activeProjection.shouldScrollToProjectionTail && !publishedCanonicalSnapshot) {
                        setProjectionTailScrollNonce(prev => prev + 1);
                    }
                }
                publishedCanonicalSnapshot = true;
                if (liveTranscript) {
                    setChatMessagesSessionId(sessionId);
                    setChatMessagesAfterQueuedForSession(sessionId, () => mergePendingForSession(runtimeKey, preParsed));
                } else {
                    setHistoryMessagesSessionId(sessionId);
                    updateHistoryMsgs(preParsed);
                }
                return liveSubscriptionWatermark(projected.store);
            };
            const canonicalHydration = loadCanonicalSessionTranscript(
                (page) => retrySessionRead(() => chatApi.getSessionTranscript(targetAgentId, sessionId, {
                    ...page,
                    signal: controller.signal,
                    ...operatorOptions,
                }) as Promise<ChatTranscriptEventPayload[]>, { signal: controller.signal }),
                publishCanonicalSnapshot,
                { session: sess },
            );
            canonicalHydrationInFlight = canonicalHydration.liveReady;
            transcriptBackfillInFlightRef.current[runtimeKey] = canonicalHydrationInFlight;
            const transcriptEvents = await canonicalHydration;
            if (controller.signal.aborted || loadSeq !== sessionLoadSeqRef.current) return;
            if (currentAgentIdRef.current !== targetAgentId) return;
            if (activeSessionIdRef.current !== sessionId) return;
            if (!authorityIsCurrent()) return;
            if (transcriptEvents.length === 0) {
                const msgs = await retrySessionRead(() => chatApi.getSessionMessages(targetAgentId, sessionId, {
                    signal: controller.signal,
                    ...operatorOptions,
                }), { signal: controller.signal });
                if (controller.signal.aborted || loadSeq !== sessionLoadSeqRef.current) return;
                if (!authorityIsCurrent()) return;
                if (isCanonicalSessionHistory(msgs)) {
                    publishCanonicalSnapshot(msgs as ChatTranscriptEventPayload[]);
                    return;
                }
                const storedParsed = msgs.map((m: any) => parseChatMsg(normalizeStoredChatMessage(m)));
                let preParsed = storedParsed;
                transcriptReplayStateRef.current[runtimeKey] = {
                    ...createEmptyTranscriptReplayState(),
                    messages: preParsed,
                };
                const activeProjection = applySessionActiveProjection(sess, preParsed);
                preParsed = activeProjection.messages;
                if (activeProjection.checkpointEventId) {
                    const replay = transcriptReplayStateRef.current[runtimeKey];
                    if (replay) {
                        transcriptReplayStateRef.current[runtimeKey] = {
                            ...replay,
                            messages: activeProjection.messages,
                        };
                    }
                    if (activeProjection.draftContent) setChatInput(activeProjection.draftContent);
                    if (activeProjection.shouldScrollToProjectionTail) {
                        setProjectionTailScrollNonce(prev => prev + 1);
                    }
                }
                // Stored fallback messages own no event sequences: seed deterministic pre-live timeline identities and carry the same rewind boundary as the canonical path.
                const fallbackTimeline = createCompatibilityMessageTimeline();
                seedCompatibilityTimelineIdentities(
                    fallbackTimeline,
                    transcriptReplayStateRef.current[runtimeKey]?.messages || [],
                );
                sessionCompatibilityTimelinesRef.current[runtimeKey] = fallbackTimeline;
                sessionVisibilityBoundariesRef.current[runtimeKey] = activeProjection.checkpointEventId
                    ? buildSessionVisibilityBoundary(activeProjection.checkpointEventId, storedParsed, activeProjection.messages)
                    : null;
                if (liveTranscript) {
                    setChatMessagesSessionId(sessionId);
                    setChatMessagesAfterQueuedForSession(sessionId, () => mergePendingForSession(runtimeKey, preParsed));
                } else {
                    setHistoryMessagesSessionId(sessionId);
                    updateHistoryMsgs(preParsed);
                }
            }
            sessionEventFullHydrationKeysRef.current.delete(runtimeKey);
            setActiveSession((current: any | null) => resolvePendingSessionLookup(current, sessionId));
            setTransportNotice((current) => nextSessionBackfillNotice(current, t('agent.chat.sessionBackfillIncomplete', 'Latest activity is visible, but older session evidence is still recovering.'), false));
        } catch (err: any) {
            if (err?.name === 'AbortError') return;
            if (loadSeq !== sessionLoadSeqRef.current) return;
            if (currentAgentIdRef.current !== targetAgentId) return;
            if (activeSessionIdRef.current !== sessionId) return;
            if (!authorityIsCurrent()) return;
            if (sess?.operator_view && denyOperatorAuthority(err)) return;
            if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
                denySessionRead(targetAgentId, sessionId, err.status);
                return;
            }
            if (publishedCanonicalSnapshot) {
                console.error('Failed to load session messages:', err);
                sessionEventFullHydrationKeysRef.current.add(runtimeKey);
                const sequences = (transcriptEventsRef.current[runtimeKey] || []).map(event => Number(event.sequence)).filter(sequence => sequence > 0);
                const hasEarlierHistory = sequences.length > 0 && Math.min(...sequences) > 1;
                setTransportNotice(current => nextSessionBackfillNotice(current,
                    t('agent.chat.sessionBackfillIncomplete', 'Earlier messages are still loading. Please wait.'), hasEarlierHistory));
                return;
            }
            console.error('Failed to load session messages:', err);
            const failureMessage = buildSessionTranscriptLoadFailureMessage(
                t(
                    'agent.chat.sessionLoadFailed',
                    'Conversation failed to load. Please retry this session or refresh the page.',
                ),
            );
            if (liveTranscript) {
                setChatMessagesSessionId(sessionId);
                setChatMessagesAfterQueuedForSession(sessionId, () => mergePendingForSession(runtimeKey, [failureMessage]));
            } else {
                setHistoryMessagesSessionId(sessionId);
                updateHistoryMsgs([failureMessage]);
            }
            setActiveSession((current: any | null) => resolvePendingSessionLookup(current, sessionId));
        } finally {
            if (transcriptBackfillInFlightRef.current[runtimeKey] === canonicalHydrationInFlight) {
                delete transcriptBackfillInFlightRef.current[runtimeKey];
            }
            const currentLoad = sessionTranscriptLoadRef.current;
            if (
                currentLoad?.key === runtimeKey
                && currentLoad.surface === transcriptSurface
                && currentLoad.loadSeq === loadSeq
            ) {
                sessionTranscriptLoadRef.current = null;
            }
        }
    };

    const fetchBranchLineage = async (agentId: string | undefined = id, sessionId: string | undefined = activeSession?.id ? String(activeSession.id) : undefined) => {
        if (!agentId || !sessionId || isTranscriptOnlySession(activeSession, currentUser?.id)) {
            setBranchLineage([]);
            return;
        }
        const operatorView = activeSession?.operator_view === true;
        const operatorScopeAtRequest = operatorView ? operatorAuthorityScopeRef.current : null;
        if (operatorView && (
            !operatorScopeAtRequest
            || activeOperatorAuthorityScopeRef.current !== operatorScopeAtRequest
        )) {
            setBranchLineage([]);
            return;
        }
        setBranchLineageLoading(true);
        try {
            const lineage = await chatApi.getSessionLineage(
                agentId,
                sessionId,
                operatorSessionRequestOptions(operatorView, normalizedOperatorReason),
            );
            if (currentAgentIdRef.current !== agentId || activeSessionIdRef.current !== sessionId) return;
            if (operatorView && operatorAuthorityScopeRef.current !== operatorScopeAtRequest) return;
            setBranchLineage((lineage || []).map((item: any) => ({
                id: String(item.id),
                parent_session_id: item.parent_session_id ?? null,
                root_session_id: item.root_session_id ?? null,
                title: item.title ?? null,
                branch: item.branch ?? null,
                created_at: item.created_at ?? null,
            })));
        } catch (err) {
            if (operatorView && denyOperatorAuthority(err)) return;
            console.warn('Failed to load branch lineage:', err);
            setBranchLineage([]);
        } finally {
            if (!operatorView || operatorAuthorityScopeRef.current === operatorScopeAtRequest) {
                setBranchLineageLoading(false);
            }
        }
    };

    const selectBranchSession = async (sessionId: string) => {
        const known = [...sessions, ...allSessions].find((session: any) => String(session.id) === String(sessionId));
        if (known) {
            await selectSession(known);
            ensureSessionWorkbenchRoute(sessionId);
            return;
        }
        const branch = branchLineage.find((item) => String(item.id) === String(sessionId));
        const operatorBranchView = activeSession?.operator_view === true;
        if (operatorBranchView && !activeOperatorSessionAuthorized) return;
        await selectSession({
            id: sessionId,
            agent_id: id,
            user_id: operatorBranchView ? (activeSession?.user_id != null ? String(activeSession.user_id) : undefined) : (currentUser?.id ? String(currentUser.id) : undefined),
            title: branch?.title || 'Branch',
            created_at: branch?.created_at,
            parent_session_id: branch?.parent_session_id ?? null,
            root_session_id: branch?.root_session_id ?? (branch?.branch?.root_session_id ? String(branch.branch.root_session_id) : null),
            transcript_metadata_json: branch?.branch ?? null,
            source_channel: 'web',
            listed_surface: 'chat',
            ...(operatorBranchView
                ? { read_only: true, is_current_user_session: false, authority_source: activeSession?.authority_source, operator_view: true }
                : undefined),
        });
        ensureSessionWorkbenchRoute(sessionId);
    };

    const ensureSessionWorkbenchRoute = (sessionId: string) => {
        setActiveTabRaw('chat');
        navigate(buildSessionWorkbenchNavigation(location.pathname, location.search, sessionId), { replace: true });
    };

    const openSessionCommandControl = (commandSessionId: string, control: SessionCommandControlState) => {
        // A response for an abandoned selection must not route or replace the newly selected session.
        if (activeSessionIdRef.current != null && activeSessionIdRef.current !== commandSessionId) return;
        const sessionForRoute = activeSessionIdRef.current ?? (activeSession?.id != null ? String(activeSession.id) : null);
        if (sessionForRoute) ensureSessionWorkbenchRoute(sessionForRoute);
        else setActiveTab('chat');
        setSessionCommandControl(control);
    };

    const handleSessionCommandUiAction = async (response: Awaited<ReturnType<typeof ccParityApi.executeCommand>>, currentSessionId: string) => {
        const uiAction = getSessionCommandUiAction(response);
        if (!uiAction || !id) return false;
        // currentSessionId is the exact command request's durable session, passed by both callers;
        // never re-resolve identity from the mutable current UI selection at response time.
        const selectionMoved = activeSessionIdRef.current != null && activeSessionIdRef.current !== currentSessionId;
        const actionResult = commandResultRecord(response);
        const message = typeof uiAction.message === 'string' && uiAction.message.trim()
            ? uiAction.message.trim()
            : formatSlashCommandResult(response);
        const routedCommand = sessionPanelCommandForUiAction(uiAction.type);
        if (routedCommand) {
            queryClient.setQueryData(['session-command-panel', id, currentSessionId, routedCommand], response);
            if (!selectionMoved) {
                const workbench = buildSessionWorkbenchNavigation(location.pathname, location.search, currentSessionId);
                navigate(buildSessionCommandPanelNavigation(workbench.pathname, workbench.search, routedCommand), { replace: true });
                setSessionCommandControl(null);
            }
            showToast(message, uiAction.level === 'error' ? 'error' : 'success');
            return true;
        }

        if (uiAction.type === 'switch_session') {
            const targetSession = actionResult?.session && typeof actionResult.session === 'object'
                ? actionResult.session as any
                : null;
            const draftContent = branchDraftContent({ branch: objectValue(actionResult?.branch) }, '');
            const targetSessionId = String(uiAction.session_id || targetSession?.id || '');
            if (targetSessionId) {
                if (targetSession) {
                    setSessions(prev => {
                        if (prev.some((session: any) => String(session.id) === targetSessionId)) return prev;
                        return [targetSession, ...prev];
                    });
                    setAllSessions(prev => {
                        if (prev.some((session: any) => String(session.id) === targetSessionId)) return prev;
                        return [targetSession, ...prev];
                    });
                    await selectSession(targetSession);
                } else {
                    await selectBranchSession(targetSessionId);
                }
                await fetchMySessions(true, id);
                await fetchBranchLineage(id, targetSessionId);
            }
            showToast(message, 'success');
            invalidateSessionRuntimeQueries(id, currentSessionId);
            if (targetSessionId && targetSessionId !== currentSessionId) {
                invalidateSessionRuntimeQueries(id, targetSessionId);
            }
            if (targetSessionId) {
                ensureSessionWorkbenchRoute(targetSessionId);
            }
            if (draftContent) setChatInput(draftContent);
            return true;
        }

        if (uiAction.type === 'open_checkpoint_selector') {
            const checkpoints = normalizeSessionCommandCheckpoints(uiAction.checkpoints || actionResult?.checkpoints);
            openSessionCommandControl(currentSessionId, {
                type: 'checkpoint_selector',
                title: t('sessionWorkbench.commandPanel.selectCheckpointTitle', 'Choose where to go back'),
                message: checkpoints.length > 0
                    ? t('sessionWorkbench.commandPanel.selectCheckpointMessage', 'Choose an earlier request. The full history stays preserved.')
                    : t('sessionWorkbench.commandPanel.noCheckpoints', 'This session has no earlier request to return to.'),
                command: response.command,
                checkpoints,
                payload: actionResult,
            });
            invalidateSessionRuntimeQueries(id, currentSessionId);
            showToast(
                t('sessionWorkbench.commandPanel.selectCheckpointTitle', 'Choose where to go back'),
                uiAction.level === 'error' ? 'error' : 'success',
            );
            return true;
        }

        if (uiAction.type === 'open_resume_picker') {
            const control = buildSessionCommandStatusControl(t, uiAction.type, {
                command: response.command,
                level: uiAction.level === 'error' ? 'error' : 'info',
                payload: actionResult,
                interrupted: actionResult?.interrupted === true,
                resumeState: typeof actionResult?.resume_state === 'string' ? actionResult.resume_state : undefined,
            });
            openSessionCommandControl(currentSessionId, control);
            invalidateSessionRuntimeQueries(id, currentSessionId);
            showToast(control.title, uiAction.level === 'error' ? 'error' : 'success');
            return true;
        }

        if (uiAction.type === 'copy_to_clipboard') {
            const content = typeof uiAction.content === 'string' ? uiAction.content : '';
            if (content && navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(content);
            }
            showToast(message, 'success');
            return true;
        }

        if (uiAction.type === 'open_export_panel') {
            openSessionCommandControl(currentSessionId, {
                type: 'export_panel',
                title: message || 'Session export',
                message: 'Session export is ready.',
                command: response.command,
                payload: actionResult,
            });
            showToast(message, 'success');
            invalidateSessionRuntimeQueries(id, currentSessionId);
            return true;
        }

        if (uiAction.type === 'confirm_workspace_restore') {
            openSessionCommandControl(currentSessionId, buildSessionCommandStatusControl(t, uiAction.type, {
                command: response.command,
                payload: actionResult,
            }));
            invalidateSessionRuntimeQueries(id, currentSessionId);
            return true;
        }

        if (
            uiAction.type === 'install_compacted_context'
            || uiAction.type === 'install_active_projection'
            || uiAction.type === 'install_workspace_snapshot'
            || uiAction.type === 'install_active_projection_with_workspace'
        ) {
            const workspaceRestore = uiAction.type === 'install_workspace_snapshot' || uiAction.type === 'install_active_projection_with_workspace';
            const isRewindProjection = uiAction.type === 'install_active_projection' || uiAction.type === 'install_active_projection_with_workspace';
            if (isRewindProjection) {
                const checkpointEventId = checkpointEventIdFromPayload(actionResult, uiAction);
                const draftContent = draftContentFromCheckpointPayload(actionResult, uiAction);
                const checkpointCreatedAt = stringValueFromUnknown(objectValue(actionResult?.checkpoint).created_at);
                if (draftContent) setChatInput(draftContent);
                if (checkpointEventId) {
                    const activeKey = buildSessionRuntimeKey(id, currentSessionId);
                    // Boundary and trim ALWAYS derive from ONE current list: the chat surface via the message store's synchronously flushed updater list (queued live updates included), the history surface via the tracked mirror ref.
                    if (chatMessagesSessionId === currentSessionId) {
                        sessionVisibilityBoundariesRef.current[activeKey] = installRewindVisibilityBoundaryFromStore({
                            store: sessionMessageStore,
                            sessionId: currentSessionId,
                            previous: sessionVisibilityBoundariesRef.current[activeKey],
                            checkpointEventId,
                            marker: rewindMarkerMessage(checkpointEventId),
                            ...(checkpointCreatedAt ? { checkpointCreatedAt } : {}),
                        });
                    } else {
                        const install = installRewindVisibilityBoundary({
                            previous: sessionVisibilityBoundariesRef.current[activeKey],
                            checkpointEventId,
                            visibleMessages: historyMessagesSessionId === currentSessionId ? historyMessagesRef.current : [],
                            ...(checkpointCreatedAt ? { checkpointCreatedAt } : {}),
                        });
                        sessionVisibilityBoundariesRef.current[activeKey] = install.boundary;
                        if (historyMessagesSessionId === currentSessionId) updateHistoryMsgs(install.trimmedVisibleMessages);
                    }
                    // The legacy replay baseline is trimmed separately, for its own state only.
                    const replay = transcriptReplayStateRef.current[activeKey];
                    if (replay) {
                        transcriptReplayStateRef.current[activeKey] = {
                            ...replay,
                            messages: trimMessagesBeforeTranscriptEvent(replay.messages, checkpointEventId, checkpointCreatedAt),
                        };
                    }
                    setProjectionTailScrollNonce(prev => prev + 1);
                    // The pre-command transcript load captured the stale session value: abort it and clear its generation (existing controller.signal/loadSeq guards make every old publish callback inert), update local session copies, then rehydrate from the accepted rewind projection. The immediate boundary/UI above stays visible meanwhile; selectSession catches its own load errors.
                    const rewoundSession = withRewindActiveProjection(activeSession, actionResult, checkpointEventId, draftContent);
                    setActiveSession(rewoundSession);
                    setSessions(prev => prev.map((entry: any) => (String(entry.id) === currentSessionId ? rewoundSession : entry)));
                    setAllSessions(prev => prev.map((entry: any) => (String(entry.id) === currentSessionId ? rewoundSession : entry)));
                    sessionMsgAbortRef.current?.abort();
                    sessionTranscriptLoadRef.current = null;
                    void selectSession(rewoundSession);
                }
            }
            const control = buildSessionCommandStatusControl(t, uiAction.type, {
                command: response.command,
                level: uiAction.level === 'error' ? 'error' : 'success',
                payload: actionResult,
            });
            openSessionCommandControl(currentSessionId, control);
            invalidateSessionRuntimeQueries(id, currentSessionId);
            showToast(control.title, uiAction.level === 'error' ? 'error' : 'success');
            return true;
        }

        if (uiAction.type === 'open_side_question') {
            openSessionCommandControl(currentSessionId, {
                type: 'side_question',
                title: message || 'Side question',
                message,
                command: response.command,
                payload: actionResult,
            });
            invalidateSessionRuntimeQueries(id, currentSessionId);
            showToast(message, uiAction.level === 'error' ? 'error' : 'success');
            return true;
        }

        if (uiAction.type === 'toast') {
            invalidateSessionRuntimeQueries(id, currentSessionId);
            showToast(message, uiAction.level === 'error' ? 'error' : 'success');
            return true;
        }

        showToast(message, 'success');
        return true;
    };

    const handleRunSessionCommandFromUi = async (command: string, args: Record<string, unknown> = {}) => {
        const currentSessionId = activeSessionIdRef.current ?? (activeSession?.id != null ? String(activeSession.id) : null);
        if (!id || !currentSessionId) return;
        try {
            const response = await ccParityApi.executeCommand(id, command, {
                arguments: args,
                session_id: currentSessionId,
            });
            const handled = await handleSessionCommandUiAction(response, currentSessionId);
            if (!handled) {
                showToast(formatSlashCommandResult(response), 'success');
                invalidateSessionRuntimeQueries(id, currentSessionId);
            }
        } catch (err: any) {
            showToast(err?.message || t('agent.chat.commands.failed', 'Failed to run command'), 'error');
        }
    };

    const createNewSession = async () => {
        if (!id) return;
        const draft = createDraftChatSession({
            agentId: id,
            userId: currentUser?.id ? String(currentUser.id) : undefined,
            permissionMode: defaultSessionPermissionModeFromAgent(agent),
        });
        leftRouteSessionRef.current = requestedSessionId ?? null;
        navigate(newSessionLocation(id, location.search), { replace: true, state: null });
        setSessions(prev => [draft, ...prev.filter((session: any) => !isDraftHumanChatSession(session))]);
        setIsStreaming(false);
        setIsWaiting(false);
        await selectSession(draft);
    };

    const replaceDraftActiveSession = (agentId: string, draftId: string, created: ChatSession) => {
        const draftKey = buildSessionRuntimeKey(agentId, draftId);
        const nextKey = buildSessionRuntimeKey(agentId, String(created.id));
        pendingUserMessagesRef.current[nextKey] = pendingUserMessagesRef.current[draftKey] || [];
        delete pendingUserMessagesRef.current[draftKey];
        setChatMessagesAfterQueuedForSession(String(created.id), prev => mergePendingForSession(nextKey, prev));
        setSessions(prev => [created, ...prev.filter((session: any) => String(session.id) !== draftId)]);
        activeSessionIdRef.current = String(created.id);
        setActiveSession(created);
        setChatMessagesSessionId(String(created.id));
        setHistoryMessagesSessionId(null);
        setSessionPermissionMode(sessionPermissionModeFromSession(created));
        navigate(buildSessionWorkbenchNavigation(location.pathname, location.search, String(created.id)), { replace: true });
        return created;
    };

    const ensureDurableActiveSession = async () => {
        if (!id || !activeSession?.id) return null;
        if (!isDraftHumanChatSession(activeSession)) return activeSession;
        const draftId = String(activeSession.id);
        const created = await chatApi.createSession(id);
        return replaceDraftActiveSession(id, draftId, created);
    };

    const startRunForActiveSession = async (input: StartSessionRunInput): Promise<{ session: ChatSession; run: SessionStartResponse } | null> => {
        if (!id || !activeSession?.id) return null;
        if (!isDraftHumanChatSession(activeSession)) {
            const run = await chatApi.startSessionRun(id, String(activeSession.id), input);
            return { session: activeSession as ChatSession, run };
        }
        const draftId = String(activeSession.id);
        const response = await chatApi.createSessionRun(id, input);
        const created = replaceDraftActiveSession(id, draftId, response.session);
        return { session: created, run: response.run };
    };

    const deleteSession = async (sessionId: string) => {
        const target = [...sessions, ...allSessions].find((session: any) => String(session.id) === String(sessionId));
        setDeleteSessionConfirm({ sessionId, title: sessionTitleForUser(target, t('agent.chat.session', 'Session'), t('agent.chat.delegation', 'Delegation'), t('assistant.title', 'My Assistant')) });
    };
    const confirmDeleteSession = async () => {
        if (!deleteSessionConfirm) return;
        const sessionId = deleteSessionConfirm.sessionId;
        setDeleteSessionConfirm(null);
        try {
            await chatApi.deleteSession(id!, sessionId);
            if (id) closeSessionSocket(buildSessionRuntimeKey(id, sessionId), true);
            // Leave the removed conversation's URL so it cannot reselect itself.
            if (activeSession?.id === sessionId) {
                activeSessionIdRef.current = null;
                setActiveSession(null);
                setChatMessagesAfterQueued(() => []);
                setChatMessagesSessionId(null);
                updateHistoryMsgs([]);
                setHistoryMessagesSessionId(null);
                setTransportNotice(null);
                resetActiveTransportState();
                setIsStreaming(false);
                setIsWaiting(false);
                navigate(`/agents/${id}#chat`, { replace: true });
            }
            await fetchMySessions(false, id);
            await fetchAllSessions();
        } catch (e: any) {
            showToast(e.message || t('chat.removeSessionFailed', 'Failed to remove the conversation from your list.'), 'error');
        }
    };

    const [chatMessagesSessionId, setChatMessagesSessionId] = useState<string | null>(null);
    const sessionMessageStoreRef = useRef<ReturnType<typeof createSessionMessageStore> | null>(null);
    if (!sessionMessageStoreRef.current) {
        sessionMessageStoreRef.current = createSessionMessageStore();
    }
    const sessionMessageStore = sessionMessageStoreRef.current;
    const chatMessages = useSessionMessages(sessionMessageStore, chatMessagesSessionId);
    const enqueueChatMessagesUpdateForSession = React.useCallback((sessionId: string | null | undefined, update: ChatMessagesUpdater) => sessionMessageStore.enqueueUpdate(sessionId, update), [sessionMessageStore]);
    const setChatMessagesAfterQueuedForSession = React.useCallback((sessionId: string | null | undefined, update: ChatMessagesUpdater) => sessionMessageStore.updateAfterQueued(sessionId, update), [sessionMessageStore]);
    const resolveCurrentChatMessagesSessionId = React.useCallback(() => (
        activeSessionIdRef.current
        || chatMessagesSessionId
        || (activeSession?.id ? String(activeSession.id) : null)
    ), [activeSession?.id, chatMessagesSessionId]);
    const enqueueChatMessagesUpdate = React.useCallback((update: ChatMessagesUpdater) => {
        enqueueChatMessagesUpdateForSession(resolveCurrentChatMessagesSessionId(), update);
    }, [enqueueChatMessagesUpdateForSession, resolveCurrentChatMessagesSessionId]);
    const setChatMessagesAfterQueued = React.useCallback((update: ChatMessagesUpdater) => {
        setChatMessagesAfterQueuedForSession(resolveCurrentChatMessagesSessionId(), update);
    }, [resolveCurrentChatMessagesSessionId, setChatMessagesAfterQueuedForSession]);
    useEffect(() => () => {
        sessionMessageStore.clearAll();
    }, [sessionMessageStore]);
    const [chatInput, setChatInput] = useState('');
    const [planModeRequested, setPlanModeRequested] = useState(false);
    const [goalModeRequested, setGoalModeRequested] = useState(false);
    const composerSendInFlight = useRef(false);
    const goalStartRequestRef = useRef<{ fingerprint: string; requestId: string } | null>(null);
    const [sessionPermissionMode, setSessionPermissionMode] = useState<SessionPermissionMode>(DEFAULT_SESSION_PERMISSION_MODE);
    const [fullAccessPromptOpen, setFullAccessPromptOpen] = useState(false);
    const [sessionCommandControl, setSessionCommandControl] = useState<SessionCommandControlState | null>(null);
    const [projectionTailScrollNonce, setProjectionTailScrollNonce] = useState(0);

    const applySessionPermissionUpdate = (
        sessionId: string,
        mode: SessionPermissionMode,
    ) => {
        setSessionPermissionMode(mode);
        setActiveSession((current: any | null) =>
            current && String(current.id) === sessionId
                ? withSessionPermissionMode(current, mode)
                : current,
        );
        setSessions((current) =>
            current.map((session) =>
                String(session.id) === sessionId
                    ? withSessionPermissionMode(session, mode)
                    : session,
            ),
        );
        setAllSessions((current) =>
            current.map((session) =>
                String(session.id) === sessionId
                    ? withSessionPermissionMode(session, mode)
                    : session,
            ),
        );
    };

    const handleSetSessionPermissionMode = async (mode: SessionPermissionMode) => {
        if (mode === 'bypassPermissions') {
            setFullAccessPromptOpen(true);
            return;
        }
        await persistSessionPermissionMode(mode);
    };

    const persistSessionPermissionMode = async (mode: SessionPermissionMode) => {
        const previous = sessionPermissionMode;
        if (!id || !activeSession?.id) return;
        if (isDraftHumanChatSession(activeSession) && mode !== 'bypassPermissions') {
            applySessionPermissionUpdate(String(activeSession.id), mode);
            return;
        }
        let targetSession = activeSession;
        try {
            if (isDraftHumanChatSession(targetSession)) {
                targetSession = await ensureDurableActiveSession();
            }
            if (!targetSession?.id) return;
            const sessionId = String(targetSession.id);
            applySessionPermissionUpdate(sessionId, mode);
            const result: any = await chatApi.updateSessionPermissionProfile(id, sessionId, { permission_mode: mode });
            applySessionPermissionUpdate(sessionId, sessionPermissionModeFromSession(result));
            invalidateSessionRuntimeQueries(id, sessionId);
        } catch (err: any) {
            applySessionPermissionUpdate(String(targetSession?.id || activeSession.id), previous);
            const msg = err?.message || t('agent.chat.permission.updateFailed', 'Failed to update session permission mode');
            showToast(msg, 'error');
        }
    };

    const handleConfirmFullAccess = () => {
        setFullAccessPromptOpen(false);
        void persistSessionPermissionMode('bypassPermissions');
    };

    const handleCancelFullAccess = () => {
        setFullAccessPromptOpen(false);
    };
    const openPlanModeReview = async (request: string) => {
        if (!id) throw new Error('agent_required');
        const handoff = buildAssignmentHandoff(request, 'plan');
        const session = await chatApi.createSession(id, buildAssignmentSessionTitle(handoff.content));
        if (!session?.id) throw new Error('plan_review_session_missing');
        navigate(`/agents/${id}/sessions/${session.id}`, {
            state: { assignmentDraft: handoff },
        });
    };
    const planModeScopeKey = buildPlanModeScopeKey(id, activeSession?.id);
    const planModeScopeKeyRef = useRef(planModeScopeKey);
    useEffect(() => {
        const previousScopeKey = planModeScopeKeyRef.current;
        planModeScopeKeyRef.current = planModeScopeKey;
        setPlanModeRequested((currentRequested) =>
            nextPlanModeRequestedForScope({
                currentRequested,
                previousScopeKey,
                nextScopeKey: planModeScopeKey,
            }),
        );
        setGoalModeRequested(false);
    }, [planModeScopeKey]);
    const consumedAssignmentHandoffRef = useRef<string | null>(null);
    useEffect(() => {
        const handoff = readAssignmentHandoff(location.state);
        if (!handoff || !requestedSessionId || String(activeSession?.id || '') !== String(requestedSessionId)) return;
        const handoffKey = `${requestedSessionId}:${handoff.intent}:${handoff.content}`;
        if (consumedAssignmentHandoffRef.current === handoffKey) return;
        consumedAssignmentHandoffRef.current = handoffKey;
        setChatInput(handoff.content);
        setPlanModeRequested(handoff.intent === 'plan');
        setGoalModeRequested(handoff.intent === 'goal');
        navigate(
            { pathname: location.pathname, search: location.search, hash: location.hash },
            { replace: true, state: null },
        );
    }, [activeSession?.id, location.hash, location.pathname, location.search, location.state, navigate, requestedSessionId]);
    useEffect(() => {
        setSessionPermissionMode(sessionPermissionModeFromSession(activeSession));
    }, [
        activeSession?.id,
        activeSession?.permission_mode,
        activeSession?.permission_profile?.mode,
        activeSession?.transcript_metadata_json?.permission_mode,
    ]);
    const { uploading, uploadProgress, uploadAbortRef, attachedFiles, setAttachedFiles,
        fileInputRef, handleChatFile, handlePaste } = useChatAttachments(id, t,
            (message, type) => showToast(message, type), () => void queryClient.invalidateQueries({ queryKey: ['v3-personal-documents'] }));
    const composerDraftRef = useRef({ text: chatInput, files: attachedFiles });
    if (composerDraftRef.current.text !== chatInput || composerDraftRef.current.files !== attachedFiles) {
        composerDraftRef.current = { text: chatInput, files: attachedFiles };
    }
    const [isWaiting, setIsWaiting] = useState(false);
    const [isStreaming, setIsStreaming] = useState(false);
    // RuntimePhase for the ACTIVE session (§3 seam 1). isWaiting/isStreaming are
    // derived views kept in sync through syncActivePhase — never set directly
    // on lifecycle paths anymore.
    const [activePhase, setActivePhase] = useState<RuntimePhase>('idle');
    const compactingSessionsRef = useRef(new Set<SessionRuntimeKey>());
    const [compactingSessions, setCompactingSessions] = useState<ReadonlySet<SessionRuntimeKey>>(compactingSessionsRef.current);
    const syncActivePhase = (phase: RuntimePhase) => {
        setActivePhase(phase);
        const derived = phaseUi(phase);
        setIsWaiting(derived.isWaiting);
        setIsStreaming(derived.isStreaming);
    };
    const [transportNotice, setTransportNotice] = useState<string | null>(null);

    const [createdAgentId, setCreatedAgentId] = useState<string | null>(null);
    const chatEndRef = useRef<HTMLDivElement>(null);
    const isNearBottom = useRef(true);
    const chatContainerRef = useChatAutoFollow(isNearBottom);
    const chatInputRef = useRef<HTMLTextAreaElement>(null);

    // Settings form local state
    const [settingsForm, setSettingsForm] = useState({
        primary_model_id: '',
        fallback_model_id: '',
        max_triggers: 20,
        min_poll_interval_min: 5,
        webhook_rate_limit: 5,
        default_session_permission_mode: 'default' as SessionPermissionMode,
        smart_model_routing_enabled: false,
        execution_mode: 'standard' as 'standard' | 'coordinator' | 'coordinator_strict',
        security_zone: 'standard',
    });
    const [settingsSaving, setSettingsSaving] = useState(false);
    const [settingsSaved, setSettingsSaved] = useState(false);
    const [settingsError, setSettingsError] = useState('');
    const settingsInitRef = useRef(false);

    // Sync settings form from server data on load
    useEffect(() => {
        if (agent && !settingsInitRef.current) {
            setSettingsForm({
                primary_model_id: agent.primary_model_id || '',
                fallback_model_id: agent.fallback_model_id || '',
                max_triggers: (agent as any).max_triggers ?? 20,
                min_poll_interval_min: (agent as any).min_poll_interval_min ?? 5,
                webhook_rate_limit: (agent as any).webhook_rate_limit ?? 5,
                default_session_permission_mode: defaultSessionPermissionModeFromAgent(agent),
                smart_model_routing_enabled: !!(agent as any).smart_model_routing?.enabled,
                execution_mode: ((agent as any).execution_mode || 'standard') as 'standard' | 'coordinator' | 'coordinator_strict',
                security_zone: (agent as any).security_zone || 'standard',
            });
            settingsInitRef.current = true;
        }
    }, [agent]);

    // Welcome message editor state (must be at top level -- not inside IIFE)
    const [wmDraft, setWmDraft] = useState('');
    const [wmSaved, setWmSaved] = useState(false);
    useEffect(() => { setWmDraft((agent as any)?.welcome_message || ''); }, [(agent as any)?.welcome_message]);

    // Reset cached state when switching to a different agent
    const prevIdRef = useRef(id);
    useEffect(() => {
        if (id && id !== prevIdRef.current) {
            prevIdRef.current = id;
            settingsInitRef.current = false;
            setSettingsSaved(false);
            setSettingsError('');
            setWmDraft('');
            setWmSaved(false);
            setCreatedAgentId(null);
            // Invalidate all queries for the old agent to force fresh data
            queryClient.invalidateQueries({ queryKey: ['agent', id] });
            // Re-apply hash so refresh preserves the current tab
            navigate(buildAgentDetailTabNavigation(location.pathname, location.search, activeTab), { replace: true });
        }
    }, [id]);

    // Load chat history + connect websocket when chat tab is active
    const normalizeToolCallMessage = (msg: AgentChatMessage): AgentChatMessage => {
        if (msg.role !== 'tool_call' || !msg.toolName) {
            return msg;
        }
        const rawToolResult = msg.toolRawResult ?? msg.toolResult;
        if (!rawToolResult) {
            return msg;
        }
        const normalized = normalizeToolCallResult(msg.toolName, rawToolResult);
        return {
            ...msg,
            toolResult: normalized.displayResult,
            toolRawResult: normalized.raw,
            toolMeta: msg.sessionItem && msg.toolMeta?.kind === 'user_clarification' && normalized.toolMeta?.kind === 'user_clarification'
                ? { ...normalized.toolMeta, requestItemId: msg.toolMeta.requestItemId,
                    requestedByUserId: msg.toolMeta.requestedByUserId, answered: msg.toolMeta.answered,
                    answerText: msg.toolMeta.answerText }
                : normalized.toolMeta ?? msg.toolMeta ?? null,
        };
    };
    const parseChatMsg = (msg: AgentChatMessage): AgentChatMessage => {
        const runtimeEvent = normalizeRuntimeEventMessage(msg);
        if (runtimeEvent) return runtimeEvent;
        if (msg.role === 'tool_call') return normalizeToolCallMessage(msg);
        if (msg.role !== 'user') return msg;
        return parseUserAttachment(msg, id);
    };
    const { mergePendingForSession, appendOptimisticUserMessage, updateOptimisticUserMessage } = createPendingUserMessageActions(
        pendingUserMessagesRef, setChatMessagesAfterQueuedForSession, parseChatMsg,
    );

    useOperatorAuthorityCacheLifecycle({
        activeSession,
        agentId: id,
        normalizedOperatorReason,
        operatorAuthorityScope,
        queryClient,
        closeSessionSocket,
        resetActiveTransportState,
        sessionMessageStore,
        clearChatMessages: () => setChatMessagesAfterQueued(() => []),
        clearHistoryMessages: () => updateHistoryMsgs([]),
        refs: {
            activeOperatorAuthorityScope: activeOperatorAuthorityScopeRef,
            activeRunState: activeRunStateRef,
            activeSessionId: activeSessionIdRef,
            allSessionsAuthorityScope: allSessionsAuthorityScopeRef,
            currentAgentId: currentAgentIdRef,
            locallyTerminalSessionKeys: locallyTerminalSessionKeysRef,
            operatorRuntimeKeys: operatorRuntimeKeysRef,
            pendingUserMessages: pendingUserMessagesRef,
            runtimeActivityAt: runtimeActivityAtRef,
            sessionCompatibilityTimelines: sessionCompatibilityTimelinesRef,
            sessionEventFullHydrationKeys: sessionEventFullHydrationKeysRef,
            sessionEventStores: sessionEventStoresRef,
            sessionLoadSeq: sessionLoadSeqRef,
            sessionMsgAbort: sessionMsgAbortRef,
            sessionTranscriptLoad: sessionTranscriptLoadRef,
            sessionUiState: sessionUiStateRef,
            sessionVisibilityBoundaries: sessionVisibilityBoundariesRef,
            settingsInit: settingsInitRef,
            toolCallInvalidateAt: toolCallInvalidateAtRef,
            transcriptBackfillInFlight: transcriptBackfillInFlightRef,
            transcriptEvents: transcriptEventsRef,
            transcriptReplayState: transcriptReplayStateRef,
        },
        setters: {
            setActiveRunStateBySession,
            setActiveSession,
            setAgentExpired,
            setAllSessions,
            setAllSessionsLoading,
            setBranchLineage,
            setBranchLineageLoading,
            setChatMessagesSessionId,
            setHistoryMessagesSessionId,
            setIsStreaming,
            setIsWaiting,
            setSessionAccessError,
            setSessions,
            setTransportNotice,
        },
    });

    useEffect(() => dropUntouchedDraftText(draftTextRef, setChatInput, id), [id]);
    useEffect(() => {
        if (!newSessionDraftRequest || !id) return;
        if (consumedNewSessionDraftRequestRef.current === newSessionDraftRequest.requestId) return;
        consumedNewSessionDraftRequestRef.current = newSessionDraftRequest.requestId;
        void createNewSession();
        if (newSessionDraftRequest.draftText) { draftTextRef.current = { agentId: id, text: newSessionDraftRequest.draftText }; setChatInput(newSessionDraftRequest.draftText); } // 新同事 (v3 w8), after the switch above
        // The request id is the exact-once navigation authority. createNewSession deliberately consumes the current route
        // and clears its state. This effect must run after the Agent reset above and before the default Session selection
        // below so cross-Agent drafts remain active.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id, newSessionDraftRequest?.requestId]);

    useEffect(() => {
        if (!canLoadAgentScopedData || !token || activeTab !== 'chat') return;
        if (isOperatorOnly) {
            setSessions([]);
            return;
        }
        if (newSessionDraftTransitionPending || isDraftHumanChatSession(activeSession)) return;
        fetchMySessions(false, id).then((data: any) => {
            if (currentAgentIdRef.current !== id) return;
            setSessionsLoading(false);
            if (requestedSessionId) {
                const requested = data?.find((session: any) => String(session.id) === String(requestedSessionId));
                if (requested) {
                    selectSession(requested);
                    return;
                }
                if (activeSessionIdRef.current && String(activeSessionIdRef.current) === String(requestedSessionId)) {
                    return;
                }
                if (operatorSessionBrowserMode) return;
                selectSession({
                    id: requestedSessionId,
                    agent_id: id,
                    title: t('agent.chat.session', 'Session'),
                    source_channel: 'unknown',
                    listed_surface: 'chat',
                    read_only: true,
                    is_pending_session_lookup: true,
                });
                return;
            }
            const choice = data && !activeSessionIdRef.current ? defaultSessionChoice(data, currentUser?.id, !operatorSessionBrowserMode && (agent as any)?.agent_type !== 'local_agent' && agent?.action_capabilities?.can_use !== false && !agent?.is_expired) : null;
            if (choice === 'new') void createNewSession(); // B5 + v3 w9: nothing the member can write in opens a fresh one; never over one opened meanwhile (v3 w8)
            else if (choice) selectSession(choice);
        });
    }, [canLoadAgentScopedData, id, token, activeTab, requestedSessionId, operatorSessionBrowserMode, isOperatorOnly]);

    useEffect(() => {
        if (!canLoadAgentScopedData || activeTab !== 'chat' || (!operatorSessionBrowserMode && !scopedAdminSessionAccess) || !sessionListAuthorityKey) return;
        fetchAllSessions();
    }, [canLoadAgentScopedData, activeTab, operatorSessionBrowserMode, scopedAdminSessionAccess, sessionListAuthorityKey, id]);

    useEffect(() => {
        if (leftRouteSessionRef.current !== (requestedSessionId ?? null)) leftRouteSessionRef.current = null;
        if (!canLoadAgentScopedData || activeTab !== 'chat' || !requestedSessionId || !id || leftRouteSessionRef.current) return;
        const known = [...sessions, ...visibleAllSessions].find((session: any) => String(session.id) === String(requestedSessionId));
        if (operatorSessionBrowserMode && (!known || activeSession === known)) return;
        // In the scoped-admin lane a resolved placeholder must yield to the
        // verified inventory row once it arrives, so the real owner/actor
        // fields replace the provisional lookup shell.
        if (!operatorSessionBrowserMode && !scopedAdminSessionAccess && shouldPreserveActiveSessionForRequestedId(activeSession, requestedSessionId)) return;
        if (known && activeSession !== known) { selectSession(known); return; }
        if (known) return;
        if (activeSessionIdRef.current && String(activeSessionIdRef.current) === String(requestedSessionId)) return;
        selectSession({
            id: requestedSessionId,
            agent_id: id,
            title: t('agent.chat.session', 'Session'),
            source_channel: 'unknown',
            listed_surface: 'chat',
            read_only: true,
            is_pending_session_lookup: true,
        });
    }, [canLoadAgentScopedData, activeTab, requestedSessionId, id, activeSession, sessions, allSessions, operatorAuthorityScope, operatorSessionBrowserMode, scopedAdminSessionAccess]);

    transportCallbacksRef.current = {
        onBackfill: backfillSessionTranscript,
        onLiveTailReady: ({ key, sessionId, acceptedAfterSequence }) => {
            if (activeOperatorAuthorityScopeRef.current
                && activeOperatorAuthorityScopeRef.current !== operatorAuthorityScopeRef.current) return;
            sessionEventStoresRef.current[key] ??= createSessionEventStore(acceptedAfterSequence);
            transcriptReplayStateRef.current[key] ??= createEmptyTranscriptReplayState();
            if (activeSessionIdRef.current !== sessionId) return;
            const sequences = (transcriptEventsRef.current[key] || []).map(event => Number(event.sequence)).filter(sequence => sequence > 0);
            const hasEarlierHistory = sequences.length > 0 && Math.min(...sequences) > 1;
            setTransportNotice((current) => nextSessionBackfillNotice(current, t('agent.chat.sessionBackfillIncomplete', 'Earlier messages are still loading. Please wait.'), hasEarlierHistory && (Boolean(transcriptBackfillInFlightRef.current[key]) || sessionEventFullHydrationKeysRef.current.has(key))));
        },
        onDisconnected: ({ key, phase, isActiveRuntime }) => {
            if (activeOperatorAuthorityScopeRef.current
                && activeOperatorAuthorityScopeRef.current !== operatorAuthorityScopeRef.current) return;
            setSessionPhase(key, phase);
            if (isActiveRuntime) syncActivePhase(phase);
        },
        onMessage: (context) => {
            if (context.session?.operator_view && (
                !operatorAuthorityScopeRef.current
                || activeOperatorAuthorityScopeRef.current !== operatorAuthorityScopeRef.current
            )) {
                context.closeSessionSocket(context.key, true);
                return;
            }
            projectSessionSocketEvent(context, {
            applyTranscriptToSession,
            selectSession,
            fetchMySessions,
            denySessionRead,
            setSessionPhase,
            sessionPhaseOf,
            syncActivePhase,
            setActiveRunState,
            markActiveRunTerminal,
            activeRunIdOf: (key: SessionRuntimeKey) => activeRunStateRef.current[key]?.runId ? String(activeRunStateRef.current[key].runId) : null,
            invalidateSessionRuntimeQueries,
            reconcileSessionTranscript: (agentId, sessionId) => {
                const sess = String(activeSession?.id || '') === sessionId ? activeSession : { id: sessionId };
                reconcileTerminalTranscript(sess, agentId);
            },
            shouldInvalidateToolCall: (key) => {
                const now = Date.now();
                if (now - (toolCallInvalidateAtRef.current[key] || 0) < 2000) return false;
                toolCallInvalidateAtRef.current[key] = now;
                return true;
            },
            isTerminalTranscriptToolMessage,
            normalizeToolCallMessage,
            parseChatMsg,
            setChatMessagesSessionId,
            setTransportNotice,
            enqueueChatMessagesUpdate: enqueueChatMessagesUpdateForSession,
            setChatMessagesAfterQueued: setChatMessagesAfterQueuedForSession,
            setCreatedAgentId,
            setAgentExpired,
            invalidateQuery: (queryKey) => {
                void queryClient.invalidateQueries({ queryKey });
            },
            });
        },
    };

    useEffect(() => {
        if (!canLoadAgentScopedData || activeTab !== 'chat' || !id || !activeSession?.id || !activeOperatorSessionAuthorized || activeSession?.is_pending_session_lookup === true || sessionAccessError || isDraftHumanChatSession(activeSession)) {
            setBranchLineage([]);
            return;
        }
        fetchBranchLineage(id, String(activeSession.id));
    }, [canLoadAgentScopedData, activeTab, id, activeSession?.id, activeSession?.operator_view, activeOperatorSessionAuthorized, activeSession?.is_pending_session_lookup, sessionAccessError, operatorAuthorityScope]);

    // Smart scroll: only auto-scroll if user is at the bottom
    const isFirstLoad = useRef(true);
    const [showScrollBtn, setShowScrollBtn] = useState(false);
    // Read-only history scroll-to-bottom
    const historyContainerRef = useRef<HTMLDivElement>(null);
    const [showHistoryScrollBtn, setShowHistoryScrollBtn] = useState(false);
    const handleHistoryScroll = () => {
        const el = historyContainerRef.current;
        if (!el) return;
        const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
        setShowHistoryScrollBtn(distFromBottom > 200);
    };
    const scrollHistoryToBottom = () => {
        const el = historyContainerRef.current;
        if (el) el.scrollTop = el.scrollHeight;
        setShowHistoryScrollBtn(false);
    };
    // Auto-show button when history messages overflow the container
    useEffect(() => {
        const el = historyContainerRef.current;
        if (!el) return;
        // Use a small timeout to let the DOM render the messages first
        const timer = setTimeout(() => {
            const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
            setShowHistoryScrollBtn(distFromBottom > 200);
        }, 100);
        return () => clearTimeout(timer);
    }, [historyMsgs, activeSession?.id]);

    const handleChatScroll = () => {
        const el = chatContainerRef.current;
        if (!el) return;
        const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
        isNearBottom.current = distFromBottom < 5;
        setShowScrollBtn(distFromBottom > 200);
    };
    const scrollToBottom = () => {
        chatEndRef.current?.scrollIntoView({ behavior: 'instant' as ScrollBehavior });
        setShowScrollBtn(false);
    };
    useEffect(() => {
        if (!projectionTailScrollNonce) return;
        const frame = window.requestAnimationFrame(() => {
            chatEndRef.current?.scrollIntoView({ behavior: 'instant' as ScrollBehavior, block: 'end' });
            isNearBottom.current = true;
            setShowScrollBtn(false);
            window.setTimeout(() => chatInputRef.current?.focus(), 0);
        });
        return () => window.cancelAnimationFrame(frame);
    }, [projectionTailScrollNonce]);
    useEffect(() => {
        if (!chatEndRef.current) return;
        if (isFirstLoad.current && chatMessages.length > 0) {
            // First load: instant jump to bottom, no animation
            chatEndRef.current.scrollIntoView({ behavior: 'instant' as ScrollBehavior });
            isFirstLoad.current = false;
            // Auto-focus the input
            setTimeout(() => chatInputRef.current?.focus(), 100);
            return;
        }
        if (isNearBottom.current) {
            chatEndRef.current.scrollIntoView({ behavior: 'instant' as ScrollBehavior });
        }
    }, [chatMessages]);

    // Auto-focus input when switching sessions
    useEffect(() => {
        if (activeSession && activeTab === 'chat') {
            setTimeout(() => chatInputRef.current?.focus(), 150);
        }
    }, [activeSession?.id, activeTab]);

    const sessionInputRefusalMessage = (input: SessionHumanInputReceipt) => input.dispatch?.reason_code === 'terminal_boundary_dead_letter'
        ? t('agent.chat.previousRunUnfinished', 'The previous task did not end normally. This conversation cannot continue. Please start a new conversation and try again.')
        : String(input.dispatch?.message || '') || (input.admission_state === 'cancelled'
        ? t('agent.chat.sendCancelled', 'Not sent: sending was cancelled.')
        : input.admission_state === 'needs_reconciliation'
            ? t('agent.chat.sendUnconfirmed', 'Could not confirm whether this message was saved.')
            : t('agent.chat.sendRefused', 'Not sent: this message could not be accepted.'));

    const sendChatMsg = async (options?: SessionMessageOptions, retryMessageId?: string, retrySession?: ChatSession) => {
        let sendSession = retrySession || activeSession;
        if (!id || !sendSession?.id) return;
        if (compactingSessionsRef.current.has(buildSessionRuntimeKey(id, String(sendSession.id)))) return false;
        if (options?.expectedSessionId && String(sendSession.id) !== options.expectedSessionId) return false;
        const expectedSubject = `${readinessScopeKey}:${currentUser?.role || ''}`;
        const stillOriginalSubject = () => {
            const subject = useAuthStore.getState().user;
            return `${localStorage.getItem('current_tenant_id') || subject?.tenant_id || ''}:${subject?.id || ''}:${subject?.role || ''}` === expectedSubject;
        };
        if (options?.parts?.length && !stillOriginalSubject()) return false;
        if (!chatInput.trim() && attachedFiles.length === 0) return;
        const goalObjective = chatInput.trim();
        const { userMsg, contentForLLM, attachmentPayload, fileName, inputAttachments } = formatComposerAttachments(goalObjective, attachedFiles, supportsVision);

        if (attachedFiles.length === 0 && !goalModeRequested) {
            let parsedSlashCommand: ReturnType<typeof parseSlashCommandInput> = null;
            try {
                parsedSlashCommand = parseSlashCommandInput(userMsg);
            } catch (err) {
                setChatMessagesSessionId(String(sendSession.id));
                setChatMessagesAfterQueued(prev => [
                    ...prev,
                    parseChatMsg({ role: 'user', content: userMsg, timestamp: new Date().toISOString() }),
                    parseChatMsg({
                        role: 'event',
                        content: err instanceof Error ? err.message : t('agent.chat.commands.invalid', 'Invalid slash command.'),
                        eventType: 'runtime_action_failed', eventStatus: 'command_invalid',
                    }),
                ]);
                return;
            }

            if (parsedSlashCommand) {
                let commandSession: any;
                try {
                    commandSession = await ensureDurableActiveSession();
                } catch (err: any) {
                    const msg = err?.message || t('agent.chat.sessionCreateFailed', 'Failed to create session');
                    setChatMessagesSessionId(String(sendSession.id));
                    setChatMessagesAfterQueued(prev => [...prev, parseChatMsg({ role: 'event', content: msg, eventType: 'runtime_action_failed', eventStatus: 'session_create_failed' })]);
                    return;
                }
                if (!commandSession?.id) return;
                const commandSessionId = String(commandSession.id);
                const activeRuntimeKey = buildSessionRuntimeKey(id, commandSessionId);
                if (compactingSessionsRef.current.has(activeRuntimeKey)) return false;
                if (!activeRunStateRef.current[activeRuntimeKey]?.runId) {
                    syncActivePhase('queued');
                    setSessionPhase(activeRuntimeKey, 'queued');
                }
                setTransportNotice(null);
                setChatMessagesSessionId(commandSessionId);
                const commandMessageId = `session-command:${globalThis.crypto.randomUUID()}`;
                setChatMessagesAfterQueued(prev => [...prev, parseChatMsg({
                    role: 'user',
                    id: commandMessageId,
                    content: userMsg,
                    timestamp: new Date().toISOString(),
                })]);

                const isCompact = parsedSlashCommand.name === 'compact';
                if (isCompact) {
                    compactingSessionsRef.current.add(activeRuntimeKey);
                    setCompactingSessions(new Set(compactingSessionsRef.current));
                    setChatInput('');
                }
                let commandFailed = false;
                let commandStartedRun = false;
                try {
                    const response = await ccParityApi.executeCommand(id, parsedSlashCommand.name, {
                        arguments: parsedSlashCommand.args,
                        session_id: commandSessionId,
                    });
                    const actionResult = commandResultRecord(response);
                    if (isCompact && (response.ok === false || actionResult?.ok === false)) {
                        throw new Error('Compaction unavailable');
                    }
                    if (isCompact) {
                        await handleSessionCommandUiAction(response, commandSessionId);
                        // Local command outcomes are ephemeral: a transcript reload replaces them.
                        setChatMessagesAfterQueuedForSession(commandSessionId, prev => [
                            ...prev.filter(message => message.id !== commandMessageId),
                            parseChatMsg({ role: 'assistant', content: t('agent.chat.commands.compactSucceeded', 'Context compacted.') }),
                        ]);
                        return;
                    }
                    if (getSessionCommandUiAction(response)) {
                        await handleSessionCommandUiAction(response, commandSessionId);
                        setChatInput('');
                        setChatMessagesAfterQueuedForSession(
                            commandSessionId,
                            prev => prev.filter(message => message.id !== commandMessageId),
                        );
                        return;
                    }
                    if (actionResult?.action === 'chat_prompt') {
                        const content = typeof actionResult.content === 'string' ? actionResult.content : userMsg;
                        const displayContent = typeof actionResult.display_content === 'string' ? actionResult.display_content : userMsg;
                        const run = await chatApi.startSessionRun(id, commandSessionId, {
                            content,
                            display_content: displayContent,
                            plan_mode_requested: actionResult.plan_mode_requested === true,
                            permission_mode: sessionPermissionMode,
                        });
                        setChatInput('');
                        commandStartedRun = true;
                        setPlanModeRequested(false);
                        applySubmittedRun(activeRuntimeKey, run);
                        invalidateSessionRuntimeQueries(id, commandSessionId);
                        return;
                    }
                    setChatInput('');
                    if (actionResult?.action === 'open_tab') {
                        const tab = typeof actionResult.tab === 'string' ? actionResult.tab : '';
                        if (tab) selectDetailTab(tab);
                        setChatMessagesAfterQueued(prev => [...prev, parseChatMsg({
                            role: 'assistant',
                            content: typeof actionResult.message === 'string' ? actionResult.message : formatSlashCommandResult(response),
                        })]);
                        invalidateSessionRuntimeQueries(id, commandSessionId);
                        return;
                    }
                    setChatMessagesAfterQueued(prev => [...prev, parseChatMsg({
                        role: 'assistant',
                        content: formatSlashCommandResult(response),
                    })]);
                    invalidateSessionRuntimeQueries(id, commandSessionId);
                } catch (err: any) {
                    commandFailed = true;
                    const msg = isCompact
                        ? err instanceof ApiError && err.status === 0
                            ? t('common.networkFailed', 'Network connection failed. Check your connection and try again.')
                            : err instanceof ApiError && err.status >= 500
                                ? t('common.serviceUnavailable', 'The service is not responding. Please try again later.')
                                : t('common.requestFailed', 'The operation could not be completed. Please try again.')
                        : err?.message || t('agent.chat.commands.failed', 'Failed to run command');
                    setChatMessagesAfterQueuedForSession(commandSessionId, prev => [...prev, parseChatMsg({ role: 'event', content: msg, eventType: 'runtime_action_failed', eventStatus: 'command_failed' })]);
                } finally {
                    if (isCompact) {
                        compactingSessionsRef.current.delete(activeRuntimeKey);
                        setCompactingSessions(new Set(compactingSessionsRef.current));
                    }
                    if (!commandStartedRun) {
                        const phase = isCompact && commandFailed ? 'failed' : 'idle';
                        if (activeSessionIdRef.current === commandSessionId) syncActivePhase(phase);
                        setSessionPhase(activeRuntimeKey, phase);
                    }
                }
                return;
            }
        }
        if (!goalModeRequested && composerSendInFlight.current) return false;
        if (!goalModeRequested) composerSendInFlight.current = true;
        let acceptedInputId = options?.inputId || globalThis.crypto.randomUUID();
        let sendSessionId = String(sendSession.id);
        let sendKey = buildSessionRuntimeKey(id, sendSessionId);
        let refused = false;
        let retryable = true;
        let queued = false;
        const updateSend = (patch: Partial<AgentChatMessage>) => updateOptimisticUserMessage(sendKey, sendSessionId, acceptedInputId, patch);
        const clearedDraft = { text: '', files: [] as typeof attachedFiles };
        if (composerDraftRef.current.text === chatInput && composerDraftRef.current.files === attachedFiles) {
            composerDraftRef.current = clearedDraft;
            setChatInput('');
            setAttachedFiles(clearedDraft.files);
        }
        if (!goalModeRequested) {
            if (!activeRunStateRef.current[sendKey]?.runId) setTransportNotice(null);
            if (retryMessageId) {
                pendingUserMessagesRef.current[sendKey] = (pendingUserMessagesRef.current[sendKey] || []).filter(item => item.message.id !== retryMessageId);
                setChatMessagesAfterQueuedForSession(sendSessionId, prev => prev.filter(message => message.id !== retryMessageId));
            }
            setChatMessagesSessionId(sendSessionId);
            appendOptimisticUserMessage(sendKey, sendSessionId, {
                role: 'user', id: acceptedInputId, content: userMsg, inputAttachments, fileName: inputAttachments.length ? undefined : fileName,
                imageUrl: attachedFiles.length === 1 ? attachedFiles[0].imageUrl : undefined,
                timestamp: new Date().toISOString(), sendState: 'sending',
            });
        }
        try {
            let started: { session: ChatSession; run: SessionStartResponse } | null;
            if (goalModeRequested) {
                const goalSession = await ensureDurableActiveSession();
                if (!goalSession?.id) return;
                sendSessionId = String(goalSession.id);
                sendKey = buildSessionRuntimeKey(id, sendSessionId);
                const goalFingerprint = JSON.stringify([
                    String(goalSession.id),
                    contentForLLM,
                    userMsg,
                    attachmentPayload.map((attachment) => [attachment.name, attachment.path]),
                    options?.parts || [],
                ]);
                const previousGoalRequest = goalStartRequestRef.current;
                const goalRequestId = options?.inputId || (previousGoalRequest?.fingerprint === goalFingerprint
                    ? previousGoalRequest.requestId
                    : globalThis.crypto.randomUUID());
                goalStartRequestRef.current = { fingerprint: goalFingerprint, requestId: goalRequestId };
                const goal = await ccParityApi.startGoal(id, String(goalSession.id), {
                    request_id: goalRequestId,
                    objective: goalObjective || (fileName ? `Analyze ${fileName}` : contentForLLM.slice(0, 160)),
                    content: contentForLLM,
                    display_content: userMsg,
                    file_name: fileName,
                    attachments: attachmentPayload,
                    parts: options?.parts || [],
                    start_immediately: true,
                });
                const run = goal.run as SessionRun | null | undefined;
                if (!run?.run_id) throw new Error(t('agent.chat.goalStartFailed', 'The goal was created but its first turn did not start.'));
                acceptedInputId = goal.input?.input_id || goalRequestId;
                started = { session: goalSession as ChatSession, run };
            } else {
                const input = {
                    content: contentForLLM,
                    display_content: userMsg,
                    file_name: fileName,
                    attachments: attachmentPayload,
                    parts: options?.parts || [],
                    plan_mode_requested: planModeRequested,
                    permission_mode: sessionPermissionMode,
                    input_id: acceptedInputId,
                    idempotency_key: `session-input:${acceptedInputId}`,
                };
                started = retrySession
                    ? { session: retrySession, run: await chatApi.startSessionRun(id, String(retrySession.id), input) }
                    : await startRunForActiveSession(input);
            }
            if (!started?.session?.id) return;
            sendSession = started.session;
            sendSessionId = String(started.session.id);
            sendKey = buildSessionRuntimeKey(id, sendSessionId);
            if (!goalModeRequested && 'admission_state' in started.run) {
                const issue = submittedSessionInputIssue(started.run);
                refused = issue === 'refused';
                queued = issue === 'queued';
                retryable = started.run.dispatch?.retryable !== false;
                if (refused) throw new Error(sessionInputRefusalMessage(started.run));
            }
            updateSend({ sendState: queued ? 'queued' : undefined, sendError: undefined, retrySend: undefined });
            if (activeSessionIdRef.current !== sendSessionId || !stillOriginalSubject()) return true;
            const runSessionId = String(started.session.id);
            const activeRuntimeKey = buildSessionRuntimeKey(id, runSessionId);
            setTransportNotice(null);
            setChatMessagesSessionId(runSessionId);
            if (goalModeRequested) appendOptimisticUserMessage(activeRuntimeKey, runSessionId, {
                role: 'user',
                id: acceptedInputId,
                content: userMsg,
                inputAttachments, fileName: inputAttachments.length ? undefined : fileName,
                imageUrl: attachedFiles.length === 1 ? attachedFiles[0].imageUrl : undefined,
                timestamp: new Date().toISOString(),
            });
            setPlanModeRequested(false);
            setGoalModeRequested(false);
            applySubmittedRun(activeRuntimeKey, started.run);
            invalidateSessionRuntimeQueries(id, runSessionId);
            return true;
        } catch (err: any) {
            if (activeSessionIdRef.current === sendSessionId && stillOriginalSubject() && composerDraftRef.current === clearedDraft) {
                composerDraftRef.current = { text: chatInput, files: attachedFiles };
                setChatInput(chatInput);
                setAttachedFiles(attachedFiles);
            }
            const msg = err?.message || t('agent.chat.runStartFailed', 'Failed to start run');
            if (goalModeRequested) {
                setChatMessagesAfterQueuedForSession(sendSessionId, prev => [...prev, parseChatMsg({ role: 'event', content: msg, eventType: 'runtime_action_failed', eventStatus: 'run_start_failed' })]);
            } else {
                // An uncertain refusal can rarely duplicate; re-read the thread before retry in a future upgrade.
                updateSend({ sendState: 'failed', sendError: refused ? msg : t('agent.chat.sendFailed', 'Message not sent. Try again.'),
                    retrySend: retryable ? () => { if (activeSessionIdRef.current === sendSessionId && stillOriginalSubject()) void sendChatMsg({ ...options, inputId: refused ? globalThis.crypto.randomUUID() : acceptedInputId }, acceptedInputId, isDraftHumanChatSession(sendSession) ? undefined : sendSession); } : undefined });
            }
            return false;
        } finally {
            if (!goalModeRequested) composerSendInFlight.current = false;
        }
    };

    // Sends an explicit text message (not from the composer). Used by inline
    // chat cards (e.g. the ask_user_question clarification card) to post the
    // user's answer so the agent's blocked turn resumes. Reuses the same
    // startSessionRun path as sendChatMsg — if a run is active, the backend
    // queues it as a mid-run user message. When `planMode` is true the message carries
    // plan_mode_requested=true so the existing Plan Mode entry path activates
    // Plan Mode (used by the plan-mode-request approval card).
    const sendChatMessageText = async (text: string, options?: SessionMessageOptions, retryInputId?: string) => {
        const userMsg = text.trim();
        const expectedSessionId = options?.expectedSessionId;
        let runSessionId = expectedSessionId || String(activeSession?.id || '');
        const currentSubject = () => {
            const subject = useAuthStore.getState().user;
            return `${localStorage.getItem('current_tenant_id') || subject?.tenant_id || ''}:${subject?.id || ''}:${subject?.role || ''}`;
        };
        const originalSubject = `${readinessScopeKey}:${currentUser?.role || ''}`;
        const stillOriginalWork = () => activeSessionIdRef.current === runSessionId && currentSubject() === originalSubject;
        if (!id || !activeSession?.id || !userMsg || expectedSessionId && (
            String(activeSession.id) !== expectedSessionId || isDraftHumanChatSession(activeSession) || !stillOriginalWork()
        )) {
            if (expectedSessionId) throw new Error(t('agent.chat.artifacts.originalWorkUnavailable', 'The original work or account changed. Reopen the file in the current work.'));
            return;
        }
        if (compactingSessionsRef.current.has(buildSessionRuntimeKey(id, String(activeSession.id)))) {
            throw new Error(t('agent.chat.commands.compactInProgress', 'Context is being compacted. Continue when it finishes.'));
        }
        const acceptedInputId = options?.inputId || retryInputId || globalThis.crypto.randomUUID();
        const displayContent = options?.displayContent || userMsg;
        let activeRuntimeKey = buildSessionRuntimeKey(id, runSessionId);
        let refused = false;
        let retryable = true;
        setChatMessagesSessionId(runSessionId);
        appendOptimisticUserMessage(activeRuntimeKey, runSessionId, {
            role: 'user', id: acceptedInputId, content: displayContent,
            timestamp: new Date().toISOString(), sendState: 'sending',
        });
        try {
            const input = {
                content: userMsg,
                display_content: displayContent, parts: options?.parts || [],
                ...(options?.planMode ? { plan_mode_requested: true } : {}),
                permission_mode: sessionPermissionMode,
                input_id: acceptedInputId,
                idempotency_key: `session-input:${acceptedInputId}`,
            };
            const started = expectedSessionId
                ? { session: activeSession, run: await chatApi.startSessionRun(id, expectedSessionId, input) }
                : await startRunForActiveSession(input);
            if (!started?.session?.id) return;
            runSessionId = String(started.session.id);
            activeRuntimeKey = buildSessionRuntimeKey(id, runSessionId);
            const issue = 'admission_state' in started.run ? submittedSessionInputIssue(started.run) : null;
            if (issue === 'refused' && 'admission_state' in started.run) {
                refused = true;
                retryable = started.run.dispatch?.retryable !== false;
                throw new Error(sessionInputRefusalMessage(started.run));
            }
            updateOptimisticUserMessage(activeRuntimeKey, runSessionId, acceptedInputId, { sendState: issue === 'queued' ? 'queued' : undefined, sendError: undefined, retrySend: undefined });
            if (!stillOriginalWork()) return;
            setTransportNotice(null);
            setChatMessagesSessionId(runSessionId);
            applySubmittedRun(activeRuntimeKey, started.run);
            invalidateSessionRuntimeQueries(id, runSessionId);
        } catch (err: any) {
            const unconfirmed = !refused && !(err instanceof ApiError && err.status >= 400
                && err.status < 500 && err.status !== 408);
            const msg = unconfirmed ? t('agent.chat.sendUnconfirmed', 'Could not confirm whether this message was saved.')
                : err?.message || t('agent.chat.runStartFailed', 'Failed to start run');
            updateOptimisticUserMessage(activeRuntimeKey, runSessionId, acceptedInputId, {
                sendState: 'failed', sendError: msg,
                retrySend: retryable && !refused && options?.planMode !== undefined ? () => { if (stillOriginalWork()) void sendChatMessageText(text, { ...options, expectedSessionId: runSessionId }, acceptedInputId).catch(() => undefined); } : undefined,
            });
            if (!stillOriginalWork()) throw err;
            setChatMessagesSessionId(runSessionId);
            if (!retryInputId) setChatMessagesAfterQueuedForSession(runSessionId, prev => [...prev, parseChatMsg({ role: 'event', content: msg,
                eventType: unconfirmed ? 'runtime_action_unconfirmed' : 'runtime_action_failed',
                eventStatus: unconfirmed ? 'input_outcome_unknown' : 'run_start_failed' })]);
            throw err;
        }
    };

    const questionAnswerRequests = useRef(new Map<string, { text: string; inputId: string }>());
    const answerSessionQuestion = async (itemId: string, text: string) => {
        if (!id || !activeSession?.id) throw new Error('Original work is unavailable');
        const agentId = id;
        const sessionId = String(activeSession.id);
        const key = `${agentId}:${sessionId}:${itemId}`;
        const previous = questionAnswerRequests.current.get(key);
        const attempt = previous?.text === text ? previous : { text, inputId: globalThis.crypto.randomUUID() };
        questionAnswerRequests.current.set(key, attempt);
        const runtimeKey = buildSessionRuntimeKey(agentId, sessionId);
        appendOptimisticUserMessage(runtimeKey, sessionId, { role: 'user', id: attempt.inputId, content: text,
            timestamp: new Date().toISOString(), sendState: 'sending' });
        try {
            const response = await chatApi.answerQuestion(agentId, sessionId, itemId, text, attempt.inputId);
            invalidateSessionRuntimeQueries(agentId, sessionId);
            if (response.admission_state !== 'admitted' || ['rejected', 'needs_reconciliation', 'cancelled'].includes(response.status)) {
                throw new Error(response.reason_code || response.dispatch?.reason_code || t('agent.clarification.notApplied', 'The answer is stored but could not be applied. Retry or review this work.'));
            }
            updateOptimisticUserMessage(runtimeKey, sessionId, attempt.inputId, { sendState: undefined, sendError: undefined });
            if (activeSessionIdRef.current === sessionId) await selectSession(activeSession);
            return response;
        } catch (err) {
            updateOptimisticUserMessage(runtimeKey, sessionId, attempt.inputId, {
                sendState: 'failed', sendError: t('agent.chat.sendFailed', 'Message not sent. Try again.'),
            });
            throw err;
        }
    };

    const resolveSessionPermission = async (
        request: SessionPermissionRequest,
        action: 'allow_once' | 'allow_session' | 'deny',
    ) => {
        if (!id || !activeSession?.id || !request.permission_request_id) return;
        const sessionId = String(activeSession.id);
        try {
            const response = await chatApi.resolveSessionPermission(id, sessionId, request.permission_request_id, {
                action,
            });
            invalidateSessionRuntimeQueries(id, sessionId);
            if (activeSessionIdRef.current === sessionId) await selectSession(activeSession);
            if (response.status === 'needs_reconciliation') {
                throw new Error(t('agent.chat.permission.reconcileRequired', 'The tool outcome needs review before this work can continue.'));
            }
            return response;
        } catch (err: any) {
            const msg = err?.message || t('agent.chat.permission.resolveFailed', 'Failed to resolve permission request');
            showToast(msg, 'error');
            throw err;
        }
    };

    const handleBranchMessage = async (message: AgentChatMessage, mode: ConversationBranchMode, branchContent = '') => {
        const anchorEventId = message.transcriptEventId;
        if (!id || !activeSession?.id || !anchorEventId) return;
        const sessionId = String(activeSession.id);
        const content = branchContent.trim();
        const displayContent = content;
        if ((mode === 'edit' || mode === 'insert_before' || mode === 'insert_after' || mode === 'reply') && !content) return;

        try {
            const response = await chatApi.branchSession(id, sessionId, {
                mode,
                anchor_event_id: String(anchorEventId),
                content,
                display_content: displayContent,
                start_run: !['fork', 'branch'].includes(mode),
                permission_mode: sessionPermissionMode,
            });
            const branchSession = response.session;
            setSessions(prev => {
                if (prev.some((session: any) => String(session.id) === String(branchSession.id))) return prev;
                return [branchSession, ...prev];
            });
            setAllSessions(prev => {
                if (prev.some((session: any) => String(session.id) === String(branchSession.id))) return prev;
                return [branchSession, ...prev];
            });
            await selectSession(branchSession);
            ensureSessionWorkbenchRoute(String(branchSession.id));
            const draftContent = branchDraftContent(response, message.content || '');
            if (draftContent) setChatInput(draftContent);
            if (response.run?.run_id) {
                const branchKey = buildSessionRuntimeKey(id, String(branchSession.id));
                setActiveRunState(branchKey, sessionRunStateFromPayload(response.run));
                invalidateSessionRuntimeQueries(id, String(branchSession.id));
            }
            await fetchBranchLineage(id, String(branchSession.id));
        } catch (err: any) {
            const msg = err?.message || t('agent.chat.branch.failed', 'Failed to create branch');
            showToast(msg, 'error');
        }
    };

    // Expandable activity log
    const [expandedLogId, setExpandedLogId] = useState<string | null>(null);
    const [logFilter, setLogFilter] = useState<string>('user'); // 'user' | 'backend' | 'heartbeat' | 'schedule' | 'messages'

    const { data: metrics } = useQuery({
        queryKey: ['metrics', id],
        queryFn: () => agentApi.getMetrics(id!).catch(() => null),
        enabled: canLoadAgentScopedData && activeTab === 'status',
        retry: false,
    });

    const { data: llmModels = [] } = useQuery({
        queryKey: ['llm-models'],
        queryFn: () => enterpriseApi.llmModels(),
        enabled: activeTab === 'settings' || activeTab === 'status' || activeTab === 'chat',
    });

    const { data: activeSessionRun, dataUpdatedAt: activeSessionRunObservedAt } = useQuery({
        queryKey: ['chat-active-run', id, activeSession?.id, activeSession?.operator_view ? normalizedOperatorReason : 'owner'],
        queryFn: () => chatApi.getActiveSessionRun(
            id!,
            String(activeSession!.id),
            operatorSessionRequestOptions(Boolean(activeSession?.operator_view), normalizedOperatorReason),
        ),
        enabled: canLoadAgentScopedData && activeTab === 'chat' && !!activeSession?.id && !!activeSession && isWritableSession(activeSession) && !isDraftHumanChatSession(activeSession),
        refetchInterval: (query) => activeRunPollInterval(
            query.state.data as SessionRun | null | undefined,
            hasLocalSessionRuntimeState(activeRunStateRef.current, sessionUiStateRef.current, id && activeSession?.id ? buildSessionRuntimeKey(id, String(activeSession.id)) : ''),
        ),
    });
    useSidebarConversationRefresh(queryClient, currentUser?.id, activeSession, activeSessionRun, activePhase);

    const observedColleagueHandoff = React.useMemo(() => {
        if (!activeSessionRun || chatMessagesSessionId !== String(activeSession?.id)) return false;
        const messages = chatMessages.filter(message => isSameSessionRunId(agentChatMessageRunId(message), activeSessionRun.run_id));
        const parentEnded = messages.some(message => {
            const item = message.sessionItem;
            return (item?.kind === 'run' && item.lifecycle === 'completed')
                || (item?.kind === 'runtime_failure' && item.payload.failure_code === 'identical_running_task_read')
                || (item?.kind === 'assistant_final' && item.lifecycle === 'completed' && item.payload.legacy === true);
        });
        return parentEnded && buildRunTimelineFromMessages(messages).steps.some(stepDelegationStillInProgress);
    }, [activeSessionRun?.run_id, chatMessages, chatMessagesSessionId, activeSession?.id]);

    const { data: persistedRuntimeSummary, error: persistedRuntimeSummaryError } = useQuery({
        queryKey: ['chat-runtime-summary', id, activeSession?.id, activeSession?.operator_view ? normalizedOperatorReason : 'owner'],
        queryFn: () => chatApi.getRuntimeSummary(String(activeSession!.id), operatorSessionRequestOptions(Boolean(activeSession?.operator_view), normalizedOperatorReason)),
        enabled: canLoadAgentScopedData && activeTab === 'chat' && !!activeSession?.id && activeOperatorSessionAuthorized && !isTranscriptOnlySession(activeSession, currentUser?.id) && (!activeSession?.operator_view || Boolean(canOperatorInspect && normalizedOperatorReason)) && activeSession?.is_pending_session_lookup !== true && !sessionAccessError && !isDraftHumanChatSession(activeSession),
        refetchInterval: !observedColleagueHandoff && activeTab === 'chat' && activeSession?.id && activeSession?.is_pending_session_lookup !== true && !sessionAccessError && !isDraftHumanChatSession(activeSession) ? 10000 : false,
    });
    useEffect(() => {
        if (activeSession?.operator_view !== true) return;
        denyOperatorAuthority(persistedRuntimeSummaryError);
    }, [activeSession?.operator_view, denyOperatorAuthority, persistedRuntimeSummaryError]);


    useEffect(() => {
        if (!id || !activeSession?.id || !isWritableSession(activeSession)) return;
        const key = buildSessionRuntimeKey(id, String(activeSession.id));
        if (compactingSessions.has(key)) return;
        if (activeSessionRun && isUnfinishedSessionRun(activeSessionRun)) {
            if (shouldIgnoreObservedActiveRun({
                key,
                run: sessionRunStateFromPayload(activeSessionRun),
                terminalRunIds: locallyTerminalRunIdsRef.current,
                terminalSessionKeys: locallyTerminalSessionKeysRef.current,
            })) {
                if (!observedColleagueHandoff) invalidateSessionRuntimeQueries(id, String(activeSession.id), false);
                return;
            }
            const observedUiState = observeActiveRunState(key, sessionRunStateFromPayload(activeSessionRun));
            setActivePhase(observedUiState.phase);
            setIsWaiting(observedUiState.isWaiting);
            setIsStreaming(observedUiState.isStreaming);
            return;
        }
        const staleRuntimeState = hasLocalSessionRuntimeState(activeRunStateRef.current, sessionUiStateRef.current, key);
        if (shouldReconcileTranscriptOnActiveRunAbsence({
            observedActiveRun: activeSessionRun,
            hasLocalActiveRuntime: staleRuntimeState,
        }) || (activeSessionRun === null && terminalTranscriptPendingKeys.has(key))) {
            // The authoritative active-run read observed the turn's terminal state
            // while live frames may have been lost; the UI grace below must not
            // defer projection truth. Reconcile the durable transcript now.
            reconcileTerminalTranscript(activeSession, id);
        }
        if (shouldClearStaleRuntimeState({
            hasStaleRuntimeState: staleRuntimeState,
            lastRuntimeActivityAt: runtimeActivityAtRef.current[key],
            now: Date.now(),
            graceMs: ACTIVE_RUN_ABSENCE_GRACE_MS,
        })) {
            setActiveRunState(key, null);
            syncActivePhase('idle');
            invalidateSessionRuntimeQueries(id, String(activeSession.id), false);
            selectSession(activeSession);
            fetchMySessions(true, id);
        }
    }, [activeSessionRun, activeSessionRunObservedAt, observedColleagueHandoff, activeSession?.id, id, compactingSessions]);

    const supportsVision = !!agent?.primary_model_id && llmModels.some(
        (m: any) => m.id === agent.primary_model_id && m.supports_vision
    );

    const activeTimelineMessages = activeSession && (isWritableSession(activeSession) || liveDelegationSession) ? chatMessages : historyMsgs;
    const currentActiveRunState = id && activeSession?.id
        ? activeRunStateBySession[buildSessionRuntimeKey(id, String(activeSession.id))] || null
        : null;

    const compactInProgress = Boolean(id && activeSession?.id
        && compactingSessions.has(buildSessionRuntimeKey(id, String(activeSession.id))));

    const runtimeSummary: ChatRuntimeSummary | null = React.useMemo(() => {
        if (!activeSession) return null;
        const activeModel = llmModels.find((model: any) => model.id === agent?.primary_model_id);
        return buildRuntimeSummary({
            persistedSummary: persistedRuntimeSummary,
            activeModel,
            agentPrimaryModelId: agent?.primary_model_id,
            agentContextWindowSize: agent?.context_window_size,
            messages: activeTimelineMessages,
            connected: (isWritableSession(activeSession) || liveDelegationSession) ? wsConnected : false,
        });
    }, [activeSession, activeTimelineMessages, agent?.context_window_size, agent?.primary_model_id, llmModels, persistedRuntimeSummary, wsConnected]);

    const { data: permData } = useQuery({
        queryKey: ['agent-permissions', id],
        queryFn: () => agentApi.getPermissions(id!),
        enabled: canLoadAgentScopedData && activeTab === 'chat' && !isOperatorOnly,
    });
    const { routedSessionCommand, control: routedSessionCommandControl } = useReloadableSessionCommandPanel({
        agentId: id, routeSessionId,
        activeSessionId: activeSession?.id ? String(activeSession.id) : null, search: location.search,
    });
    const handleTogglePlanMode = React.useCallback(() => {
        setPlanModeRequested((value) => !value);
        setGoalModeRequested(false);
    }, []);
    const handleToggleGoalMode = React.useCallback(() => {
        setGoalModeRequested((value) => !value);
        setPlanModeRequested(false);
    }, []);
    const handleDismissSessionCommandControl = React.useCallback(() => {
        setSessionCommandControl(null);
        if (!routedSessionCommand) return;
        navigate(buildSessionCommandPanelNavigation(location.pathname, location.search, null), { replace: true });
    }, [location.pathname, location.search, navigate, routedSessionCommand]);
    const { remove: handleRemoveAttachedFile, removing: removingOriginalDraft } = useOriginalDraftRemoval({
        files: attachedFiles, setFiles: setAttachedFiles, identity: `${readinessScopeKey}:${id || ''}`,
        onError: () => showToast(t('agent.upload.removeFailed'), 'error'),
    });
    const handleAbortGeneration = React.useCallback(async () => {
        if (!id || !activeSession?.id) return;
        const sessionId = String(activeSession.id);
        const activeRuntimeKey = buildSessionRuntimeKey(id, sessionId);
        const activeRun = activeRunStateRef.current[activeRuntimeKey];
        let targetRunId: string | undefined = activeRun?.runId;
        const stillCurrent = () => currentAgentIdRef.current === id && activeSessionIdRef.current === sessionId
            && (activeRun?.runId || activeRunStateRef.current[activeRuntimeKey]?.runId
                ? normalizeSessionRunId(activeRunStateRef.current[activeRuntimeKey]?.runId) === normalizeSessionRunId(targetRunId)
                : true);
        try {
            if (!targetRunId) targetRunId = (await chatApi.getActiveSessionRun(id, sessionId))?.run_id;
            if (targetRunId) {
                const receipt = await chatApi.cancelSessionRun(id, sessionId, targetRunId);
                if (stillCurrent()) setTransportNotice(receipt.accepted
                    ? t('agent.chat.stopRecorded', 'Stop request recorded. Waiting for the run to settle.')
                    : t('agent.chat.stopRejected', 'The stop request was rejected. The run may still be active.'));
            }
        } catch (error) {
            if (stillCurrent()) setTransportNotice(error instanceof ApiError && [403, 404, 409].includes(error.status)
                ? t('agent.chat.stopRejected', 'The stop request was rejected. The run may still be active.')
                : t('agent.chat.stopUnconfirmed', 'The stop request could not be confirmed. Check this work or try Stop again.'));
            if (!targetRunId) return;
        }
        if (targetRunId) {
            invalidateSessionRuntimeQueries(id, sessionId);
            return;
        }
        const activeSocket = getSessionSocket(id, sessionId);
        if (activeSocket?.readyState === WebSocket.OPEN) {
            activeSocket.send(JSON.stringify({ type: 'abort' }));
        }
    }, [activeSession?.id, id, t]);

    const [deleteSessionConfirm, setDeleteSessionConfirm] = useState<{ sessionId: string; title: string } | null>(null);
    const [uploadToast, setUploadToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
    const showToast = (message: string, type: 'success' | 'error' = 'success') => {
        setUploadToast({ message, type });
        setTimeout(() => setUploadToast(null), 3000);
    };
    // Redirect to /agents/new when tenant switches while viewing HR system agent
    useEffect(() => {
        if ((agent as any)?.agent_class !== 'internal_system') return;
        const handler = (e: StorageEvent) => {
            if (e.key === 'current_tenant_id') navigate('/agents/new', { replace: true });
        };
        window.addEventListener('storage', handler);
        return () => window.removeEventListener('storage', handler);
    }, [(agent as any)?.agent_class, navigate]);

    if (isLoading) {
        return <div className="agent-detail-placeholder">{t('common.loading')}</div>;
    }

    if (effectiveAgentAuthorityLost) {
        return (
            <div className="agent-detail-placeholder" role="alert">
                {t('agent.detail.accessDenied', 'You do not have access to this employee.')}
            </div>
        );
    }

    if (!agent) {
        const status = (agentError as { status?: number } | null | undefined)?.status;
        const message = status === 403
            ? t('agent.detail.accessDenied', 'You do not have access to this employee.')
            : t('agent.detail.loadFailed', 'Unable to load this employee right now.');
        return <div className="agent-detail-placeholder">{message}</div>;
    }

    const statusKey = agentStatusKey(agent);
    const isSystemHrRaw = (agent as any).agent_class === 'internal_system';
    const isSystemHr = isSystemHrRaw && !isManageMode;
    const sessionWorkbenchMode = Boolean(routeSessionId) || (!isOperatorOnly && isSessionWorkbenchRoute(activeTab, location.search));
    const pendingSessionLookup = visibleActiveSession?.is_pending_session_lookup === true;

    // HR system agent: force chat-only mode
    if (isSystemHr && activeTab !== 'chat') {
        setActiveTab('chat');
    }

    const visibleAgentTabs: AgentDetailTab[] = isOperatorOnly
        ? ['chat', 'workspace', 'activityLog']
        : getVisibleAgentDetailTabs(agent).filter(tab => currentUser?.role !== 'member' || tab !== 'a2a');
    if (!isSystemHr && visibleAgentTabs.length > 0 && !visibleAgentTabs.includes(activeTab as AgentDetailTab)) {
        setActiveTab(visibleAgentTabs[0]);
    }


    return (
        <AgentIdentityProvider agent={agent} agentId={id!}>
            <div className={sessionWorkbenchMode ? 'agent-detail-session-only' : undefined}>
                {agent?.deactivation_reason === 'retirement_pending' && <div className="workbench-panel" role="status">
                    {t('agent.chat.deactivatedNotice', 'This digital employee is deactivated. Its files and conversations are kept.')}
                </div>}

                {(!sessionWorkbenchMode || isSystemHr) && (
                    <AgentDetailHeader
                        agent={agent}
                        agentId={id!}
                        canManage={canManage}
                        isOperatorOnly={isOperatorOnly}
                        isSystemHr={isSystemHr}
                        onError={(message) => showToast(message, 'error')}
                        statusKey={statusKey}
                    />
                )}

                {canOperatorInspect && <AgentOperatorReason value={operatorReason} onChange={setOperatorReason} />}

                <AgentDetailBody visibleTabs={visibleAgentTabs} activeTab={activeTab}
                    onSelectTab={selectDetailTab} plain={isSystemHr || sessionWorkbenchMode} memberView={currentUser?.role === 'member'}>
                <Suspense fallback={<AgentDetailSectionFallback />}>
                {/* ── Enhanced Status Tab ── */}
                {activeTab === 'status' && (
                    <AgentStatusSection
                        agent={agent}
                        llmModels={llmModels}
                        metrics={metrics}
                        activityLogs={activityLogs}
                        capabilityInstalls={capabilityInstalls}
                        channelCapabilities={channelCapabilities}
                        statusKey={statusKey}
                        onSelectTab={selectDetailTab}
                    />
                )}

                {/* ── Aware Tab ── */}
                {activeTab === 'aware' && (
                    currentUser?.role === 'member' ? <ScheduledWork agentId={id!} /> :
                    <AgentAwareSection
                        agentId={id!}
                        awareTriggers={awareTriggers}
                        reflectionSessions={operatorAuthorityScope ? reflectionSessions : []}
                        reflectionMessages={operatorAuthorityScope ? reflectionMessages : {}}
                        expandedReflection={expandedReflection}
                        showAllTriggers={showAllTriggers}
                        reflectionPage={reflectionPage}
                        onSetExpandedReflection={setExpandedReflection}
                        onSetReflectionMessages={setReflectionMessages}
                        onSetShowAllTriggers={setShowAllTriggers}
                        onSetReflectionPage={setReflectionPage}
                        onRefetchTriggers={refetchTriggers}
                        autonomyOverview={autonomyOverview}
                        onRefetchAutonomy={refetchAutonomy}
                        onLoadReflectionMessages={loadReflectionMessages}
                        onReviewWakeInPlanMode={openPlanModeReview}
                    />
                )}


                {/* ── Mind Tab (Soul + Memory + Heartbeat) ── */}
                {activeTab === 'knowledge' && (
                    <>
                    {currentUser?.role === 'member' && <MemberMemory key={`${readinessScopeKey}:${id}`} agentId={id!} />}
                    <AgentKnowledgeSection
                        agentId={id!}
                        canEdit={canManage && currentUser?.role !== 'member'}
                        onNavigateTab={selectDetailTab}
                    />
                    </>
                )}

                {/* ── Evolution Tab (skill lifecycle + evolution timeline) ── */}
                {activeTab === 'evolution' && (
                    <AgentEvolutionSection
                        agentId={id!}
                        active={canLoadAgentScopedData}
                        canManage={canManage}
                    />
                )}
                {activeTab === 'workflows' && (
                    <AgentWorkflowsSection agentId={id!} canManage={canManage} />
                )}

                {/* ── Extensions Tab: MCP/plugins, Skills, and Sub-agents ── */}
                {activeTab === 'extensions' && (
                    <AgentExtensionsSection agentId={id!} canManage={canManage} />
                )}

                {/* ── A2A Tab ── */}
                {
                    activeTab === 'a2a' && <AgentA2ASection agentId={id!} canManage={canManage} />
                }

                {/* ── Workspace Tab ── */}
                {
                    activeTab === 'workspace' && (
                        (agent as any)?.agent_type === 'local_agent' && !isOperatorOnly ? (
                            <LocalAgents key="workspace" agentId={id!} agentName={agent.name} embedded initialTab="workspace" />
                        ) : (
                            <AgentWorkspaceSection
                                principalScopeKey={readinessScopeKey}
                                agentId={id!}
                                canUseOperatorView={canOperatorInspect}
                                operatorOnly={isOperatorOnly}
                                operatorReason={normalizedOperatorReason}
                                onOperatorAuthorityDenied={denyOperatorAuthority}
                            />
                        )
                    )
                }

                {
                    activeTab === 'tasks' && <AgentBusinessTasksSection agentId={id!} />
                }

                {
                    activeTab === 'chat' && (
                        (agent as any)?.agent_type === 'local_agent' && !isOperatorOnly ? (
                            <LocalAgentChatSection key="chat" agentId={id!} agent={agent} agentPermissions={permData ?? null} />
                        ) : sessionAccessError?.sessionId === String(visibleActiveSession?.id) ? (
                            <SessionAccessErrorSurface status={sessionAccessError.status} onBack={() => {
                                sessionMsgAbortRef.current?.abort(); setActiveSession(null); setSessionAccessError(null);
                                navigate('/agents', { replace: true });
                            }} />
                        ) : pendingSessionLookup ? (
                            <SessionResolvingSurface />
                        ) : (
                        <AgentChatSection
                            agentId={id}
                            agent={agent}
                            currentUser={currentUser}
                            principalScopeKey={readinessScopeKey}
                            isAdmin={isSystemHr ? false : Boolean((canOperatorInspect && normalizedOperatorReason) || scopedAdminSessionAccess)}
                            operatorReason={normalizedOperatorReason}
                            onOperatorAuthorityDenied={denyOperatorAuthority}
                            onLoadAllSessions={fetchAllSessions}
                            onCreateNewSession={createNewSession}
                            sessionsLoading={sessionsLoading}
                            sessions={sessions}
                            activeSession={visibleActiveSession}
                            sessionTransitionPending={newSessionDraftTransitionPending}
                            branchLineage={visibleBranchLineage}
                            branchLineageLoading={branchLineageLoading}
                            onSelectBranchSession={selectBranchSession}
                            wsConnected={activeOperatorSessionAuthorized ? wsConnected : false}
                            transportPhase={transportPhase}
                            transportReconnectAttempt={transportReconnectAttempt}
                            onReconnectTransport={reconnectActiveTransport}
                            allSessions={visibleAllSessions}
                            allSessionsLoading={allSessionsLoading}
                            allUserFilter={allUserFilter}
                            onSetAllUserFilter={setAllUserFilter}
                            onSelectSession={selectSession}
                            onDeleteSession={deleteSession}
                            historyContainerRef={historyContainerRef}
                            onHistoryScroll={handleHistoryScroll}
                            historyMsgs={activeOperatorSessionAuthorized ? (liveDelegationSession ? chatMessages : historyMsgs) : []}
                            historyMessagesSessionId={activeOperatorSessionAuthorized ? (liveDelegationSession ? chatMessagesSessionId : historyMessagesSessionId) : null}
                            showHistoryScrollBtn={showHistoryScrollBtn}
                            onScrollHistoryToBottom={scrollHistoryToBottom}
                            chatContainerRef={chatContainerRef}
                            onChatScroll={handleChatScroll}
                            chatMessages={activeOperatorSessionAuthorized ? chatMessages : []}
                            chatMessagesSessionId={activeOperatorSessionAuthorized ? chatMessagesSessionId : null}
                            runtimeSummary={activeOperatorSessionAuthorized ? runtimeSummary : null}
                            agentPermissions={permData ?? null}
                            transportNotice={transportNotice === 'agent.chat.groupSourcesUnavailable'
                                ? t('agent.chat.groupSourcesUnavailable', 'Some source content is unavailable to you. Request access or refresh this conversation.')
                                : transportNotice === 'session.agent_deactivated'
                                    ? t('session.agent_deactivated', 'Deactivated')
                                    : transportNotice || (groupDiscoveryUnavailable
                                    ? t('agent.chat.groupDiscoveryUnavailable', 'Shared group conversations are unavailable. Try refreshing.') : null)}
                            isWaiting={compactInProgress ? false : isWaiting}
                            runtimePhase={compactInProgress ? 'compacting' : activePhase}
                            terminalTranscriptPending={Boolean(id && activeSession?.id
                                && terminalTranscriptPendingKeys.has(buildSessionRuntimeKey(id, String(activeSession.id))))}
                            activeRunStatus={currentActiveRunState?.status || null}
                            activeRunId={currentActiveRunState?.runId || null}
                            runtimeBudget={currentActiveRunState?.runtimeBudget || null}
                            planModeRequested={planModeRequested}
                            onTogglePlanMode={handleTogglePlanMode}
                            goalModeRequested={goalModeRequested}
                            onToggleGoalMode={handleToggleGoalMode}
                            sessionPermissionMode={sessionPermissionMode}
                            onSetSessionPermissionMode={handleSetSessionPermissionMode}
                            sessionCommandControl={routedSessionCommandControl ?? sessionCommandControl}
                            onDismissSessionCommandControl={handleDismissSessionCommandControl}
                            onRunSessionCommand={handleRunSessionCommandFromUi}
                            onResolveSessionPermission={resolveSessionPermission}
                            onAnswerQuestion={answerSessionQuestion}

                            chatEndRef={chatEndRef}
                            showScrollBtn={showScrollBtn}
                            onScrollToBottom={scrollToBottom}
                            agentExpired={agentExpired}
                            attachedFiles={attachedFiles}
                            onRemoveAttachedFile={handleRemoveAttachedFile}
                            fileInputRef={fileInputRef}
                            onHandleChatFile={handleChatFile}
                            uploading={uploading}
                            attachmentRemovalPending={removingOriginalDraft}
                            uploadProgress={uploadProgress}
                            uploadAbortRef={uploadAbortRef}
                            chatInputRef={chatInputRef}
                            chatInput={chatInput}
                            onSetChatInput={setChatInput}
	                            onHandlePaste={handlePaste}
	                            onSendChatMsg={sendChatMsg}
	                            onBranchMessage={handleBranchMessage}
	                            onSendMessage={sendChatMessageText}
                            onEnterPlanMode={(reason: string) => sendChatMessageText(reason, { planMode: true })}
                            isStreaming={isStreaming}
                            sessionOnly={sessionWorkbenchMode}
                            canAbortGeneration={activeSession?.audience_kind !== 'group' || Boolean(activeSessionRun?.can_cancel
                                && normalizeSessionRunId(activeSessionRun.run_id) === normalizeSessionRunId(currentActiveRunState?.runId))}
                            onAbortGeneration={handleAbortGeneration}
                        />
                        )
                    )
                }

                {/* Agent creation success banner (HR Agent flow) */}
                {createdAgentId && activeTab === 'chat' && (
                    <AgentCreatedNotice agentId={createdAgentId} onDismiss={() => setCreatedAgentId(null)} />
                )}

                {
                    activeTab === 'activityLog' && (
                        isOperatorOnly && !operatorAuthorityScope ? (
                            <div className="agent-detail-placeholder" role="status">
                                {t(
                                    'agent.operator.reasonRequired',
                                    'Enter and apply an inspection reason before viewing private activity.',
                                )}
                            </div>
                        ) : (
                            <AgentActivityLogSection
                                activityLogs={activityLogs}
                                toolFailureSummary={toolFailureSummary}
                                logFilter={logFilter}
                                expandedLogId={expandedLogId}
                                onFilterChange={setLogFilter}
                                onToggleExpandedLog={setExpandedLogId}
                                canUseOperatorView={!isOperatorOnly && canOperatorInspect && !!normalizedOperatorReason}
                                operatorView={effectiveActivityOperatorView}
                                onOperatorViewChange={setActivityOperatorView}
                            />
                        )
                    )
                }

                {/* ── Feishu Channel Tab ── */}

                {/* ── Approvals Tab ── */}
                {
                    activeTab === 'approvals' && <AgentApprovalsSection agentId={id!} />}

                {/* ── Settings Tab ── */}
                {
                    activeTab === 'settings' && (
                        <>
                        {canManage && <EmployeeReadinessControls key={`${readinessScopeKey}:${id}`}
                          agentId={id!} scopeKey={readinessScopeKey} />}
                        <AgentSettingsSection
                            agentId={id!}
                            agent={agent}
                            llmModels={llmModels}
                            canManage={canManage}
                            canManagePermissions={canManagePermissions}
                            onReviewPatrolPlan={openPlanModeReview}
                            settingsForm={settingsForm}
                            onSettingsFormChange={setSettingsForm}
                            settingsSaving={settingsSaving}
                            settingsSaved={settingsSaved}
                            settingsError={settingsError}
                            onSetSettingsSaving={setSettingsSaving}
                            onSetSettingsSaved={setSettingsSaved}
                            onSetSettingsError={setSettingsError}
                            onResetSettingsInit={() => {
                                settingsInitRef.current = false;
                            }}
                            wmDraft={wmDraft}
                            wmSaved={wmSaved}
                            onSetWmDraft={setWmDraft}
                            onSetWmSaved={setWmSaved}
                        />
                        </>
                    )
                }
                </Suspense>
                </AgentDetailBody>
            </div >

            <ConfirmModal
                open={!!deleteSessionConfirm}
                title={t('chat.removeSession', 'Remove from list')}
                message={t(
                    'chat.removeConfirmWithTitle',
                    'Remove "{{title}}" from your list? Its records are kept.',
                    { title: deleteSessionConfirm?.title || t('agent.chat.session', 'Session') },
                )}
                confirmLabel={t('chat.removeSession', 'Remove from list')}
                onCancel={() => setDeleteSessionConfirm(null)}
                onConfirm={confirmDeleteSession}
            />

            <ConfirmModal
                open={fullAccessPromptOpen}
                title={t('agent.chat.permission.fullAccessTitle', 'Use Full access for this session?')}
                message={t(
                    'agent.chat.permission.fullAccessMessage',
                    'Full access skips routine session approval prompts. Enterprise access, safety, and destructive-action rules always apply.',
                )}
                confirmLabel={t('agent.chat.permission.fullAccessConfirm', 'Use Full access')}
                onCancel={handleCancelFullAccess}
                onConfirm={handleConfirmFullAccess}
            />

            {
                uploadToast && (
                    <div className={`agent-detail-upload-toast ${uploadToast.type === 'success' ? 'is-success' : 'is-error'}`}>
                        {''}{uploadToast.message}
                    </div>
                )
            }



        </AgentIdentityProvider>
    );
}
function AgentDetailBody({ plain, children, ...navigation }: React.ComponentProps<typeof AgentDetailNavigation> & { plain: boolean }) {
    return plain ? <>{children}</> : <AgentDetailNavigation {...navigation}>{children}</AgentDetailNavigation>;
}

export default function AgentDetailWithErrorBoundary() {
    return (
        <AgentDetailErrorBoundary>
            <AgentDetailInner />
        </AgentDetailErrorBoundary>
    );
}
