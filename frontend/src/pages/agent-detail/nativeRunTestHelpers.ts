// Test helper: native Session V2 events, projected exactly as production does it
// (consumeSessionEnvelope -> projectSessionEventStoreToMessages), so a test sees the
// message shape the real conversation has and not a hand-built legacy runtime_step.
import type { AgentChatMessage, ChatTranscriptEventPayload } from './chatRuntime';
import { consumeSessionEnvelope, projectSessionEventStoreToMessages } from './sessionEventConsumer';
import type { SessionEventStore, SessionEventV2 } from '../session-workbench/sessionEventStore';

export const NATIVE_DAY = '2026-11-29';

export function nativeEvent(sequence: number, at: string, fields: Partial<SessionEventV2>): SessionEventV2 {
  return {
    schema: 'hive.session_event',
    schema_version: 2,
    event_id: `event-${sequence}`,
    sequence,
    ordinal: sequence - 1,
    tenant_id: 'tenant-1',
    scope: { level: 'round', session_id: 'session-1', thread_id: 'session-1', turn_id: 'turn-1', run_id: 'run-1', round_id: 'round-1' },
    item_id: `item-${sequence}`,
    item_kind: 'assistant_text',
    kind: 'assistant_text.completed',
    lifecycle: 'completed',
    payload_schema: 'hive.session.payload.assistant_text.completed.v2',
    actor: { type: 'assistant' },
    visibility: { audience: 'direct_user' },
    payload: {},
    occurred_at: `${NATIVE_DAY}T${at}Z`,
    persisted_at: `${NATIVE_DAY}T${at}Z`,
    ...fields,
  };
}

export function nativeRunEvent(sequence: number, at: string, lifecycle: 'running' | 'completed' | 'cancelled' | 'failed', fields: Partial<SessionEventV2> = {}): SessionEventV2 {
  return nativeEvent(sequence, at, {
    item_id: 'run-item', item_kind: 'run', kind: `run.${lifecycle}`, lifecycle,
    payload_schema: `hive.session.payload.run.${lifecycle}.v2`, actor: { type: 'system' },
    scope: { level: 'run', session_id: 'session-1', thread_id: 'session-1', turn_id: 'turn-1', run_id: 'run-1' },
    payload: { started_at: `${NATIVE_DAY}T01:00:00Z` }, ...fields,
  });
}

/** One tool call and its result, as the backend emits them: the call item at `callAt`, the result item
 * at `resultAt` (omit it for a call that has not returned). `resultPayload` is the result's payload. */
export function nativeToolPair(options: {
  sequence: number;
  callAt: string;
  resultAt?: string;
  tool: string;
  args?: Record<string, unknown>;
  resultPayload?: Record<string, unknown>;
}): SessionEventV2[] {
  const { sequence, callAt, resultAt, tool, args = {}, resultPayload = {} } = options;
  const invocation = `inv-${sequence}`;
  const call = nativeEvent(sequence, callAt, {
    item_id: `call-${sequence}`, item_kind: 'tool_call', invocation_id: invocation,
    kind: resultAt ? 'tool_call.completed' : 'tool_call.progress',
    lifecycle: resultAt ? 'completed' : 'progress',
    payload_schema: `hive.session.payload.tool_call.${resultAt ? 'completed' : 'progress'}.v2`,
    actor: { type: 'tool' },
    payload: { tool_name: tool, args, invocation_id: invocation, outcome: resultAt ? 'success' : undefined },
  });
  if (!resultAt) return [call];
  const result = nativeEvent(sequence + 1, resultAt, {
    item_id: `result-${sequence}`, item_kind: 'tool_result', invocation_id: invocation,
    kind: 'tool_result.completed', lifecycle: 'completed',
    payload_schema: 'hive.session.payload.tool_result.completed.v2', actor: { type: 'tool' },
    payload: { tool_name: tool, invocation_id: invocation, outcome: 'success', content: '', ...resultPayload },
  });
  return [call, result];
}

export function projectNative(events: SessionEventV2[]): AgentChatMessage[] {
  let store: SessionEventStore | undefined;
  for (const event of events) {
    store = consumeSessionEnvelope(event as unknown as ChatTranscriptEventPayload, store, 0).store;
  }
  if (!store) throw new Error('native_fixture_created_no_store');
  return projectSessionEventStoreToMessages(store);
}
