import type { ChatTransportPhase } from './chatTransportRecovery';

export type SessionTransportState = {
  phase: ChatTransportPhase;
  attempt: number;
  everReady: boolean;
  connectionAttemptId?: string;
  subscriptionId?: string;
};

export type SessionProjectionSyncState = {
  phase: 'hydrating' | 'catching_up' | 'current' | 'gap_detected' | 'stale';
  highestContiguousSequence: number;
  serverLastCommittedSequence?: number;
};

export type SessionConnectionState = {
  transport: SessionTransportState;
  projection: SessionProjectionSyncState;
};

export type SessionReadyFrame = {
  subscriptionId: string;
  acceptedAfterSequence: number;
  lastCommittedSequence: number;
  connectionAttemptId: string;
  cursorMode: 'resume' | 'live_tail';
};

export function buildSessionSubscribeMessage(
  sessionId: string,
  afterSequence: number | null,
  connectionAttemptId: string,
): Record<string, string | number> {
  const message: Record<string, string | number> = {
    type: 'session.subscribe',
    session_id: sessionId,
    after_sequence: afterSequence == null ? 0 : Math.max(0, Math.floor(afterSequence)),
    schema_version: 2,
    connection_attempt_id: connectionAttemptId,
  };
  if (afterSequence == null) message.cursor_mode = 'live_tail';
  return message;
}

export function parseSessionReady(
  value: unknown,
  expectedSessionId: string,
  expectedConnectionAttemptId: string,
  expectedAfterSequence: number | null,
): SessionReadyFrame {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('invalid_session_ready');
  }
  const frame = value as Record<string, unknown>;
  if (frame.type !== 'session.ready' || frame.schema_version !== 2) {
    throw new Error('invalid_session_ready');
  }
  if (frame.session_id !== expectedSessionId) throw new Error('session_ready_session_mismatch');
  if (frame.connection_attempt_id !== expectedConnectionAttemptId) {
    throw new Error('session_ready_attempt_mismatch');
  }
  const subscriptionId = typeof frame.subscription_id === 'string' ? frame.subscription_id : '';
  const acceptedAfterSequence = Number(frame.accepted_after_sequence);
  const lastCommittedSequence = Number(frame.last_committed_sequence);
  if (
    !subscriptionId
    || !Number.isSafeInteger(acceptedAfterSequence)
    || acceptedAfterSequence < 0
    || !Number.isSafeInteger(lastCommittedSequence)
    || lastCommittedSequence < acceptedAfterSequence
  ) {
    throw new Error('invalid_session_ready');
  }
  const cursorMode = expectedAfterSequence == null ? 'live_tail' : 'resume';
  if (
    (cursorMode === 'resume' && acceptedAfterSequence !== expectedAfterSequence)
    || (cursorMode === 'live_tail' && acceptedAfterSequence !== lastCommittedSequence)
  ) {
    throw new Error('session_ready_cursor_mismatch');
  }
  return {
    subscriptionId,
    acceptedAfterSequence,
    lastCommittedSequence,
    connectionAttemptId: expectedConnectionAttemptId,
    cursorMode,
  };
}

export function createSessionConnectionState(
  highestContiguousSequence = 0,
): SessionConnectionState {
  return {
    transport: { phase: 'initializing', attempt: 0, everReady: false },
    projection: {
      phase: 'hydrating',
      highestContiguousSequence,
    },
  };
}

/**
 * v3 w2: 'initializing' is the first attempt while it is still going well, and the member sees nothing for it. Once
 * the connection was ready, or an attempt has failed or stalled (any other phase), every further attempt is a
 * reconnect: it keeps its banner, its reconnect button and the polling fallback instead of hiding them again.
 */
export function retryPhase(transport: SessionTransportState): ChatTransportPhase {
  return transport.everReady || transport.phase !== 'initializing' ? 'reconnecting' : 'initializing';
}

export function beginConnectionAttempt(
  state: SessionConnectionState,
  connectionAttemptId: string,
): SessionConnectionState {
  const attempt = state.transport.attempt + 1;
  return {
    ...state,
    transport: {
      phase: retryPhase(state.transport),
      attempt,
      everReady: state.transport.everReady,
      connectionAttemptId,
    },
    projection: {
      ...state.projection,
      phase: state.transport.everReady ? 'catching_up' : 'hydrating',
    },
  };
}

export function receiveSessionReady(
  state: SessionConnectionState,
  connectionAttemptId: string,
  subscriptionId: string,
  serverLastCommittedSequence: number,
): SessionConnectionState {
  if (state.transport.connectionAttemptId !== connectionAttemptId) return state;
  const current = state.projection.highestContiguousSequence >= serverLastCommittedSequence;
  return {
    transport: {
      phase: 'connected',
      attempt: state.transport.attempt,
      everReady: true,
      connectionAttemptId,
      subscriptionId,
    },
    projection: {
      ...state.projection,
      phase: current ? 'current' : 'catching_up',
      serverLastCommittedSequence,
    },
  };
}

export function observeHighestContiguousSequence(
  state: SessionConnectionState,
  highestContiguousSequence: number,
  projectionPhase?: SessionProjectionSyncState['phase'],
): SessionConnectionState {
  const serverSequence = state.projection.serverLastCommittedSequence;
  const phase = projectionPhase === 'gap_detected' || projectionPhase === 'stale'
    ? projectionPhase
    : serverSequence !== undefined && highestContiguousSequence >= serverSequence
      ? 'current'
      : state.transport.everReady
        ? 'catching_up'
        : 'hydrating';
  return {
    ...state,
    projection: {
      ...state.projection,
      phase,
      highestContiguousSequence,
    },
  };
}

export function connectionClosed(
  state: SessionConnectionState,
  connectionAttemptId: string,
  shouldReconnect: boolean,
): SessionConnectionState {
  if (state.transport.connectionAttemptId !== connectionAttemptId) return state;
  return {
    ...state,
    transport: {
      phase: shouldReconnect ? 'reconnecting' : 'offline',
      attempt: state.transport.attempt,
      everReady: state.transport.everReady,
      connectionAttemptId,
    },
  };
}

export function connectionFailed(
  state: SessionConnectionState,
  connectionAttemptId: string,
  phase: 'degraded' | 'offline' | 'auth_failed',
): SessionConnectionState {
  if (state.transport.connectionAttemptId !== connectionAttemptId) return state;
  return {
    ...state,
    transport: {
      ...state.transport,
      phase,
    },
  };
}

/** The attempt has not become ready in time: it is no longer a quiet first attempt, it is a connection that is failing. */
export function connectionNotReady(
  state: SessionConnectionState,
  connectionAttemptId: string,
): SessionConnectionState {
  if (state.transport.connectionAttemptId !== connectionAttemptId || state.transport.phase !== 'initializing') return state;
  return { ...state, transport: { ...state.transport, phase: 'reconnecting' } };
}
