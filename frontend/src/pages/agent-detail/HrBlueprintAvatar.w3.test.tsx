/** @vitest-environment jsdom */
// v3 w3 (ask, item 3): one avatar from the waiting name card to the joined colleague in the roster and header.
// Run 51 (compare/run51/hire-s1.png vs hire-s2.png and hire-s3.png): the waiting card hashed draft.id while the
// created colleague uses deterministic uuid5(NAMESPACE_URL, `hive://hr-creation/${draft.id}`) (hr_provisioning_runner.py:468).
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
import type { HrPreviewToolResult } from './toolResultEnvelope';

afterEach(() => { cleanup(); vi.clearAllMocks(); });

// Ground-truth pairs from Python: uuid.uuid5(uuid.NAMESPACE_URL, f"hive://hr-creation/{draft_id}").
const VECTORS = [
  ['7e57d4a7-0000-4000-8000-000000000002', '58980f3b-8f3b-561f-a1bf-158855a60116'],
  ['7e57d4a7-0000-4000-8000-000000000001', '3982b08a-4b2f-5442-8001-87fd15353b6f'],
  ['11111111-2222-4333-8444-555555555555', '1225487e-7fef-5247-abc7-9c4382be245d'],
  ['a3f1c2d4-9b8e-4f7a-b6c5-d4e3f2a1b0c9', '2a8f5b86-b9ab-5394-a2a0-bb959788ed7c'],
  ['00000000-0000-0000-0000-000000000000', '7ec1c46e-3807-5327-8909-79d567a598e1'],
] as const;

const makePreview = (blueprintId: string, extra?: Partial<HrPreviewToolResult>): HrPreviewToolResult => ({
  kind: 'hr_preview', blueprintId, blueprintVersion: 1, blueprintHash: 'h', status: 'awaiting_confirmation',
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

describe('v3 w3 (ask): one avatar from name card to joined colleague', () => {
  it('waiting card, joined card, and roster Avatar draw the exact same tone and shape for a real draft UUID', async () => {
    const [draftId, createdAgentId] = VECTORS[0];
    // Sanity check: the raw draft UUID and the backend-created agent UUID would draw different tones AND different glyphs.
    expect(avatarToneIndex(draftId)).not.toBe(avatarToneIndex(createdAgentId));
    expect(avatarGlyph(draftId)).not.toBe(avatarGlyph(createdAgentId));

    // Render the roster/header avatar for the created colleague.
    const roster = render(<div data-testid="roster"><Avatar id={createdAgentId} name="周报助手" /></div>);
    const rosterLook = readAvatar(roster.container);
    roster.unmount();

    // Before creation: created_agent_id is null, yet the waiting card predicts the backend's deterministic agent UUID.
    hr.get.mockResolvedValue({ blueprint_id: draftId, blueprint_version: 1, draft_status: 'awaiting_confirmation', created_agent_id: null, blueprint: {} });
    const waiting = mountCard(makePreview(draftId));
    const waitingCard = waiting.container.querySelector('.hr-blueprint-card') as HTMLElement;
    expect(waitingCard.classList.contains(`tone-${avatarToneIndex(createdAgentId)}`)).toBe(true);
    expect(readAvatar(waitingCard)).toEqual(rosterLook);
    waiting.unmount();

    // After creation: joined card uses created_agent_id and keeps the exact same avatar as the waiting card and the roster.
    hr.get.mockResolvedValue({ blueprint_id: draftId, blueprint_version: 1, draft_status: 'completed', created_agent_id: createdAgentId, blueprint: {} });
    const joined = mountCard(makePreview(draftId));
    await waitFor(() => expect(joined.container.querySelector('.hr-blueprint-card.is-joined')).toBeTruthy());
    const joinedCard = joined.container.querySelector('.hr-blueprint-card') as HTMLElement;
    expect(joinedCard.classList.contains(`tone-${avatarToneIndex(createdAgentId)}`)).toBe(true);
    expect(readAvatar(joinedCard)).toEqual(rosterLook);
  });

  it.each(VECTORS)('waiting card for draft %s matches backend uuid5 colleague %s (including uppercase UUIDs)', (draftId, expectedAgentId) => {
    hr.get.mockResolvedValue({ blueprint_id: draftId, blueprint_version: 1, draft_status: 'awaiting_confirmation', created_agent_id: null, blueprint: {} });
    const view = mountCard(makePreview(draftId.toUpperCase()));
    const card = view.container.querySelector('.hr-blueprint-card') as HTMLElement;
    expect(card.classList.contains(`tone-${avatarToneIndex(expectedAgentId)}`)).toBe(true);
    expect(card.querySelector('.ui-avatar')?.getAttribute('data-glyph')).toBe(avatarGlyph(expectedAgentId));
  });

  it('joined card in policy_direct mode matches the roster avatar for the created colleague', async () => {
    const [draftId, createdAgentId] = VECTORS[0];
    hr.get.mockResolvedValue({ blueprint_id: draftId, blueprint_version: 1, draft_status: 'completed', created_agent_id: createdAgentId, blueprint: {} });
    const view = mountCard(makePreview(draftId, { authorizationMode: 'policy_direct' }));
    await waitFor(() => expect(view.container.querySelector('.hr-blueprint-card.is-joined')).toBeTruthy());
    const card = view.container.querySelector('.hr-blueprint-card') as HTMLElement;
    expect(card.classList.contains(`tone-${avatarToneIndex(createdAgentId)}`)).toBe(true);
    expect(card.querySelector('.ui-avatar')?.getAttribute('data-glyph')).toBe(avatarGlyph(createdAgentId));
  });

  it('if a created draft ever carries a different created_agent_id, the joined card switches to match the roster', async () => {
    const [draftId] = VECTORS[0];
    const otherAgentId = '99999999-8888-4777-8666-555555555555';
    hr.get.mockResolvedValue({ blueprint_id: draftId, blueprint_version: 1, draft_status: 'completed', created_agent_id: otherAgentId, blueprint: {} });
    const view = mountCard(makePreview(draftId));
    await waitFor(() => expect(view.container.querySelector('.hr-blueprint-card.is-joined')).toBeTruthy());
    const card = view.container.querySelector('.hr-blueprint-card') as HTMLElement;
    expect(card.classList.contains(`tone-${avatarToneIndex(otherAgentId)}`)).toBe(true);
    expect(card.querySelector('.ui-avatar')?.getAttribute('data-glyph')).toBe(avatarGlyph(otherAgentId));
  });
});
