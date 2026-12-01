import { describe, expect, it } from 'vitest';

import {
  buildNewSessionDraftNavigation,
  createDraftChatSession,
  dropUntouchedDraftText,
  readNewSessionDraftRequest,
} from './newSessionNavigation';

describe('new Session draft navigation', () => {
  it('binds one opaque request to the exact target agent', () => {
    const navigation = buildNewSessionDraftNavigation('agent/with space');

    expect(navigation.to).toBe('/agents/agent%2Fwith%20space#chat');
    expect(readNewSessionDraftRequest(navigation.state, 'agent/with space')).toEqual({
      agentId: 'agent/with space',
      requestId: navigation.state.newSessionDraft.request_id,
    });
    expect(navigation.state.newSessionDraft.request_id).not.toBe('');
  });

  it('rejects malformed and cross-agent navigation authority', () => {
    const navigation = buildNewSessionDraftNavigation('agent-1');

    expect(readNewSessionDraftRequest(navigation.state, 'agent-2')).toBeNull();
    expect(readNewSessionDraftRequest({ newSessionDraft: { agent_id: 'agent-1' } }, 'agent-1')).toBeNull();
    expect(readNewSessionDraftRequest(null, 'agent-1')).toBeNull();
  });

  it('carries the words the new conversation starts with, and nothing when there are none (v3 w8 新同事)', () => {
    const navigation = buildNewSessionDraftNavigation('agent-1', '帮我建一位同事：');

    expect(navigation.state.newSessionDraft.draft_text).toBe('帮我建一位同事：');
    expect(readNewSessionDraftRequest(navigation.state, 'agent-1')).toEqual({
      agentId: 'agent-1',
      requestId: navigation.state.newSessionDraft.request_id,
      draftText: '帮我建一位同事：',
    });
    expect('draft_text' in buildNewSessionDraftNavigation('agent-1').state.newSessionDraft).toBe(false);
    const blank = { newSessionDraft: { agent_id: 'agent-1', request_id: 'r', draft_text: '   ' } };
    expect(readNewSessionDraftRequest(blank, 'agent-1')).toEqual({ agentId: 'agent-1', requestId: 'r' });
    const notText = { newSessionDraft: { agent_id: 'agent-1', request_id: 'r', draft_text: 42 } };
    expect(readNewSessionDraftRequest(notText, 'agent-1')).toEqual({ agentId: 'agent-1', requestId: 'r' });
  });

  it('gives repeated clicks distinct exact-once request identities', () => {
    const first = buildNewSessionDraftNavigation('agent-1');
    const second = buildNewSessionDraftNavigation('agent-1');

    expect(first.state.newSessionDraft.request_id).not.toBe(second.state.newSessionDraft.request_id);
  });

  it('builds a writable local draft without creating a durable Session', () => {
    const draft = createDraftChatSession({
      agentId: 'agent-1',
      userId: 'user-1',
      permissionMode: 'auto',
      requestId: 'request-1',
    });

    expect(draft).toMatchObject({
      id: 'draft:request-1',
      draft_client_id: 'draft:request-1',
      is_draft: true,
      agent_id: 'agent-1',
      user_id: 'user-1',
      source_channel: 'web',
      session_kind: 'human_chat',
      is_current_user_session: true,
      read_only: false,
      permission_mode: 'auto',
    });
    // B5 review: the draft stays untitled so its creation sends no placeholder
    // title and the server's first-message auto-naming still runs. 新对话/
    // New conversation is a display fallback, never a stored title.
    expect(draft.title ?? '').toBe('');
  });

  it('clears untouched started words once, and keeps words the member changed (v3 w8 review)', () => {
    const apply = (ref: { current: { agentId: string; text: string } | null }, value: string, agentId?: string) => {
      let next = value;
      dropUntouchedDraftText(ref, (update) => { next = update(next); }, agentId);
      return next;
    };
    const started = () => ({ current: { agentId: 'a1', text: '帮我建一位同事：' } });
    const untouched = started();
    expect(apply(untouched, '帮我建一位同事：')).toBe('');
    expect(untouched.current).toBeNull();
    expect(apply(untouched, '帮我建一位同事：')).toBe('帮我建一位同事：');

    const changed = started();
    expect(apply(changed, '帮我建一位同事：周报助手')).toBe('帮我建一位同事：周报助手');
    expect(changed.current).toBeNull();
    expect(apply({ current: null }, '自己打的字')).toBe('自己打的字');
  });

  it('keeps started words while the colleague stays the same, and clears them on another colleague (v3 w8 recheck)', () => {
    const ref = { current: { agentId: 'a1', text: '帮我建一位同事：' } };
    let value = '帮我建一位同事：';
    dropUntouchedDraftText(ref, (update) => { value = update(value); }, 'a1');
    expect(value).toBe('帮我建一位同事：');
    expect(ref.current).not.toBeNull();
    dropUntouchedDraftText(ref, (update) => { value = update(value); }, 'a2');
    expect(value).toBe('');
    expect(ref.current).toBeNull();
  });
});
