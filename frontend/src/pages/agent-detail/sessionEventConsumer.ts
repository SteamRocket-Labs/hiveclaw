import {
  applyTranscriptEvent,
  agentChatMessageRunId,
  createEmptyTranscriptReplayState,
  isSameSessionRunId,
  isAppliedRunCancel,
  extractArtifactParts,
  type AgentChatMessage,
  type ChatTranscriptEventPayload,
  type SessionUiState,
  type SessionPermissionRequest,
  type TranscriptReplayState,
} from './chatRuntime';
import { normalizeToolCallResult } from './toolResultEnvelope';
import { isAssistantAnswer } from './chatDisclosureReducer';
import { memberHost, memberToolSummaryFromRecord, memberSummaryWithArgs } from './memberToolSummary';
import { isArgumentErrorClass } from './toolFailurePresentation';
import type { ThreadItem } from '../../api/domains/threadItems.generated';
import { trimMessagesBeforeTranscriptEvent } from './agentDetailPolicy';
import { normalizeThreadItemPayload } from '../session-workbench/threadItemReducer';
import type { SessionMessageStore } from './sessionMessageStore';
import { EMPTY_SEARCH_MATERIAL_FOUND_MESSAGE, runtimeFailurePresentation } from '../session-workbench/runtimeFailurePresentation';
import {
  createSessionEventStore,
  reduceSessionCompatibilityEvent,
  reduceSessionEvent,
  sessionPayloadContent,
  sourceAccessHold,
  type SessionCompatibilityEvent,
  type SessionEventStore,
  type SessionItemV2,
  type SessionEventV2,
} from '../session-workbench/sessionEventStore';

export type SessionTranscriptApplication = {
  /** Canonical events applied to the contiguous item projection in this
   * transition, in sequence order — the only events whose projector side
   * effects may run now. */
  canonicalEvents: SessionEventV2[];
  /** Compatibility envelopes applied to the contiguous delivery cursor in
   * this transition, in sequence order (drained buffered envelopes only —
   * an applied carrier delivers through its own projection path). Each one
   * owns exactly one legacy projection and one terminal-effect pass. */
  compatibilityEvents: SessionCompatibilityEvent[];
  /** True when a compatibility carrier itself advanced the contiguous cursor
   * in this transition (canonical events it drained appear in
   * canonicalEvents). */
  compatibilityApplied: boolean;
};

export type ConsumedSessionEnvelope = {
  store: SessionEventStore | undefined;
  projectionEvent: ChatTranscriptEventPayload;
  sessionEnvelope: boolean;
  canonical: boolean;
  /** This transition's application facts, or null when the carrier was only
   * buffered, conflicted, ignored, duplicated, or rejected. A store identity
   * change alone is NOT application. */
  application: SessionTranscriptApplication | null;
};

const ASSISTANT_ITEM_KINDS = new Set([
  'assistant_text',
  'assistant_commentary',
  'assistant_reasoning_summary',
  'assistant_reasoning_private',
  'assistant_final',
  'assistant_plan',
]);

function itemDisplayContent(item: SessionItemV2): string {
  return item.content || item.summary || item.display?.summary || '';
}

