/** @vitest-environment jsdom */
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const hr = vi.hoisted(() => ({ get: vi.fn(), confirm: vi.fn(), reject: vi.fn(), retry: vi.fn(), cancel: vi.fn() }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, fallback?: string | Record<string, unknown>) => (typeof fallback === 'string' ? fallback : key) }),
}));
vi.mock('../../api/domains/hrCreation', () => ({ hrCreationApi: hr }));

import { HrBlueprintPreviewCard } from './HrBlueprintPreviewCard';
import { avatarGlyph, avatarToneIndex } from '../../components/ui/Avatar';
import type { HrPreviewToolResult } from './toolResultEnvelope';

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const preview: HrPreviewToolResult = {
  kind: 'hr_preview', blueprintId: 'draft-1', blueprintVersion: 1, blueprintHash: 'h', status: 'awaiting_confirmation',
  name: 'Weekly Reporter', mission: 'Writes the weekly sales report.', firstMission: 'Send the first draft on Monday.',
  primaryUsers: [], coreOutputs: ['Weekly report'], boundaries: 'Asks before sending outside.', permissionScope: 'company',
  firstTaskAutostart: null, sourceAttributions: [], riskClass: 'standard', missingGates: [], knowledgeDebt: [], confirmationRequirements: [],
  readyNow: [], willInstall: [], deferredCapabilities: [], warnings: [], manualSteps: [],
};
const mount = (shown: HrPreviewToolResult = preview) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
  <MemoryRouter><HrBlueprintPreviewCard agentId="assistant" preview={shown} /></MemoryRouter></QueryClientProvider>);

describe('v3 name card', () => {
  it('shows the colleague as a card with a tone band and an avatar, before it is created', async () => {
    hr.get.mockResolvedValue({ blueprint_id: 'draft-1', blueprint_version: 1, draft_status: 'awaiting_confirmation', blueprint: {} });
    mount();
    const card = document.querySelector('.hr-blueprint-card') as HTMLElement;
    expect(card.classList.contains('v3c-idc')).toBe(true);
    expect(card.classList.contains(`tone-${avatarToneIndex('draft-1')}`)).toBe(true);
    expect(card.querySelector('.v3c-idc-band')).toBeTruthy();
    // v3 w2: a colleague's avatar is a shape chosen from its id, never the first letter of its name.
    expect(card.querySelector('.ui-avatar')?.getAttribute('data-glyph')).toBe(avatarGlyph('draft-1'));
    expect(card.querySelector('.ui-avatar')?.textContent).toBe('');
    expect(screen.getByText('Weekly Reporter')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('button', { name: /Looks good, create it/ })).toBeTruthy()); // v3 fix: the confirm button has the member's words now.
  });

  it('keeps the created colleague tone: it switches to the agent id once the colleague exists', async () => {
    hr.get.mockResolvedValue({ blueprint_id: 'draft-1', blueprint_version: 1, draft_status: 'completed', created_agent_id: 'agent-9', blueprint: {} });
    mount();
    await waitFor(() => expect(document.querySelector('.hr-blueprint-card')?.classList.contains(`tone-${avatarToneIndex('agent-9')}`)).toBe(true));
    // v3 w2: the shape follows the id the same way the tone does. The tone check above cannot tell the two ids apart
    // (draft-1 and agent-9 share a tone), so wait for the shape, which differs.
    expect(avatarGlyph('agent-9')).not.toBe(avatarGlyph('draft-1'));
    await waitFor(() => expect(document.querySelector('.hr-blueprint-card .ui-avatar')?.getAttribute('data-glyph')).toBe(avatarGlyph('agent-9')));
  });

  it('v3 w2: shows one line of duty from the generated prompt, and a shape (not "[") as the avatar', async () => {
    hr.get.mockResolvedValue({ blueprint_id: 'draft-1', blueprint_version: 1, draft_status: 'awaiting_confirmation', blueprint: {} });
    // run 50: backend summary.mission is the whole generated role_description (hr.py `"mission": role_description`).
    mount({
      ...preview, name: '[E2E] 第五十轮助手',
      mission: '你是「[E2E] 第五十轮助手」，面向销售团队的每周销售数据整理数字员工。职责范围：在用户已授权的数据源与数据范围内，收集、清洗并汇总每周销售数据。工作方式：以可回溯的事实为先。',
    });
    const card = document.querySelector('.hr-blueprint-card') as HTMLElement;
    expect(card.querySelector('.hr-blueprint-mission')?.textContent).toBe('面向销售团队的每周销售数据整理数字员工');
    expect(card.textContent).not.toContain('你是「');
    expect(card.querySelector('.ui-avatar')?.textContent).toBe('');
    expect(card.querySelector('.ui-avatar')?.getAttribute('data-glyph')).toBe(avatarGlyph('draft-1'));
    await waitFor(() => expect(screen.getByRole('button', { name: /Looks good, create it/ })).toBeTruthy());
  });

  it('v3 w2: shows the same one line of duty on the card of a colleague that is already being created', async () => {
    hr.get.mockResolvedValue({ blueprint_id: 'draft-1', blueprint_version: 1, draft_status: 'completed', created_agent_id: 'agent-9', blueprint: {} });
    mount({ ...preview, authorizationMode: 'policy_direct', mission: '你是「Weekly Reporter」，Writes the weekly sales report. Asks before sending.' } as HrPreviewToolResult);
    await waitFor(() => expect(document.querySelector('.hr-blueprint-card')?.classList.contains(`tone-${avatarToneIndex('agent-9')}`)).toBe(true));
    expect(document.querySelector('.hr-blueprint-mission')?.textContent).toBe('Writes the weekly sales report');
  });
});
