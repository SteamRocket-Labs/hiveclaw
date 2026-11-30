/** @vitest-environment jsdom */
// v3 w3 (ask, r2 item C): one avatar from the waiting name card to the joined colleague in the roster and header.
// The backend exposes the deterministic future agent id as planned_agent_id on both the preview tool result and the
// draft payload (hr_creation_service.py planned_hr_agent_id), so the browser does not re-derive UUIDv5 locally.
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const hr = vi.hoisted(() => ({ get: vi.fn(), confirm: vi.fn(), reject: vi.fn(), retry: vi.fn(), cancel: vi.fn() }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, fallback?: string | Record<string, unknown>) => (typeof fallback === 'string' ? fallback : key) }),
}));
vi.mock('../../api/domains/hrCreation', () => ({ hrCreationApi: hr }));

import Avatar, { avatarGlyph, avatarToneIndex } from '../../components/ui/Avatar';
import { HrBlueprintPreviewCard } from './HrBlueprintPreviewCard';
import { parsePreviewAgentBlueprintResult, type HrPreviewToolResult } from './toolResultEnvelope';

afterEach(() => { cleanup(); vi.clearAllMocks(); });

// Backend draft.id -> planned_hr_agent_id(draft.id) (pinned in backend/tests/test_hr_planned_agent_id.py).
const DRAFT_ID = '7e57d4a7-0000-4000-8000-000000000002';
const PLANNED_AGENT_ID = '58980f3b-8f3b-561f-a1bf-158855a60116';

const makePreview = (extra?: Partial<HrPreviewToolResult>): HrPreviewToolResult => ({
  kind: 'hr_preview', blueprintId: DRAFT_ID, plannedAgentId: PLANNED_AGENT_ID,
  blueprintVersion: 1, blueprintHash: 'h', status: 'awaiting_confirmation',
  name: '周报助手', mission: '每周一整理销售数据，写好周报草稿给你看', firstMission: '下周一 9:00 发你第一份草稿',
  primaryUsers: [], coreOutputs: ['写周报'], boundaries: '对外发送前先问你。', permissionScope: 'self',
  firstTaskAutostart: false, sourceAttributions: [], riskClass: 'standard', missingGates: [], knowledgeDebt: [],
  confirmationRequirements: [], readyNow: [], willInstall: [], deferredCapabilities: [], warnings: [], manualSteps: [],
  ...extra,
});

const mountCard = (preview: HrPreviewToolResult) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><HrBlueprintPreviewCard agentId="assistant" preview={preview} /></MemoryRouter>
  </QueryClientProvider>,
);

const readAvatar = (root: Element | null) => {
  const el = root?.querySelector('.ui-avatar');
  const toneClass = Array.from(el?.classList || []).find((cls) => /^ui-avatar-t[1-6]$/.test(cls)) || null;
  return { glyph: el?.getAttribute('data-glyph') || null, toneClass };
};

