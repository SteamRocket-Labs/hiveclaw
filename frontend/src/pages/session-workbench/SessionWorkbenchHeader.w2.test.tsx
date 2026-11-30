// @vitest-environment jsdom
// v3 wave 2: while a hire card in the conversation waits for the member, the header says 等你决定 in honey;
// once they answer it, the header goes back to the run's own words. The card owns its status (it loads the draft
// from the server); the header reads the same cached answer.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Profiler } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const hrMocks = vi.hoisted(() => ({ get: vi.fn(), confirm: vi.fn(), reject: vi.fn(), retry: vi.fn(), cancel: vi.fn() }));
vi.mock('../../api/domains/hrCreation', () => ({ hrCreationApi: hrMocks }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({
  t: (key: string, fallback?: string | Record<string, unknown>, options?: Record<string, string>) => {
    const text = typeof fallback === 'string' ? fallback : String((fallback as { defaultValue?: string } | undefined)?.defaultValue ?? key);
    return text.replace(/\{\{(\w+)\}\}/g, (_match, name) => options?.[name] ?? '');
  },
  i18n: { language: 'zh' },
}) }));

import { useAuthStore } from '../../stores';
import { HrBlueprintPreviewCard } from '../agent-detail/HrBlueprintPreviewCard';
import { parsePreviewAgentBlueprintResult } from '../agent-detail/toolResultEnvelope';
import type { AgentChatMessage } from '../agent-detail/chatRuntime';
import { AgentIdentityContext, SessionWorkbenchHeader } from './SessionWorkbenchChrome';
import { buildThreadTimeline, type SessionWorkbenchHeaderModel } from './timelineModel';

// The card keys its draft by the signed-in viewer; the header reads the exact same key.
beforeEach(() => { useAuthStore.setState({ user: { id: 'viewer-1' } as never }); });
afterEach(() => { cleanup(); vi.clearAllMocks(); useAuthStore.setState({ user: null }); });

const AGENT = 'agent-7';
const identity = { id: AGENT, name: '我的助理', role: '你的总助理', isAssistant: true };
const draft = (draft_status: string) => ({ blueprint_id: 'draft-1', blueprint_version: 1, blueprint_hash: 'sha256:x',
  draft_status, blueprint: { name: '周报助手', permission_scope: 'self' }, created_agent_id: draft_status === 'completed' ? 'new-agent' : null });
const model = (status: SessionWorkbenchHeaderModel['status'], hireDraftIds?: string[], phase?: 'queued'): SessionWorkbenchHeaderModel =>
  ({ title: 'Session', status, modelLabel: null, ...(phase ? { phase } : {}), ...(hireDraftIds ? { hireDraftIds } : {}) });

function header(client: QueryClient | null, value: SessionWorkbenchHeaderModel) {
  const tree = (
    <MemoryRouter><AgentIdentityContext.Provider value={identity}><SessionWorkbenchHeader model={value} /></AgentIdentityContext.Provider></MemoryRouter>
  );
  return render(client ? <QueryClientProvider client={client}>{tree}</QueryClientProvider> : tree);
}
const chip = () => document.querySelector('.swb-header-status') as HTMLElement | null;

it('says 等你决定 in honey while a hire card in this conversation waits, even though the run is done', () => {
  const client = new QueryClient();
  client.setQueryData(['hr-creation-draft', AGENT, 'draft-1', 'viewer-1'], draft('awaiting_confirmation'));
  header(client, model('complete', ['draft-1']));
  expect(chip()?.textContent).toBe('Waiting for you');
  expect(chip()?.className).toContain('is-wait');
  expect(chip()?.className).toContain('ui-chip-warning');
});

it('goes back to the run\'s own words once the card is answered', () => {
  const client = new QueryClient();
  const key = ['hr-creation-draft', AGENT, 'draft-1', 'viewer-1'];
  client.setQueryData(key, draft('awaiting_confirmation'));
  header(client, model('complete', ['draft-1']));
  expect(chip()?.textContent).toBe('Waiting for you');
  act(() => { client.setQueryData(key, draft('completed')); });
  expect(chip()?.textContent).toBe('Done');
  expect(chip()?.className).not.toContain('is-wait');
});

it('keeps the current words when no card waits: another conversation\'s draft, a draft not loaded yet, or no card at all', () => {
  const client = new QueryClient();
  client.setQueryData(['hr-creation-draft', AGENT, 'someone-elses-draft', 'viewer-1'], draft('awaiting_confirmation'));
  const view = header(client, model('complete', ['draft-1']));
  expect(chip()?.textContent).toBe('Done');
  view.unmount();
  header(client, model('running'));
  expect(chip()?.textContent).toBe('Running');
});

it('has nothing to read without a query client and keeps the current words', () => {
  header(null, model('complete', ['draft-1']));
  expect(chip()?.textContent).toBe('Done');
});