function finalDisplayContent(item: SessionItemV2, store: SessionEventStore): string {
  if (item.content) return item.content;
  return (item.source_blocks || [])
    .map((source) => store.items[source.item_id]?.content || '')
    .join('');
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

/** How long a native tool call took: the `duration_ms` the result's envelope reports when it
 * carries one, else the result's `occurredAt` minus the call's. Neither known: no duration. */
function nativeToolDurationMs(call: SessionItemV2, result: SessionItemV2 | undefined, reported: unknown): number | undefined {
  if (typeof reported === 'number' && Number.isFinite(reported) && reported >= 0) return reported;
  if (!result || result === call) return undefined;
  const elapsed = Date.parse(result.occurredAt) - Date.parse(call.occurredAt);
  return Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : undefined;
}

function messageIdentities(message: AgentChatMessage): string[] {
  return [message.transcriptEventId, message.messageId, message.id]
    .filter((identity): identity is string => typeof identity === 'string' && Boolean(identity));
}

/**
 * Compatibility-plane message timeline bookkeeping — the single owner shared
 * by hydration and the live applier. Records, for every message a projected
 * compatibility event materialized, the sequence of the event that FIRST
 * materialized it and (for legacy assistant_message materializations) the
 * typed legacy run binding used by the canonical-final supersede rule.
 */
export type CompatibilityMessageTimeline = {
  sequenceByIdentity: Map<string, number>;
  legacyAssistantRunByIdentity: Map<string, string>;
  /** Identities first materialized by a terminal witness the run-identity
   * registry REJECTED (a stale old-run terminal while another run is
   * active). The evidence stays durable in transcript/replay/timeline, but
   * these identities never enter the active visible composition. Replaced
   * wholesale with the timeline on every authoritative hydration publish. */
  excludedIdentities: Set<string>;
};

export function createCompatibilityMessageTimeline(): CompatibilityMessageTimeline {
  return { sequenceByIdentity: new Map(), legacyAssistantRunByIdentity: new Map(), excludedIdentities: new Set() };
}

/** Returns the identities this event materialized for the FIRST time. */
export function recordCompatibilityTimelineMessages(
  timeline: CompatibilityMessageTimeline,
  projectionEvent: ChatTranscriptEventPayload,
  messages: AgentChatMessage[],
): string[] {
  const sequence = Number(projectionEvent.sequence ?? 0);
  const eventType = projectionEvent.event_type || projectionEvent.type;
  const runId = typeof projectionEvent.run_id === 'string' && projectionEvent.run_id.trim()
    ? projectionEvent.run_id.trim()
    : null;
  const legacyAssistantRunId = eventType === 'assistant_message' ? runId : null;
  const firstMaterialized: string[] = [];
  for (const message of messages) {
    for (const identity of messageIdentities(message)) {
      // A compatibility lifecycle event can replay the entire accumulated
      // message list. Only the event that first materialized a message owns
      // its timeline position; later phase/tool events must not drag old
      // messages to the newest turn.
      if (timeline.sequenceByIdentity.has(identity)) continue;
      timeline.sequenceByIdentity.set(identity, sequence);
      firstMaterialized.push(identity);
      if (legacyAssistantRunId) timeline.legacyAssistantRunByIdentity.set(identity, legacyAssistantRunId);
    }
  }
  return firstMaterialized;
}

/**
 * Deterministically seed timeline identities for a stored-message fallback
 * baseline (the empty-canonical-transcript path): every stored message gets
 * a pre-live sequence (…, -1, 0) so the first live canonical event always
 * composes AFTER the legacy history, in original stored order.
 */
export function seedCompatibilityTimelineIdentities(
  timeline: CompatibilityMessageTimeline,
  messages: AgentChatMessage[],
  lastSequence = 0,
): void {
  const firstSequence = lastSequence - messages.length + 1;
  messages.forEach((message, index) => {
    for (const identity of messageIdentities(message)) {
      if (!timeline.sequenceByIdentity.has(identity)) {
        timeline.sequenceByIdentity.set(identity, firstSequence + index);
      }
    }
  });
}

/**
 * Mechanical rewind visibility boundary — exact projection identity state.
 * `hiddenIdentities` is the identity set of the messages the rewind trim
 * removed at install time; later live events carry new identities and stay
 * visible. Replaced on every hydration publish and rewind command install.
 */
export type SessionVisibilityBoundary = {
  checkpointEventId: string;
  hiddenIdentities: ReadonlySet<string>;
} | null;

/** Build the boundary from a rewind trim (the trimmed list is always a prefix
 * of the full list — trimMessagesBeforeTranscriptEvent's contract). */
export function buildSessionVisibilityBoundary(
  checkpointEventId: string,
  fullMessages: AgentChatMessage[],
  trimmedMessages: AgentChatMessage[],
): SessionVisibilityBoundary {
  const hidden = trimmedMessages.length < fullMessages.length
    ? fullMessages.slice(trimmedMessages.length)
    : [];
  return { checkpointEventId, hiddenIdentities: new Set(hidden.flatMap(messageIdentities)) };
}

/**
 * Compose a live rewind command install with the prior boundary: every
 * identity hidden by an earlier accepted rewind stays hidden and the newest
 * checkpoint binds. Only full authoritative hydration may REPLACE a
 * boundary (it uses buildSessionVisibilityBoundary directly).
 */
export function composeSessionVisibilityBoundary(
  previous: SessionVisibilityBoundary,
  checkpointEventId: string,
  fullMessages: AgentChatMessage[],
  trimmedMessages: AgentChatMessage[],
): SessionVisibilityBoundary {
  const installed = buildSessionVisibilityBoundary(checkpointEventId, fullMessages, trimmedMessages);
  return {
    checkpointEventId,
    hiddenIdentities: new Set([
      ...(previous?.hiddenIdentities || []),
      ...(installed?.hiddenIdentities || []),
    ]),
  };
}

/**
 * The single live rewind command install path. The boundary is ALWAYS
 * derived from the current session surface visible list — never from the
 * legacy replay baseline, because canonical live messages never enter that
 * baseline. Returns the composed boundary and the trimmed visible list.
 */
export function installRewindVisibilityBoundary(options: {
  previous: SessionVisibilityBoundary;
  checkpointEventId: string;
  visibleMessages: AgentChatMessage[];
  checkpointCreatedAt?: string;
}): { boundary: SessionVisibilityBoundary; trimmedVisibleMessages: AgentChatMessage[] } {
  const trimmedVisibleMessages = trimMessagesBeforeTranscriptEvent(
    options.visibleMessages,
    options.checkpointEventId,
    options.checkpointCreatedAt,
  );
  return {
    boundary: composeSessionVisibilityBoundary(
      options.previous,
      options.checkpointEventId,
      options.visibleMessages,
      trimmedVisibleMessages,
    ),
    trimmedVisibleMessages,
  };
}

/**
 * The atomic chat-surface rewind install: `updateAfterQueued` synchronously
 * flushes queued live updates first, so the boundary AND the trim derive
 * from the same current list — a message queued while the command request
 * was in flight can never be trimmed from the UI while missing from the
 * hidden identity set.
 */
export function installRewindVisibilityBoundaryFromStore(options: {
  store: SessionMessageStore;
  sessionId: string;
  previous: SessionVisibilityBoundary;
  checkpointEventId: string;
  marker: AgentChatMessage;
  checkpointCreatedAt?: string;
}): SessionVisibilityBoundary {
  let boundary: SessionVisibilityBoundary = options.previous;
  options.store.updateAfterQueued(options.sessionId, (current) => {
    const install = installRewindVisibilityBoundary({
      previous: options.previous,
      checkpointEventId: options.checkpointEventId,
      visibleMessages: current,
      ...(options.checkpointCreatedAt ? { checkpointCreatedAt: options.checkpointCreatedAt } : {}),
    });
    boundary = install.boundary;
    return [...install.trimmedVisibleMessages, options.marker];
  });
  return boundary;
}

/** Apply a rewind visibility boundary to a freshly composed visible list. */
export function applySessionVisibilityBoundary(
  messages: AgentChatMessage[],
  boundary: SessionVisibilityBoundary,
): AgentChatMessage[] {
  if (!boundary || boundary.hiddenIdentities.size === 0) return messages;
  return messages.filter(
    (message) => !messageIdentities(message).some((identity) => boundary.hiddenIdentities.has(identity)),
  );
}

function persistedToolEnvelope(payload: Record<string, unknown>): Record<string, unknown> {
  const direct = recordValue(payload);
  let content: Record<string, unknown> | undefined;
  if (typeof payload.content === 'string' && payload.content.trim()) {
    try {
      content = recordValue(JSON.parse(payload.content));
    } catch {
      content = undefined;
    }
  }
  const parts = Array.isArray(payload.parts) ? payload.parts : [];
  const toolPart = parts
    .map(recordValue)
    .find((part) => part?.type === 'tool_call');
  const metadata = recordValue(payload.metadata);
  return {
    ...(metadata || {}),
    ...(toolPart || {}),
    ...(content || {}),
    ...(direct || {}),
  };
}

function projectCanonicalItem(
  item: SessionItemV2,
  store: SessionEventStore,
  toolResultByCall: ReadonlyMap<string, SessionItemV2>,
  questionsByInvocation: ReadonlyMap<string, SessionItemV2>,
): AgentChatMessage | null {
  const sourceAccess = sourceAccessHold(item.payload);
  if (sourceAccess) {
    if (['run', 'turn', 'run_outcome', 'result_commit', 'input_admission', 'hook'].includes(item.kind)) return null;
    return { role: 'event', id: item.id, transcriptEventId: item.id, timestamp: item.occurredAt,
      content: 'Some source content is not available to this reader.', eventTitle: 'Source access',
      eventType: 'source_access_notice', eventStatus: String(sourceAccess.status),
      eventReason: String(sourceAccess.code), eventRetryable: sourceAccess.retryable === true, sessionItem: item };
  }
  if (item.kind === 'user_question') {
    const legacyId = item.payload.legacy_event_id;
    if (item.invocationId || typeof legacyId !== 'string' || questionsByInvocation.get(`legacy:${legacyId}`)?.id !== item.id) return null;
    const normalized = normalizeToolCallResult('ask_user_question', item.payload);
    return { role: 'tool_call', id: legacyId, transcriptEventId: legacyId, content: '',
      toolName: 'ask_user_question', toolStatus: 'done', timestamp: item.occurredAt, sessionItem: item,
      toolResult: normalized.displayResult, toolRawResult: normalized.raw,
      toolMeta: normalized.toolMeta?.kind === 'user_clarification' ? { ...normalized.toolMeta,
        requestItemId: item.id, answered: item.lifecycle === 'completed',
        requestedByUserId: typeof item.payload.requested_by_user_id === 'string' ? item.payload.requested_by_user_id : undefined,
        answerText: typeof item.payload.answer_text === 'string' ? item.payload.answer_text : null } : normalized.toolMeta };
  }
  if (item.kind === 'tool_permission') {
    if (item.lifecycle === 'cancelled' && item.payload.enterprise_approval_id) return null;
    const request = recordValue(item.payload.permission_request);
    // One item goes waiting -> completed/denied and its occurredAt stays at the request, so a decided record
    // is dated by the decision (terminalAt) and names the user who made it (the deciding event's actor).
    const waiting = item.lifecycle === 'waiting';
    const decidedAt = waiting ? item.occurredAt : item.terminalAt ?? item.occurredAt;
    const decision = typeof item.payload.decision === 'string' ? item.payload.decision : undefined;
    const permissionRequest = request?.permission_request_id ? request as unknown as SessionPermissionRequest : undefined;
    const approverId = !waiting && item.actor?.type === 'user' && item.actor.id ? item.actor.id : undefined;
    return {
      role: 'event',
      content: itemDisplayContent(item),
      id: item.id,
      transcriptEventId: item.id,
      timestamp: decidedAt,
      eventType: waiting ? 'permission' : 'permission_resolved',
      eventAction: decision,
      eventStatus: waiting ? 'session_permission_required' : 'session_permission_decision',
      sessionPermissionRequest: permissionRequest,
      // AgentChatSection builds the thread item from the message fields unless one is given; only a given one
      // can carry the decider.
      ...(approverId ? { threadItem: normalizeThreadItemPayload({
        id: item.id, eventType: 'permission_resolved', content: itemDisplayContent(item), status: 'session_permission_decision',
        action: decision, permission_request: permissionRequest, created_at: decidedAt, approver_id: approverId,
      }) ?? undefined } : {}),
      sessionItem: item,
    };
  }
  if (item.kind === 'assistant_reasoning_private' && item.visibility.audience === 'private_provider') {
    return {
      role: 'event',
      content: '',
      id: item.id,
      timestamp: item.occurredAt,
      eventType: item.kind,
      eventTitle: item.display?.title || 'Private reasoning',
      eventStatus: item.lifecycle,
      sessionItem: item,
    };
  }
  if (item.kind === 'human_input') {
    const requestId = item.payload.request_item_id;
    const request = item.payload.intent === 'answer_request' && typeof requestId === 'string' ? store.items[requestId] : undefined;
    // The connection card already displays this automatic acknowledgement.
    if (request?.kind === 'user_question' && typeof recordValue(request.payload.configuration_request)?.mcp_server_id === 'string') return null;
    const firstPart = Array.isArray(item.payload.content_parts) ? recordValue(item.payload.content_parts[0]) : undefined;
    const savedFile = Array.isArray(item.payload.content_parts) && item.payload.content_parts
      .some(part => recordValue(part)?.type === 'workspace_file_ref');
    const displayContent = firstPart?.display_content ?? firstPart?.text;
    const noticePart = Array.isArray(item.payload.content_parts) ? item.payload.content_parts
      .map(recordValue).find(part => part?.type === 'text'
        && typeof recordValue(part.metadata)?.pasted_credential_notice === 'boolean') : undefined;
    // Internal result inputs already have a dedicated runtime notification in the conversation.
    if (firstPart?.role === 'system') return null;
    return {
      role: 'user',
      content: savedFile ? (typeof displayContent === 'string' ? displayContent : '') : itemDisplayContent(item),
      pastedCredentialNotice: recordValue(noticePart?.metadata)?.pasted_credential_notice as boolean | undefined,
      id: item.id,
      // Item identity and the durable checkpoint anchor are distinct: the
      // branch/rewind API needs an actual ChatTranscriptEvent id, never the
      // input item id.
      transcriptEventId: item.checkpointEventId ?? null,
      timestamp: item.occurredAt,
      sessionItem: item,
      ...(item.lifecycle === 'rejected' ? { sendState: 'failed' as const, sendError: undefined, retrySend: undefined } : {}),
    };
  }
  if (item.kind === 'assistant_final') {
    return {
      role: 'assistant',
      content: finalDisplayContent(item, store),
      id: item.renderOwnerId || item.id,
      // Branch/regenerate anchor on the actual completed event id (zero-copy
      // finals included); the item id is not a transcript event id.
      transcriptEventId: item.completedEventId ?? null,
      timestamp: item.occurredAt,
      artifacts: extractArtifactParts(item.payload),
      sessionItem: item,
      runSourceMessages: [...new Set((item.source_blocks || []).map(source => source.item_id))]
        .map(id => store.items[id]?.atRunTerminal ?? store.items[id])
        .filter((source): source is SessionItemV2 => Boolean(source && source.kind === 'assistant_text'))
        .map(source => projectCanonicalItem(source, store, toolResultByCall, questionsByInvocation))
        .filter((message): message is AgentChatMessage => message !== null),
    };
  }
  if (ASSISTANT_ITEM_KINDS.has(item.kind)) {
    return {
      role: 'assistant',
      content: itemDisplayContent(item),
      id: item.id,
      transcriptEventId: item.id,
      timestamp: item.occurredAt,
      eventType: item.kind,
      eventStatus: item.lifecycle,
      sessionItem: item,
    };
  }
  if (item.kind === 'tool_call' || item.kind === 'tool_result') {
    // N4: the write-side tool_name on result payloads is the only new source
    // of standalone-result titles. "Is summarized" is read off the payload
    // itself (it carries member_summary), not a second frontend tool list;
    // every non-summarized tool keeps its old title.
    const directName = (recordValue(item.payload) ?? {}).tool_name;
    const directPayloadName = typeof directName === 'string' ? directName : undefined;
    const carriesMemberSummary = (recordValue(item.payload) ?? {}).member_summary !== undefined;
    const envelopePayload = item.kind === 'tool_result' && directPayloadName && !carriesMemberSummary
      ? { ...item.payload, tool_name: undefined }
      : item.payload;
    const toolEnvelope = persistedToolEnvelope(envelopePayload);
    const pairedResult = item.kind === 'tool_call'
      ? toolResultByCall.get(item.id) || (item.invocationId ? toolResultByCall.get(item.invocationId) : undefined)
      : item;
    const pairedEnvelope = pairedResult ? persistedToolEnvelope(pairedResult.payload) : undefined;
    const toolName = typeof toolEnvelope.tool_name === 'string'
      ? toolEnvelope.tool_name
      : typeof toolEnvelope.name === 'string' ? toolEnvelope.name : undefined;
    const toolResult = typeof pairedEnvelope?.result === 'string'
      ? pairedEnvelope.result
      : pairedResult ? itemDisplayContent(pairedResult) : undefined;
    const toolArgs = recordValue(toolEnvelope.args ?? toolEnvelope.arguments ?? toolEnvelope.input);
    // The canonical projection feeds live socket delivery, terminal reconcile
    // backfill, and initial hydration alike. Structured tool cards (hr_preview,
    // plan proposals, clarification, …) are render-ready only after the shared
    // envelope normalizer runs; a reload-only parseChatMsg pass left the
    // reconciled tail as a meta-less row the chat surface renders as nothing.
    const normalized = normalizeToolCallResult(toolName, toolResult);
    const question = item.invocationId ? questionsByInvocation.get(item.invocationId) : undefined;
    if (normalized.toolMeta?.kind === 'user_clarification' && question) {
      normalized.toolMeta = { ...normalized.toolMeta, requestItemId: question.id,
        requestedByUserId: typeof question.payload.requested_by_user_id === 'string' ? question.payload.requested_by_user_id : undefined,
        answered: question.lifecycle === 'completed',
        answerText: typeof question.payload.answer_text === 'string' ? question.payload.answer_text : null };
    }
    const messageId = pairedResult?.messageId ?? item.messageId;
    const remembered = recordValue(pairedResult?.payload.remembered ?? item.payload.remembered);
    return {
      role: 'tool_call',
      content: '',
      id: messageId || item.invocationId || item.id,
      messageId: messageId ?? null,
      transcriptEventId: item.id,
      timestamp: item.occurredAt,
      toolName,
      toolArgs,
      toolStatus: pairedResult || item.terminal ? 'done' : 'running',
      toolDurationMs: nativeToolDurationMs(item, pairedResult, pairedEnvelope?.duration_ms ?? toolEnvelope.duration_ms),
      toolRemembered: typeof remembered?.text === 'string' && remembered.text.trim()
        ? { text: remembered.text, memoryId: stringOrUndefined(remembered.memory_id), agentId: stringOrUndefined(remembered.agent_id) }
        : undefined,
      toolResult: normalized.displayResult,
      toolRawResult: normalized.raw,
      // X3: the member projection carries a typed summary instead of the raw
      // result for summarized tools; the expanded step renders it verbatim.
      toolMemberSummary: (() => {
        const summary = memberToolSummaryFromRecord(toolEnvelope.member_summary ?? pairedEnvelope?.member_summary);
        if (summary?.kind === 'web_fetch' && !summary.host) summary.host = memberHost(toolEnvelope.host);
        if (summary?.kind === 'file_read' && summary.state === 'not_done') {
          const metadata = recordValue(pairedEnvelope?.metadata ?? toolEnvelope.metadata);
          const reason = recordValue(metadata?.workspace_input_receipt)?.reason_code;
          // The specific typed refusal outranks a coarse auth_or_permission
          // class. Preserve it through the existing summary string field.
          if (typeof reason === 'string' && reason) summary.errorClass = reason;
        }
        // A denied write/edit is a permission refusal, whatever class the row carries, except the argument group
        // (v3 w4: a call refused for its arguments carries invalid_tool_arguments and keeps it).
        if (summary && ['file_write', 'file_edit'].includes(summary.kind) && !isArgumentErrorClass(summary.errorClass)
          && (pairedResult?.payload.outcome ?? item.payload.outcome) === 'denied') {
          summary.errorClass = 'auth_or_permission';
        }
        return summary ? memberSummaryWithArgs(summary, toolArgs) : undefined;
      })(),
      artifacts: extractArtifactParts(pairedResult?.payload ?? item.payload),
      toolMeta: normalized.toolMeta,
      eventType: item.kind,
      eventStatus: typeof pairedResult?.payload.outcome === 'string' ? pairedResult.payload.outcome : item.lifecycle,
      sessionItem: item,
    };
  }
  const failedDelegation = item.kind === 'run' && item.lifecycle === 'failed' && item.payload.task_type === 'delegation';
  if (item.kind === 'runtime_failure' || failedDelegation) {
    // Canonical thread-item projection for the provider-failure terminal
    // witness: a user-visible error card built from typed failure fields
    // (failure_code / terminal_reason / typed replay-safety) and the safe
    // humanized payload message — never an assistant message and never
    // natural-language scanning.  AgentChatSection renders msg.threadItem
    // directly, so this survives the legacy-subset normalization seam.
    const failureCode = typeof item.payload.failure_code === 'string' ? item.payload.failure_code : null;
    const failureReason = typeof item.payload.terminal_reason === 'string' ? item.payload.terminal_reason : null;
    const failureRetryable = item.payload.retryable === true;
    const failureRetrySafe = 'retry_safe' in item.payload ? item.payload.retry_safe === true : failureRetryable;
    const deliveryState = typeof item.payload.delivery_state === 'string' ? item.payload.delivery_state : null;
    const failureMessage = failureCode === 'repeated_empty_search' && item.payload.message === EMPTY_SEARCH_MATERIAL_FOUND_MESSAGE
      ? EMPTY_SEARCH_MATERIAL_FOUND_MESSAGE : failedDelegation && failureCode !== 'repeated_empty_search' && typeof item.payload.message === 'string'
      ? item.payload.message : runtimeFailurePresentation(failureCode, failureRetryable, deliveryState, failureReason).fallback;
    const scope = item.scope;
    const threadItem: ThreadItem = {
      schema: 'hive.thread_item.v1',
      schema_version: 1,
      id: item.id,
      sequence: item.first_sequence,
      session_id: scope.session_id,
      thread_id: scope.thread_id,
      turn_id: 'turn_id' in scope ? scope.turn_id : null,
      run_id: 'run_id' in scope ? scope.run_id : null,
      item_status: 'failed',
      actor_type: typeof item.actor?.type === 'string' ? item.actor.type : 'runtime',
      event_type: item.kind,
      type: item.kind,
      role: 'system',
      visibility_scope: item.visibility?.audience === 'operator' ? 'operator' : 'direct_user',
      listed_surface: 'chat',
      content: failureMessage,
      audience: 'user',
      user_summary: failureMessage,
      user_action: failureRetrySafe ? { kind: 'retry_turn', label: 'Retry turn' } : null,
      metadata: { delivery_state: deliveryState },
      item_type: 'error',
      item_data: {
        code: failureCode,
        reason: failureReason,
        retryable: failureRetryable,
        retry_reason: null,
      },
    };
    return {
      role: 'event',
      content: failureMessage,
      id: item.id,
      transcriptEventId: item.id,
      timestamp: item.occurredAt,
      eventType: item.kind,
      eventTitle: item.display?.title || item.kind,
      eventStatus: item.lifecycle,
      eventReason: failureReason ?? undefined,
      eventRetryable: failureRetryable,
      threadItem,
      sessionItem: item,
    };
  }
  return {
    role: 'event',
    content: itemDisplayContent(item),
    id: item.id,
    transcriptEventId: item.id,
    timestamp: item.occurredAt,
    eventType: item.kind,
    eventTitle: item.display?.title || item.kind,
    eventStatus: item.lifecycle,
    eventReason: typeof item.payload.reason === 'string' ? item.payload.reason : undefined,
    eventRetryable: typeof item.payload.retryable === 'boolean' ? item.payload.retryable : undefined,
    artifacts: extractArtifactParts(item.payload),
    sessionItem: item,
  };
}

/**
 * Compatibility messages are a render projection of the canonical item store.
 * They are never reduced from the raw event a second time.
 */
export function projectSessionEventStoreToMessages(store: SessionEventStore): AgentChatMessage[] {
  // A terminal run's process is projected as of that boundary. The store
  // still consumes later updates; they cannot rewrite its finished block.
  const failedDelegations = new Set(Object.values(store.items)
    .filter(item => item.kind === 'run' && item.lifecycle === 'failed' && item.payload.task_type === 'delegation')
    .map(item => 'run_id' in item.scope ? item.scope.run_id : null));
  const items = Object.values(store.items).map(item => item.kind === 'control_input' && item.payload.kind === 'cancel_run'
    ? item : item.atRunTerminal ?? item).filter(item => !(
    item.payload.legacy === true && ['assistant_text', 'assistant_final'].includes(item.kind)
    && 'run_id' in item.scope && failedDelegations.has(item.scope.run_id)));
  const terminalFinalSources = new Set(items.filter(item => item.kind === 'assistant_final' && item.terminal)
    .flatMap(item => (item.source_blocks || []).map(source => source.item_id)));
  const terminalSequences = new Map<string, number>();
  for (const item of items) {
    if ((item.kind === 'run' || item.kind === 'runtime_failure') && item.terminal && 'run_id' in item.scope) {
      terminalSequences.set(item.scope.run_id, Math.min(terminalSequences.get(item.scope.run_id) ?? Infinity,
        item.terminalSequence ?? item.last_sequence));
    }
  }
  const beforeRunTerminal = (item: SessionItemV2) => !('run_id' in item.scope)
    || item.first_sequence <= (terminalSequences.get(item.scope.run_id) ?? Infinity);
  const toolCallIds = new Set(
    Object.values(store.items).filter((item) => item.kind === 'tool_call').map((item) => item.id),
  );
  const toolCallInvocations = new Set(
    Object.values(store.items)
      .filter((item) => item.kind === 'tool_call' && item.invocationId)
      .map((item) => item.invocationId as string),
  );
  const toolResultByCall = new Map<string, SessionItemV2>();
  const questionsByInvocation = new Map<string, SessionItemV2>();
  const allowedPermissions = items.filter(item => item.kind === 'control_input'
    && ['accepted', 'applied'].includes(item.lifecycle) && item.payload.kind === 'permission_response'
    && ['allow_once', 'allow_session'].includes(String(item.payload.decision)));
  Object.values(store.items).filter((item) => item.kind === 'user_question').forEach((item) => {
    const source = item.invocationId || (typeof item.payload.legacy_event_id === 'string' ? `legacy:${item.payload.legacy_event_id}` : null);
    if (source && (questionsByInvocation.get(source)?.last_sequence || 0) < item.last_sequence) questionsByInvocation.set(source, item);
  });
  items.filter((item) => item.kind === 'tool_result' && beforeRunTerminal(item)).forEach((item) => {
    if (item.parentItemId) toolResultByCall.set(item.parentItemId, item);
    if (item.invocationId) toolResultByCall.set(item.invocationId, item);
  });
  return projectMemberDelegationStates(items
    .sort((left, right) => left.first_sequence - right.first_sequence || left.id.localeCompare(right.id))
    .filter(item => !(item.kind === 'assistant_text' && terminalFinalSources.has(item.id)))
    .filter((item) => item.kind !== 'tool_result'
      || !beforeRunTerminal(item)
      || !((item.parentItemId && toolCallIds.has(item.parentItemId))
        || (item.invocationId && toolCallInvocations.has(item.invocationId))))
    .map((item) => {
      const allowed = item.kind === 'tool_call' && item.lifecycle === 'waiting' && allowedPermissions.some(control =>
        control.payload.permission_item_id === item.payload.permission_item_id
        && 'run_id' in control.scope && 'run_id' in item.scope && isSameSessionRunId(control.scope.run_id, item.scope.run_id));
      return projectCanonicalItem(allowed ? { ...item, lifecycle: 'progress' } : item, store, toolResultByCall, questionsByInvocation);
    })
    .filter((message): message is AgentChatMessage => message !== null));
}

/** Current member presentation over the existing typed terminal events. The
 * original store, tool results and model history remain untouched. */
function projectMemberDelegationStates(messages: AgentChatMessage[]): AgentChatMessage[] {
  const terminals = new Map<string, string>();
  const stoppedConversations = new Set<string>();
  const terminalSessions = new Map<string, Map<string, number>>();
  const startsBySession = new Map<string, Array<{ index: number; sequence: number }>>();
  const key = (value: unknown) => typeof value === 'string' ? value.replaceAll('-', '').toLowerCase() : '';
  const stoppedRuns = new Map(messages.filter(message => (message.sessionItem?.kind === 'run'
    && ['cancelled', 'killed'].includes(message.sessionItem.lifecycle)) || isAppliedRunCancel(message))
    .map(message => [key(agentChatMessageRunId(message)), agentChatMessageRunId(message)!]));
  const appliedStopRuns = new Set(messages.filter(isAppliedRunCancel).map(message => key(agentChatMessageRunId(message))));
  const stoppedParentByTask = new Map<string, string>();
  for (const message of messages) {
    const parent = stoppedRuns.get(key(agentChatMessageRunId(message)));
    if (parent && message.toolMemberSummary?.kind === 'delegation' && message.toolMemberSummary.taskId) {
      stoppedParentByTask.set(key(message.toolMemberSummary.taskId), parent);
    }
  }
  const runningReadStops = new Set(messages.filter(message => message.sessionItem?.kind === 'runtime_failure'
    && message.sessionItem.payload?.failure_code === 'identical_running_task_read')
    .map(message => key(agentChatMessageRunId(message))));
  // A delegated run may be recorded before its authorized task message. Its
  // sticky first sequence must not split the task into a preceding terminal
  // block and a new running placeholder (run20 step6). Keep storage untouched.
  messages = [...messages];
  for (const message of [...messages]) {
    const item = message.sessionItem;
    if (item?.kind !== 'run' || item.payload?.task_type !== 'delegation' || !('run_id' in item.scope)) continue;
    const runId = key(item.scope.run_id);
    const runIndex = messages.indexOf(message);
    const inputIndex = messages.findIndex(input => input.role === 'user'
      && key(input.sessionItem?.payload?.legacy_run_id || input.sessionItem?.payload?.target_run_id
        || recordValue(input.sessionItem?.payload?.metadata)?.runtime_task_id) === runId);
    if (inputIndex > runIndex) {
      messages.splice(runIndex, 1);
      messages.splice(inputIndex, 0, message);
    }
  }
  const terminal = (value: unknown) => ['completed', 'failed', 'error', 'killed', 'cancelled', 'canceled', 'blocked', 'skipped'].includes(String(value));
  const metadataOf = (message: AgentChatMessage) => message.threadItem?.metadata || message.sessionItem?.payload || {};
  const sequenceOf = (message: AgentChatMessage, index: number) => message.sessionItem?.last_sequence ?? message.threadItem?.sequence ?? index;
  const recordSessionTerminal = (session: string, task: string, sequence: number) => {
    if (!session || !task) return;
    const tasks = terminalSessions.get(session) || new Map<string, number>();
    tasks.set(task, Math.min(tasks.get(task) ?? Infinity, sequence));
    terminalSessions.set(session, tasks);
  };
  messages.forEach((message, index) => {
    const metadata = metadataOf(message);
    const status = metadata.status || message.eventStatus;
    const sequence = sequenceOf(message, index);
    const childSession = key(metadata.child_session_id);
    if (message.eventType === 'runtime_action_started' && metadata.action_kind === 'a2a_delegation' && childSession) {
      const starts = startsBySession.get(childSession) || [];
      starts.push({ index, sequence });
      startsBySession.set(childSession, starts);
    }
    if ((metadata.action_kind === 'a2a_delegation' || (message.eventType === 'child_session' && String(metadata.reason || '').startsWith('delegation_'))
      || message.sessionItem?.kind === 'a2a_delegation') && terminal(status)) {
      const task = key(metadata.runtime_task_id || metadata.task_id);
      if (task) terminals.set(task, String(status));
      if (task && childSession && ['killed', 'cancelled', 'canceled'].includes(String(status))) stoppedConversations.add(task);
      recordSessionTerminal(childSession, task, sequence);
    }
    const manifest = recordValue(metadata.result_manifest);
    for (const item of Array.isArray(manifest?.items) ? manifest.items : []) {
      if (item && ['delegation', 'a2a_delegation'].includes(item.task_type) && terminal(item.terminal_status)) {
        const task = key(item.source_run_id);
        terminals.set(task, item.terminal_status);
        recordSessionTerminal(key(item.child_session_id), task, sequence);
      }
    }
  });
  for (const message of messages) {
    const summary = message.toolMemberSummary;
    if (appliedStopRuns.has(key(agentChatMessageRunId(message))) && summary?.taskId
      && ['delegation', 'colleague_result'].includes(summary.kind) && summary.state === 'in_progress'
      && !terminals.has(key(summary.taskId))) terminals.set(key(summary.taskId), 'cancelled');
  }
  const foldedStarts = new Set<number>();
  const terminalAtStart = new Map<number, AgentChatMessage>();
  const movedTerminals = new Set<number>();
  for (const [session, starts] of startsBySession) {
    const sessionTerminals = terminalSessions.get(session) || new Map<string, number>();
    const pairedStarts = new Set<number>();
    const pairedTasks = new Set<string>();
    const foldStart = (index: number, terminalSequence: number, task?: string) => {
      foldedStarts.add(index);
      const terminalIndex = messages.findIndex((message, messageIndex) => key(metadataOf(message).child_session_id) === session
        && sequenceOf(message, messageIndex) === terminalSequence
        && (!task || key(metadataOf(message).runtime_task_id || metadataOf(message).task_id) === task)
        && ['runtime_action_completed', 'runtime_action_failed', 'child_session'].includes(message.eventType || ''));
      if (terminalIndex < 0 || movedTerminals.has(terminalIndex)) return false;
      // Keep the landed start-position pairing unless it would move a later
      // result ahead of the parent's already-delivered answer.
      if (messages.slice(index + 1, terminalIndex).some(isAssistantAnswer)) return true;
      terminalAtStart.set(index, messages[terminalIndex]);
      movedTerminals.add(terminalIndex);
      return true;
    };
    const orderedStarts = starts.sort((a, b) => a.sequence - b.sequence);
    for (const start of orderedStarts) {
      const metadata = metadataOf(messages[start.index]);
      const task = key(metadata.runtime_task_id || metadata.task_id);
      const sequence = sessionTerminals.get(task);
      if (sequence == null || sequence <= start.sequence || pairedTasks.has(task)) continue;
      if (!foldStart(start.index, sequence, task)) {
        foldedStarts.delete(start.index);
        continue;
      }
      pairedStarts.add(start.index);
      pairedTasks.add(task);
    }
    const ends = [...sessionTerminals].filter(([task]) => !pairedTasks.has(task)).map(([, sequence]) => sequence)
      .sort((a, b) => a - b);
    const covered: Array<{ index: number; terminalSequence: number }> = [];
    let nextTerminal = 0;
    // Preserve the landed parent-id/session FIFO fold for the unpaired rest.
    for (const start of orderedStarts.filter(start => !pairedStarts.has(start.index))) {
      while (nextTerminal < ends.length && ends[nextTerminal] <= start.sequence) nextTerminal++;
      // Reopen only pairs whose terminal could cover this later start.
      if (nextTerminal === ends.length) {
        while (covered.length && covered[covered.length - 1].terminalSequence >= start.sequence) covered.pop();
        break;
      }
      covered.push({ index: start.index, terminalSequence: ends[nextTerminal] });
      nextTerminal++;
    }
    covered.forEach(({ index, terminalSequence }) => foldStart(index, terminalSequence));
  }
  return messages.map((source, index) => {
    if (movedTerminals.has(index)) return null;
    let message = terminalAtStart.get(index) || source;
    if (foldedStarts.has(index) && !terminalAtStart.has(index)) return null;
    const metadata = metadataOf(message);
    const manifest = recordValue(metadata.result_manifest);
    const integration = message.eventType === 'agent_task_notification'
      && (metadata.runtime_result_integration_page === true || metadata.task_type === 'runtime_result_integration');
    const manifestParents = new Set<string>();
    for (const item of integration && Array.isArray(manifest?.items) ? manifest.items : []) {
      const parent = stoppedParentByTask.get(key(item.source_run_id));
      if (parent) manifestParents.add(parent);
    }
    const root = key(manifest?.root_runtime_task_id || metadata.root_runtime_task_id);
    const parent = integration
      ? root ? stoppedRuns.get(root) : manifestParents.size === 1 ? [...manifestParents][0] : undefined
      : ['runtime_action_failed', 'child_session'].includes(message.eventType || '')
        && ['killed', 'cancelled', 'canceled'].includes(String(metadata.status || message.eventStatus))
        ? stoppedParentByTask.get(key(metadata.runtime_task_id || metadata.task_id)) : undefined;
    // Group late stop evidence with its parent; keep every row and the
    // child's task identity, original sequence, status and details intact.
    if (parent) message = { ...message, eventRuntimeTaskId: parent,
      ...(message.threadItem ? { threadItem: { ...message.threadItem, run_id: parent } } : {}) };
    if (message.role === 'event' && (metadata.action_kind === 'a2a_delegation' || message.eventType === 'child_session')) {
      const status = terminals.get(key(metadata.runtime_task_id || metadata.task_id));
      if (!status) return message;
      if (message.eventType === 'runtime_action_started' && !key(metadata.child_session_id)) return null;
      const memberStatus = ['killed', 'canceled'].includes(status) ? 'cancelled' : status;
      return { ...message, eventStatus: memberStatus,
        ...(message.threadItem ? { threadItem: { ...message.threadItem, metadata: { ...metadata, status: memberStatus } } } : {}),
        ...(message.sessionItem ? { sessionItem: { ...message.sessionItem, payload: { ...metadata, status: memberStatus } } } : {}) };
    }
    const waitingRead = message.toolMemberSummary?.kind === 'colleague_result' && message.toolMemberSummary.state === 'in_progress';
    const legacyReader = !message.toolMemberSummary && ['check_async_task', 'task_output', 'list_async_tasks'].includes(message.toolName || '');
    if (message.role !== 'tool_call' || (!waitingRead && !legacyReader && !['delegate_to_agent', 'send_message_to_agent'].includes(message.toolName || ''))) return message;
    let taskIds: unknown[] = message.toolMemberSummary?.taskId ? [message.toolMemberSummary.taskId] : [];
    if (!taskIds.length) {
      try {
        const page = JSON.parse(message.toolRawResult || message.toolResult || '{}');
        const tasks = Array.isArray(page) ? page : [recordValue(page)?.task ?? page];
        taskIds = tasks.map(task => recordValue(task)?.task_id || recordValue(task)?.runtime_task_id);
      } catch { /* Compatibility records may have no typed task id. */ }
    }
    const statuses = taskIds.map(id => terminals.get(key(id)));
    if (!statuses.length || statuses.some(status => !status)) return message;
    const status = statuses.find(status => ['failed', 'error'].includes(status!))
      || statuses.find(status => status !== 'completed') || 'completed';
    if (waitingRead && runningReadStops.has(key(agentChatMessageRunId(message)))
      && ['check_async_task', 'task_output', 'list_async_tasks', 'read_runtime_result', 'check_subagent'].includes(message.toolName || '')) {
      // R26a: this check observed running. Keep that observation; the later
      // receipt only clears the current handoff indicator for its run.
      return { ...message, toolTaskTerminalStatus: status };
    }
    return { ...message, toolMemberSummary: { ...message.toolMemberSummary, kind: 'delegation',
      // The terminal colleague row owns the stop sentence across blocks,
      // including the frame before its linked child_session row arrives.
      ...(['killed', 'cancelled', 'canceled'].includes(status)
        && taskIds.some(id => stoppedConversations.has(key(id))) ? { errorClass: 'cancelled' } : {}),
      state: status === 'completed' ? 'done' : 'not_done', status: ['killed', 'canceled'].includes(status) ? 'cancelled' : status } };
  }).filter((message): message is AgentChatMessage => message !== null);
}

export function reconcileCanonicalPermissionReplay(
  replay: TranscriptReplayState,
  store: SessionEventStore | undefined,
): TranscriptReplayState {
  // A native permission item owns the same request throughout its lifecycle.
  // Retire only its legacy queue entry; event IDs differ across the two planes.
  const canonicalRequestIds = new Set(Object.values(store?.items || {})
    .filter((item) => item.kind === 'tool_permission').map((item) => item.id));
  const ownsRequest = (message: AgentChatMessage) => canonicalRequestIds.has(
    message.sessionPermissionRequest?.permission_request_id || '',
  );
  const pendingSessionPermissions = replay.pendingSessionPermissions.filter((message) => !ownsRequest(message));
  if (pendingSessionPermissions.length === replay.pendingSessionPermissions.length
    && !replay.messages.some(ownsRequest)) return replay;
  const messages = replay.messages.filter((message) => !ownsRequest(message));
  const nextPermission = pendingSessionPermissions[0];
  if (nextPermission && !messages.includes(nextPermission)) messages.push(nextPermission);
  return { ...replay, messages, pendingSessionPermissions };
}

/**
 * The single owner of the final visible mixed-plane composition: the union of
 * the compatibility replay messages and the canonical store projection,
 * identity-deduped (canonical projection wins a shared identity) and ordered
 * by authoritative event/item sequence with a stable arrival fallback. Both
 * hydration and the live transcript applier commit through this function —
 * neither plane may replace the whole visible list from its own projection.
 */
export function composeMixedPlaneSessionMessages(options: {
  store: SessionEventStore | undefined;
  compatibilityMessages: AgentChatMessage[];
  timeline: CompatibilityMessageTimeline;
}): AgentChatMessage[] {
  const { store, timeline } = options;
  const canonicalMessages = store ? projectSessionEventStoreToMessages(store) : [];
  const canonicalFinalRunIds = new Set(
    Object.values(store?.items || {})
      .filter((item) => (item.kind === 'assistant_final' && item.terminal)
        || (item.kind === 'run' && item.lifecycle === 'failed' && item.payload.task_type === 'delegation'))
      .map((item) => ('run_id' in item.scope ? item.scope.run_id : null))
      .filter((runId): runId is string => Boolean(runId)),
  );
  const canonicalItemIds = new Set(
    canonicalMessages.map((message) => message.sessionItem?.id).filter((id): id is string => Boolean(id)),
  );
  const canonicalIdentities = new Set(canonicalMessages.flatMap(messageIdentities));
  const compatibilityMessages = options.compatibilityMessages.filter((message) => {
    const identities = messageIdentities(message);
    // Identities a rejected stale terminal first materialized never enter the
    // active composition (their durable evidence stays in the replay).
    if (identities.some((identity) => timeline.excludedIdentities.has(identity))) return false;
    const legacyRunId = identities
      .map((identity) => timeline.legacyAssistantRunByIdentity.get(identity))
      .find((runId): runId is string => Boolean(runId));
    // During rolling migration the legacy ChatMessage projection and the
    // canonical assistant_final can both exist. The typed run binding—not text
    // similarity—makes the canonical final the sole render owner.
    if (legacyRunId && canonicalFinalRunIds.has(legacyRunId)) return false;
    // Cross-plane identity dedupe: a message materialized in the compatibility
    // replay that the canonical projection also owns renders once, from the
    // canonical projection.
    if (message.sessionItem?.id && canonicalItemIds.has(message.sessionItem.id)) return false;
    return !messageIdentities(message).some((identity) => canonicalIdentities.has(identity));
  });
  return projectMemberDelegationStates([...compatibilityMessages, ...canonicalMessages]
    .map((message, index) => ({
      message,
      index,
      sequence: message.sessionItem?.first_sequence
        ?? timeline.sequenceByIdentity.get(String(message.transcriptEventId || message.messageId || message.id || ''))
        ?? Number.MAX_SAFE_INTEGER,
    }))
    .sort((left, right) => left.sequence - right.sequence || left.index - right.index)
    .map(({ message }) => message));
}

export function hydrateSessionTranscriptEvents(
  events: ChatTranscriptEventPayload[],
  baselineSequence = 0,
): {
  store: SessionEventStore | undefined;
  messages: AgentChatMessage[];
  ui: SessionUiState;
  compatibilityTimeline: CompatibilityMessageTimeline;
} {
  let store: SessionEventStore | undefined;
  let compatibilityReplay = createEmptyTranscriptReplayState();
  let uiReplay = createEmptyTranscriptReplayState();
  const timeline = createCompatibilityMessageTimeline();

  const projectCompatibility = (projectionEvent: ChatTranscriptEventPayload) => {
    compatibilityReplay = applyTranscriptEvent(compatibilityReplay, projectionEvent);
    recordCompatibilityTimelineMessages(timeline, projectionEvent, compatibilityReplay.messages);
  };

  for (const event of events) {
    const consumed = consumeSessionEnvelope(event, store, baselineSequence);
    if (consumed.store) store = consumed.store;
    // Application ledger gate: a session envelope projects only when its
    // transition actually applied it (contiguous cursor advancement).
    // Gap-buffered, consistency-conflicted, duplicate, late, and
    // recovery-held envelopes all report null application and project zero
    // times. Raw non-envelope legacy frames keep their direct projection
    // contract (they carry no application ledger).
    if (consumed.sessionEnvelope && !consumed.application) continue;

    const uiEvents: ChatTranscriptEventPayload[] = [];
    if (!consumed.sessionEnvelope) {
      uiEvents.push(consumed.projectionEvent);
    } else {
      if (!consumed.canonical && consumed.application?.compatibilityApplied) {
        uiEvents.push(consumed.projectionEvent);
      }
      for (const canonical of consumed.application?.canonicalEvents || []) {
        const projection = canonicalRuntimeProjectionEvent(canonical, store);
        if (projection) uiEvents.push(projection);
      }
      for (const drained of consumed.application?.compatibilityEvents || []) {
        uiEvents.push(compatibilityProjectionEvent(drained));
      }
    }
    for (const uiEvent of uiEvents.sort(
      (left, right) => Number(left.sequence ?? 0) - Number(right.sequence ?? 0),
    )) {
      uiReplay = applyTranscriptEvent(uiReplay, uiEvent);
    }

    if (!consumed.canonical) {
      // Total ascending event sequence: the compatibility carrier (lowest
      // sequence of the transition) projects before its drained buffered
      // envelopes.
      if (!consumed.sessionEnvelope || consumed.application?.compatibilityApplied) {
        projectCompatibility(consumed.projectionEvent);
      }
    }
    // Compatibility envelopes drained by either carrier kind own exactly one
    // projection each, in sequence order; their own later appearances in the
    // input are duplicates and hit the gate above.
    for (const drained of consumed.application?.compatibilityEvents || []) {
      projectCompatibility(compatibilityProjectionEvent(drained));
    }
  }

  compatibilityReplay = reconcileCanonicalPermissionReplay(compatibilityReplay, store);
  return {
    store,
    messages: composeMixedPlaneSessionMessages({
      store,
      compatibilityMessages: compatibilityReplay.messages,
      timeline,
    }),
    ui: uiReplay.ui,
    compatibilityTimeline: timeline,
  };
}

/**
 * Reduce only typed lifecycle facts that own the whole run's visible phase.
 * Native assistant items may complete in the middle of a run, so they never
 * settle the Session. Legacy-adapted assistant terminals remain the explicit
 * compatibility exception because that path has no later run terminal item.
 */
export function canonicalRuntimeProjectionEvent(
  event: SessionEventV2,
  store?: SessionEventStore,
): ChatTranscriptEventPayload | null {
  let eventType: string | null = null;
  if (event.item_kind === 'run' && ((event.lifecycle === 'waiting'
    && event.payload.reason_code === 'tool_permission_required') || (event.lifecycle === 'completed'
    && event.payload.reason_code === 'company_approval_required'))) {
    return { id: event.event_id, sequence: event.sequence, event_type: 'phase', phase: 'awaiting_approval' };
  }
  if (isAppliedCancelEvent(event, store)) {
    eventType = 'run_cancelled';
  } else if (event.item_kind === 'run') {
    eventType = event.kind;
  } else if (
    event.item_kind === 'runtime_failure'
    && event.lifecycle === 'recorded'
    && event.scope.level === 'run'
  ) {
    eventType = 'error';
  } else if (isLegacyAssistantTerminalItem(event.item_kind, event.lifecycle, event.payload)) {
    eventType = event.lifecycle === 'completed'
      ? 'assistant_message'
      : event.lifecycle === 'failed'
        ? 'error'
        : 'run_cancelled';
  }
  if (!eventType) return null;
  return {
    id: event.event_id,
    sequence: event.sequence,
    event_type: eventType,
    run_id: event.scope.level === 'run' || event.scope.level === 'round'
      ? event.scope.run_id
      : null,
  };
}

function canonicalMessageRunId(message: AgentChatMessage): string | null {
  const scope = message.sessionItem?.scope;
  if (!scope || scope.level === 'session' || scope.level === 'turn') return null;
  return scope.run_id || null;
}

function isRenderedAssistantAnswer(message: AgentChatMessage): boolean {
  if (message.role !== 'assistant' || !message.content?.trim()) return false;
  if (message.sessionItem) {
    return message.sessionItem.kind === 'assistant_final' && message.sessionItem.terminal;
  }
  if (message.eventType === 'assistant_message' || message.eventType === 'assistant_final') return true;
  if (message.eventType?.startsWith('assistant_')) return false;
  return true;
}

function messagesShareIdentity(left: AgentChatMessage, right: AgentChatMessage): boolean {
  if (left.sessionItem?.id && right.sessionItem?.id && left.sessionItem.id === right.sessionItem.id) return true;
  const rightIdentities = new Set(messageIdentities(right));
  return messageIdentities(left).some((identity) => rightIdentities.has(identity));
}

/**
 * Seal one live run without rebuilding the whole Session from a locally
 * retained transcript array. Live transport and automatic older-history
 * hydration are intentionally independent, so that array may contain a
 * truthful gap while the newest suffix is already current. The visible live
 * process is therefore retained and the canonical assistant_final becomes the
 * single terminal render owner.
 */
export function mergeCanonicalTerminalMessages(
  previous: AgentChatMessage[],
  canonical: AgentChatMessage[],
  terminalRunId: string | null,
): AgentChatMessage[] {
  const runStates = new Map(canonical.filter(message => message.sessionItem?.kind === 'run' || isAppliedRunCancel(message))
    .map(message => [message.sessionItem!.id, message]));
  previous = previous.map(message => runStates.get(message.sessionItem?.id || '') || message);
  let latestUserIndex = -1;
  for (let index = previous.length - 1; index >= 0; index -= 1) {
    if (previous[index]?.role === 'user') {
      latestUserIndex = index;
      break;
    }
  }

  const prefix = latestUserIndex >= 0 ? previous.slice(0, latestUserIndex + 1) : [];
  const liveTail = latestUserIndex >= 0 ? previous.slice(latestUserIndex + 1) : previous;
  const canonicalRun = terminalRunId
    ? canonical.filter((message) => (
      // Compatibility-plane messages carry no canonical run binding; a
      // terminal seal bound to one run must not drop them from the union.
      !message.sessionItem || canonicalMessageRunId(message) === terminalRunId
    ))
    : canonical;
  // X2 C: only the terminal run's own answer may move to the tail. An earlier
  // run's answer inside the retained live tail keeps its event-sequence
  // position — re-appending it below the newer run's content would reorder a
  // finished paragraph under a later failure card and duplicate its bytes.
  const answerBelongsToTerminalRun = (message: AgentChatMessage): boolean => {
    if (!terminalRunId) return true;
    // X2 r2 C: decide the run with the full identity chain (session item
    // scope, runtime task id, thread item run id) so a legacy answer frame
    // carrying an earlier run's id keeps its position instead of moving below
    // the terminal run's content.
    const runId = agentChatMessageRunId(message);
    return runId == null || isSameSessionRunId(runId, terminalRunId);
  };
  const canonicalFinal = [...canonicalRun].reverse().find((message) => isRenderedAssistantAnswer(message) && answerBelongsToTerminalRun(message));
  const liveFinal = [...liveTail].reverse().find((message) => isRenderedAssistantAnswer(message) && answerBelongsToTerminalRun(message));
  const terminalAnswer = [canonicalFinal, liveFinal].find((candidate) => (
    candidate && !prefix.some((existing) => messagesShareIdentity(existing, candidate))
  ));
  const process = liveTail.filter((message) => !isRenderedAssistantAnswer(message)
    || !terminalAnswer
    || (!answerBelongsToTerminalRun(message) && !messagesShareIdentity(message, terminalAnswer)));

  for (const message of canonicalRun) {
    if (isRenderedAssistantAnswer(message) || message.role === 'user') continue;
    if (process.some((existing) => messagesShareIdentity(existing, message))) continue;
    // A historical compatibility item already sealed in the prefix must not
    // be re-appended to the live process by a later run's terminal merge —
    // identity dedupe across the whole visible list, never text similarity.
    if (prefix.some((existing) => messagesShareIdentity(existing, message))) continue;
    process.push(message);
  }

  return projectMemberDelegationStates(terminalAnswer ? [...prefix, ...process, terminalAnswer] : [...prefix, ...process]);
}

function runtimeFailureRunIdOf(envelope: SessionEventV2): string | null {
  // Only a run-scoped runtime_failure with a nonempty authoritative run_id
  // seals the run.  Session/turn/round scopes carry no whole-run terminal
  // authority — no null-id fallback for this event.
  return envelope.scope.level === 'run'
    && typeof (envelope.scope as { run_id?: unknown }).run_id === 'string'
    && ((envelope.scope as { run_id: string }).run_id || '').trim()
    ? (envelope.scope as { run_id: string }).run_id
    : null;
}

const TERMINAL_RUN_LIFECYCLES = new Set(['completed', 'failed', 'cancelled', 'needs_reconciliation']);

/**
 * The web-chat assistant_message finalizer settles the RuntimeTask and its
 * transcript event is the turn's last canonical witness on the live tail —
 * no run.completed item event follows on that path. Legacy-adapted envelopes
 * carry the typed `payload.legacy` marker from the backend serializer, so the
 * terminal assistant item itself is the run-terminal witness. Native V2
 * turns are excluded: their assistant items complete per message mid-run and
 * run terminality is owned by the `run` item lifecycle.
 */
export function isLegacyAssistantTerminalItem(
  itemKind: string,
  lifecycle: string,
  payload: Record<string, unknown>,
): boolean {
  return itemKind.startsWith('assistant_')
    && TERMINAL_RUN_LIFECYCLES.has(lifecycle)
    && payload.legacy === true;
}

function isAppliedCancelEvent(event: SessionEventV2, store?: SessionEventStore): boolean {
  const payload = store?.items[event.item_id]?.payload || event.payload;
  return event.item_kind === 'control_input' && event.lifecycle === 'applied' && payload.kind === 'cancel_run'
    && isSameSessionRunId(runTerminalRunIdOf(event), String(payload.expected_run_id || ''));
}

function isRunTerminalEvent(envelope: SessionEventV2, store?: SessionEventStore): boolean {
  return (envelope.item_kind === 'run'
    && TERMINAL_RUN_LIFECYCLES.has(envelope.lifecycle))
    || isAppliedCancelEvent(envelope, store)
    // The canonical runtime_failure terminal event is the run-scoped terminal
    // witness of the web-chat provider-failure path; it seals the run exactly
    // like a run.failed lifecycle item.
    || (envelope.item_kind === 'runtime_failure' && envelope.lifecycle === 'recorded' && runtimeFailureRunIdOf(envelope) !== null)
    // Legacy-adapted assistant terminals are the turn-terminal witness of the
    // web-chat finalizer path — same acceptance set as the projector effects
    // (a null scope run binding keeps the legacy clear-active-run behavior).
    || isLegacyAssistantTerminalItem(
      String(envelope.item_kind || ''),
      String(envelope.lifecycle || ''),
      (envelope.payload && typeof envelope.payload === 'object' ? envelope.payload : {}) as Record<string, unknown>,
    );
}

function isTerminalMetadataOnlyEvent(envelope: SessionEventV2): boolean {
  return (envelope.item_kind === 'turn'
    && ['completed', 'failed', 'cancelled'].includes(envelope.lifecycle))
    || (envelope.item_kind === 'run_outcome'
      && envelope.lifecycle === 'terminal_committed');
}

function runTerminalRunIdOf(envelope: SessionEventV2): string | null {
  return envelope.scope.level !== 'session' && envelope.scope.level !== 'turn'
    ? envelope.scope.run_id
    : null;
}

export function projectCanonicalSessionSnapshot(
  event: ChatTranscriptEventPayload,
  store: SessionEventStore,
): {
  messages: AgentChatMessage[];
  projectMessages: boolean;
  terminal: boolean;
  runTerminal: boolean;
  runId: string | null;
} {
  const envelope = event as unknown as SessionEventV2;
  const runTerminal = isRunTerminalEvent(envelope, store);
  const messages = projectSessionEventStoreToMessages(store);
  return {
    messages,
    projectMessages: !isTerminalMetadataOnlyEvent(envelope),
    terminal: runTerminal,
    runTerminal,
    runId: runTerminal ? runTerminalRunIdOf(envelope) : null,
  };
}

export function applyCanonicalSessionSnapshot(options: {
  events: SessionEventV2[];
  store: SessionEventStore;
  active: boolean;
  onTranscript: () => void;
  onActivity: () => void;
  onTerminal: (runId: string | null, event: SessionEventV2) => boolean | void;
  onMessages: (messages: AgentChatMessage[], terminal: boolean, runId: string | null) => void;
}): void {
  options.onTranscript();
  options.onActivity();
  // Terminal semantics belong to each applied event, never only the carrier:
  // a gap close drains buffered terminals whose side effects were held back.
  // The stale-run guard stays per event — onTerminal reports acceptance, and
  // a stale old-run terminal may enter the durable projection but never seals
  // or replaces the active newer run's tail. The message merge binds to the
  // LATEST ACCEPTED terminal only: a later rejected stale terminal must never
  // retarget a binding an earlier terminal already earned.
  let anyTerminalAccepted = false;
  let acceptedTerminalRunId: string | null = null;
  for (const event of options.events) {
    if (!isRunTerminalEvent(event, options.store)) continue;
    const runId = runTerminalRunIdOf(event);
    const terminalEvent = isAppliedCancelEvent(event, options.store)
      ? { ...event, payload: { ...event.payload, kind: 'cancel_run' } } : event;
    if (options.onTerminal(runId, terminalEvent) === false) continue;
    anyTerminalAccepted = true;
    acceptedTerminalRunId = runId;
  }
  if (options.active && !options.events.every(isTerminalMetadataOnlyEvent)) {
    // A metadata-only terminal event (turn/run_outcome) changes no renderable
    // item; a transition made only of them keeps the message projection.
    options.onMessages(
      projectSessionEventStoreToMessages(options.store),
      anyTerminalAccepted,
      acceptedTerminalRunId,
    );
  }
}

function transitionApplicationOf(
  nextStore: SessionEventStore | undefined,
  previousStore: SessionEventStore | undefined,
): SessionTranscriptApplication | null {
  // A same-identity store return carries a stale lastTransition from an
  // earlier transition — only a changed store owns a fresh report. Empty
  // transitions (duplicate, late, recovery hold, buffered-only, ignored)
  // report no application.
  if (!nextStore || nextStore === previousStore) return null;
  const { appliedEvents, appliedCompatibilityEvents, compatibilityApplied } = nextStore.lastTransition;
  return appliedEvents.length > 0 || appliedCompatibilityEvents.length > 0 || compatibilityApplied
    ? { canonicalEvents: appliedEvents, compatibilityEvents: appliedCompatibilityEvents, compatibilityApplied }
    : null;
}

/** Legacy projection event of a compatibility envelope — the single owner of
 * that mapping for carriers and drained buffered envelopes alike. */
export function compatibilityProjectionEvent(event: SessionCompatibilityEvent): ChatTranscriptEventPayload {
  const envelope = event as unknown as Record<string, unknown>;
  const payload = recordValue(envelope.payload) || {};
  // The envelope's transport `reason` (e.g. 'unmapped_legacy_kind') is
  // delivery bookkeeping, never the event's own reason. The legacy projector
  // flattens the frame into thread-item metadata, so keeping it would shadow
  // the payload's real reason (e.g. 'delegation_terminal') and break the
  // typed delegation terminal detection for every compatibility event.
  const { reason: _transportReason, ...envelopeFields } = envelope;
  void _transportReason;
  const sourceAccess = sourceAccessHold(payload);
  if (sourceAccess) {
    const operational = ['compaction_skipped', 'model_route', 'context_window_status', 'provider_call_ledger']
      .includes(String(envelope.legacy_event_type));
    return { id: event.event_id, sequence: event.sequence,
      event_type: operational ? String(envelope.legacy_event_type) : 'source_access_notice',
      content: 'Some source content is not available to this reader.',
      metadata: { status: sourceAccess.status, code: sourceAccess.code, retryable: sourceAccess.retryable } };
  }
  const occurredAt = typeof envelope.occurred_at === 'string' && envelope.occurred_at.trim()
    ? envelope.occurred_at.trim()
    : typeof envelope.created_at === 'string' && envelope.created_at.trim()
      ? envelope.created_at.trim()
      : undefined;
  return {
    ...(envelopeFields as unknown as ChatTranscriptEventPayload),
    id: String(envelope.event_id || ''),
    event_type: String(envelope.legacy_event_type || ''),
    // Compatibility envelopes use the Session V2 `occurred_at` clock while
    // the legacy projector consumes `created_at`. Preserve that mechanical
    // event timestamp so a reload ends the visible run at the durable
    // assistant terminal instead of the earlier answer snapshot.
    created_at: occurredAt,
    ...(typeof payload.legacy_run_id === 'string' && payload.legacy_run_id.trim()
      ? { run_id: payload.legacy_run_id.trim() }
      : {}),
    content: sessionPayloadContent(payload),
    parts: Array.isArray(payload.parts) ? payload.parts as Array<Record<string, unknown>> : [],
    metadata: {
      ...(recordValue(payload.metadata) || {}),
      // X3: keep the backend's typed member-tool summary reachable for the
      // legacy projector, which reads it from event.metadata.
      ...(memberToolSummaryFromRecord(payload.member_summary)
        ? { member_summary: payload.member_summary as Record<string, unknown> }
        : {}),
    },
  };
}

export function consumeSessionEnvelope(
  event: ChatTranscriptEventPayload,
  previousStore: SessionEventStore | undefined,
  baselineSequence: number,
): ConsumedSessionEnvelope {
  const envelope = event as unknown as Record<string, unknown>;
  if (envelope.schema === 'hive.session_event' && envelope.schema_version === 2) {
    const store = reduceSessionEvent(
      previousStore || createSessionEventStore(baselineSequence),
      event as unknown as SessionEventV2,
    );
    return {
      store,
      projectionEvent: event,
      sessionEnvelope: true,
      canonical: true,
      application: transitionApplicationOf(store, previousStore),
    };
  }
  if (envelope.schema !== 'hive.session_event_compatibility' || envelope.schema_version !== 1) {
    return { store: previousStore, projectionEvent: event, sessionEnvelope: false, canonical: false, application: null };
  }

  const store = reduceSessionCompatibilityEvent(
    previousStore || createSessionEventStore(baselineSequence),
    event as unknown as SessionCompatibilityEvent,
  );
  return {
    store,
    projectionEvent: compatibilityProjectionEvent(event as unknown as SessionCompatibilityEvent),
    sessionEnvelope: true,
    canonical: false,
    application: transitionApplicationOf(store, previousStore),
  };
}