describe('v3 w3 (ask): one avatar from name card to joined colleague via backend planned_agent_id', () => {
  it('waiting card, joined card, and roster Avatar draw the exact same tone and shape from planned_agent_id', async () => {
    // Sanity check: the raw draft UUID and planned_agent_id would draw different tones AND different glyphs.
    expect(avatarToneIndex(DRAFT_ID)).not.toBe(avatarToneIndex(PLANNED_AGENT_ID));
    expect(avatarGlyph(DRAFT_ID)).not.toBe(avatarGlyph(PLANNED_AGENT_ID));

    const roster = render(<div data-testid="roster"><Avatar id={PLANNED_AGENT_ID} name="周报助手" /></div>);
    const rosterLook = readAvatar(roster.container);
    roster.unmount();

    // Parse a real preview_agent_blueprint payload carrying planned_agent_id (as hr_creation_draft_payload emits).
    const parsed = parsePreviewAgentBlueprintResult({
      status: 'preview', blueprint_id: DRAFT_ID, planned_agent_id: PLANNED_AGENT_ID,
      blueprint_version: 1, blueprint_hash: 'h', draft_status: 'awaiting_confirmation',
      blueprint: { name: '周报助手', core_outputs: ['写周报'], boundaries: '对外发送前先问你。', permission_scope: 'self' },
      summary: { mission: '每周一整理销售数据，写好周报草稿给你看', first_mission: '下周一 9:00 发你第一份草稿' },
    });
    expect(parsed?.plannedAgentId).toBe(PLANNED_AGENT_ID);

    // Before creation: created_agent_id is null, yet the waiting card uses planned_agent_id and matches the roster.
    hr.get.mockResolvedValue({
      blueprint_id: DRAFT_ID, blueprint_version: 1, draft_status: 'awaiting_confirmation',
      planned_agent_id: PLANNED_AGENT_ID, created_agent_id: null, blueprint: {},
    });
    const waiting = mountCard(parsed!);
    const waitingCard = waiting.container.querySelector('.hr-blueprint-card') as HTMLElement;
    expect(waitingCard.classList.contains(`tone-${avatarToneIndex(PLANNED_AGENT_ID)}`)).toBe(true);
    expect(readAvatar(waitingCard)).toEqual(rosterLook);
    waiting.unmount();

    // After creation: joined card uses created_agent_id and keeps the exact same avatar as the waiting card and the roster.
    hr.get.mockResolvedValue({
      blueprint_id: DRAFT_ID, blueprint_version: 1, draft_status: 'completed',
      planned_agent_id: PLANNED_AGENT_ID, created_agent_id: PLANNED_AGENT_ID, blueprint: {},
    });
    const joined = mountCard(parsed!);
    await waitFor(() => expect(joined.container.querySelector('.hr-blueprint-card.is-joined')).toBeTruthy());
    const joinedCard = joined.container.querySelector('.hr-blueprint-card') as HTMLElement;
    expect(joinedCard.classList.contains(`tone-${avatarToneIndex(PLANNED_AGENT_ID)}`)).toBe(true);
    expect(readAvatar(joinedCard)).toEqual(rosterLook);
  });

  it('picks up planned_agent_id from the fetched draft even when an older preview payload omitted it', async () => {
    hr.get.mockResolvedValue({
      blueprint_id: DRAFT_ID, blueprint_version: 1, draft_status: 'awaiting_confirmation',
      planned_agent_id: PLANNED_AGENT_ID, created_agent_id: null, blueprint: {},
    });
    const view = mountCard(makePreview({ plannedAgentId: undefined }));
    await waitFor(() => expect(view.container.querySelector('.hr-blueprint-card .ui-avatar')?.getAttribute('data-glyph')).toBe(avatarGlyph(PLANNED_AGENT_ID)));
    expect(view.container.querySelector('.hr-blueprint-card')?.classList.contains(`tone-${avatarToneIndex(PLANNED_AGENT_ID)}`)).toBe(true);
  });

  it('falls back to blueprintId when neither preview nor draft carries planned_agent_id (older transcript)', () => {
    hr.get.mockResolvedValue({
      blueprint_id: DRAFT_ID, blueprint_version: 1, draft_status: 'awaiting_confirmation',
      created_agent_id: null, blueprint: {},
    });
    const view = mountCard(makePreview({ plannedAgentId: undefined }));
    const card = view.container.querySelector('.hr-blueprint-card') as HTMLElement;
    expect(card.classList.contains(`tone-${avatarToneIndex(DRAFT_ID)}`)).toBe(true);
    expect(card.querySelector('.ui-avatar')?.getAttribute('data-glyph')).toBe(avatarGlyph(DRAFT_ID));
  });

  it('joined card in policy_direct mode matches the roster avatar for the created colleague', async () => {
    hr.get.mockResolvedValue({
      blueprint_id: DRAFT_ID, blueprint_version: 1, draft_status: 'completed',
      planned_agent_id: PLANNED_AGENT_ID, created_agent_id: PLANNED_AGENT_ID, blueprint: {},
    });
    const view = mountCard(makePreview({ authorizationMode: 'policy_direct' }));
    await waitFor(() => expect(view.container.querySelector('.hr-blueprint-card.is-joined')).toBeTruthy());
    const card = view.container.querySelector('.hr-blueprint-card') as HTMLElement;
    expect(card.classList.contains(`tone-${avatarToneIndex(PLANNED_AGENT_ID)}`)).toBe(true);
    expect(card.querySelector('.ui-avatar')?.getAttribute('data-glyph')).toBe(avatarGlyph(PLANNED_AGENT_ID));
  });

  it('if a created draft ever carries a different created_agent_id, the joined card switches to match the roster', async () => {
    const otherAgentId = '99999999-8888-4777-8666-555555555555';
    hr.get.mockResolvedValue({
      blueprint_id: DRAFT_ID, blueprint_version: 1, draft_status: 'completed',
      planned_agent_id: PLANNED_AGENT_ID, created_agent_id: otherAgentId, blueprint: {},
    });
    const view = mountCard(makePreview());
    await waitFor(() => expect(view.container.querySelector('.hr-blueprint-card.is-joined')).toBeTruthy());
    const card = view.container.querySelector('.hr-blueprint-card') as HTMLElement;
    expect(card.classList.contains(`tone-${avatarToneIndex(otherAgentId)}`)).toBe(true);
    expect(card.querySelector('.ui-avatar')?.getAttribute('data-glyph')).toBe(avatarGlyph(otherAgentId));
  });
});