it('the timeline model lists the hire cards of the conversation by draft id', () => {
  const preview = parsePreviewAgentBlueprintResult({ status: 'preview', blueprint_id: 'draft-1', draft_status: 'awaiting_confirmation',
    blueprint: { name: '周报助手' } })!;
  const messages: AgentChatMessage[] = [
    { id: 'ask', role: 'user', content: '帮我建一个同事', timestamp: '2026-11-29T09:00:00Z' },
    { id: 'card', role: 'tool_call', content: '', toolName: 'preview_agent_blueprint', toolStatus: 'done', toolMeta: preview, timestamp: '2026-11-29T09:00:05Z' },
  ];
  const built = buildThreadTimeline({ messages, activeSession: { id: 's', title: 'Hire' }, isWaiting: false, isStreaming: false, activeRunStatus: null });
  expect(built.header.hireDraftIds).toEqual(['draft-1']);
  const none = buildThreadTimeline({ messages: messages.slice(0, 1), activeSession: { id: 's', title: 'Hire' }, isWaiting: false, isStreaming: false, activeRunStatus: null });
  expect(none.header.hireDraftIds).toBeUndefined();
});

it('follows the real card: waiting while the card asks, joined once the member confirms it', async () => {
  const preview = parsePreviewAgentBlueprintResult({ status: 'preview', blueprint_id: 'draft-1', draft_status: 'awaiting_confirmation',
    blueprint: { name: '周报助手', permission_scope: 'self' }, creation_authorization: { mode: 'policy_direct', first_task: '写周报' } })!;
  hrMocks.get.mockResolvedValue(draft('awaiting_confirmation'));
  hrMocks.confirm.mockResolvedValue(draft('completed'));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <AgentIdentityContext.Provider value={identity}>
          <SessionWorkbenchHeader model={model('complete', ['draft-1'])} />
        </AgentIdentityContext.Provider>
        <HrBlueprintPreviewCard agentId={AGENT} preview={preview} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  // The header never asked the server itself; it follows what the card loaded.
  await waitFor(() => expect(chip()?.textContent).toBe('Waiting for you'));
  fireEvent.click(await screen.findByRole('button', { name: /create it|Confirm/i }));
  await waitFor(() => expect(hrMocks.confirm).toHaveBeenCalled());
  await waitFor(() => expect(chip()?.textContent).toBe('Done'));
});

// Repair round: a card that waits outranks a finished, failed or stopped run, never a run that is going.
it('outranks a failed or stopped run, because the card is what the member has to answer', () => {
  for (const status of ['failed', 'cancelled'] as const) {
    const client = new QueryClient();
    client.setQueryData(['hr-creation-draft', AGENT, 'draft-1', 'viewer-1'], draft('awaiting_confirmation'));
    const view = header(client, model(status, ['draft-1']));
    expect(chip()?.textContent).toBe('Waiting for you');
    view.unmount();
  }
});

it('never turns a run that is going into 等你决定: running, streaming and queued keep their own words', () => {
  for (const [value, expected] of [[model('running', ['draft-1']), 'Running'], [model('streaming', ['draft-1']), 'Running'],
    [model('running', ['draft-1'], 'queued'), 'Queued']] as const) {
    const client = new QueryClient();
    client.setQueryData(['hr-creation-draft', AGENT, 'draft-1', 'viewer-1'], draft('awaiting_confirmation'));
    const view = header(client, value);
    expect(chip()?.textContent).toBe(expected);
    expect(chip()?.className).not.toContain('ui-chip-warning');
    view.unmount();
  }
});

it('reads this viewer\'s draft only: a stale entry under another viewer id does not keep it waiting after this viewer confirms', () => {
  const client = new QueryClient();
  client.setQueryData(['hr-creation-draft', AGENT, 'draft-1', 'someone-before'], draft('awaiting_confirmation'));
  client.setQueryData(['hr-creation-draft', AGENT, 'draft-1', undefined], draft('awaiting_confirmation'));
  client.setQueryData(['hr-creation-draft', AGENT, 'draft-1', 'viewer-1'], draft('completed'));
  header(client, model('complete', ['draft-1']));
  expect(chip()?.textContent).toBe('Done');
});

it('does not carry the waiting state into another conversation, not even for one commit', () => {
  const client = new QueryClient();
  client.setQueryData(['hr-creation-draft', AGENT, 'draft-1', 'viewer-1'], draft('awaiting_confirmation'));
  client.setQueryData(['hr-creation-draft', AGENT, 'draft-2', 'viewer-1'], draft('completed'));
  const shown: Array<string | undefined> = [];
  const tree = (value: SessionWorkbenchHeaderModel) => (
    <QueryClientProvider client={client}>
      <MemoryRouter><AgentIdentityContext.Provider value={identity}>
        <Profiler id="header" onRender={() => { shown.push(chip()?.textContent ?? undefined); }}>
          <SessionWorkbenchHeader model={value} />
        </Profiler>
      </AgentIdentityContext.Provider></MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(tree(model('complete', ['draft-1'])));
  expect(chip()?.textContent).toBe('Waiting for you');
  shown.length = 0;
  // Switch to a conversation whose card was already confirmed: every commit from here on says Done.
  view.rerender(tree(model('complete', ['draft-2'])));
  expect(shown.length).toBeGreaterThan(0);
  expect(shown).not.toContain('Waiting for you');
  expect(chip()?.textContent).toBe('Done');
});
