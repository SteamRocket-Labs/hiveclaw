// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (_key: string, fallback?: string) => fallback || _key }),
}));

import { CHAT_TRANSPORT_READY_TIMEOUT_MS } from './chatTransportRecovery';
import { SessionTransportStatus } from './SessionTransportStatus';
import { useSessionTransportController } from './useSessionTransportController';

// v3 w2 (item 6): the quiet "initializing" of a first live connection must end when that connection fails or stalls,
// or a member whose WebSocket never comes up sees no banner, no reconnect button and no polling fallback.

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  readyState = FakeWebSocket.CONNECTING;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  constructor(public url: string) { FakeWebSocket.instances.push(this); }
  send(data: string) { this.sent.push(data); }
  close(code = 1000) {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code });
  }
  open() { this.readyState = FakeWebSocket.OPEN; this.onopen?.(); }
  fail(code = 1006) { this.readyState = FakeWebSocket.CLOSED; this.onclose?.({ code }); }
  ready() {
    const subscribe = JSON.parse(this.sent[this.sent.length - 1]);
    this.onmessage?.({ data: JSON.stringify({
      type: 'session.ready', schema_version: 2, session_id: 's1', connection_attempt_id: subscribe.connection_attempt_id,
      subscription_id: 'sub-1', accepted_after_sequence: 0, last_committed_sequence: 0,
    }) });
  }
}

const session = { id: 's1' };
const options = () => ({
  enabled: true, agentId: 'agent-1', token: 'token', activeSession: session, writableSession: true, readableSession: true,
  isRunActive: () => false, shouldKeepalive: () => false, getHighestContiguousSequence: () => 0,
  getLiveSubscriptionCursor: () => null, getProjectionPhase: () => undefined, needsProjectionRecovery: () => false,
  onAgentExpired: vi.fn(), onSocketDisposed: vi.fn(),
  callbacks: { onBackfill: vi.fn(async () => 0), onLiveTailReady: vi.fn(), onDisconnected: vi.fn(), onMessage: vi.fn() },
});

function Harness() {
  const transport = useSessionTransportController(options());
  return (
    <SessionTransportStatus phase={transport.transportPhase} attempt={transport.transportReconnectAttempt}
      onReconnect={transport.reconnectActiveTransport} />
  );
}

const banner = () => screen.queryByTestId('session-transport-status');

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', FakeWebSocket);
  FakeWebSocket.instances = [];
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('first live connection', () => {
  it('shows nothing while the first attempt is going well, and nothing once it is ready', () => {
    render(<Harness />);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(banner()).toBeNull();
    act(() => FakeWebSocket.instances[0].open());
    act(() => FakeWebSocket.instances[0].ready());
    expect(banner()).toBeNull();
    // A ready connection is not told off for being slow afterwards.
    act(() => { vi.advanceTimersByTime(CHAT_TRANSPORT_READY_TIMEOUT_MS * 2); });
    expect(banner()).toBeNull();
  });

  it('shows the reconnecting banner and its button when the first attempt fails', () => {
    render(<Harness />);
    act(() => FakeWebSocket.instances[0].fail());
    expect(banner()?.getAttribute('data-transport-phase')).toBe('reconnecting');
    expect(screen.getByTestId('session-transport-reconnect')).toBeTruthy();
  });

  it('shows the banner when the first attempt is not ready within the timeout', () => {
    render(<Harness />);
    act(() => FakeWebSocket.instances[0].open());
    act(() => { vi.advanceTimersByTime(CHAT_TRANSPORT_READY_TIMEOUT_MS - 1); });
    expect(banner()).toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    expect(banner()?.getAttribute('data-transport-phase')).toBe('reconnecting');
    expect(screen.getByTestId('session-transport-reconnect')).toBeTruthy();
  });

  it('keeps the banner when the socket was ready late', () => {
    render(<Harness />);
    act(() => { vi.advanceTimersByTime(CHAT_TRANSPORT_READY_TIMEOUT_MS); });
    expect(banner()).not.toBeNull();
    act(() => FakeWebSocket.instances[0].open());
    act(() => FakeWebSocket.instances[0].ready());
    expect(banner()).toBeNull();
  });

  it('does not hide the banner again when the retry starts', () => {
    render(<Harness />);
    act(() => FakeWebSocket.instances[0].fail());
    // The first retry is due after 1-2 s.
    act(() => { vi.advanceTimersByTime(2_000); });
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(FakeWebSocket.instances[1].readyState).toBe(FakeWebSocket.CONNECTING);
    expect(banner()?.getAttribute('data-transport-phase')).toBe('reconnecting');
  });

  it('does not hide a state that is still failing when the member presses reconnect', () => {
    render(<Harness />);
    act(() => FakeWebSocket.instances[0].fail());
    fireEvent.click(screen.getByTestId('session-transport-reconnect'));
    expect(FakeWebSocket.instances.length).toBeGreaterThanOrEqual(2);
    expect(banner()?.getAttribute('data-transport-phase')).toBe('reconnecting');
    expect(screen.getByTestId('session-transport-reconnect')).toBeTruthy();
  });
});
