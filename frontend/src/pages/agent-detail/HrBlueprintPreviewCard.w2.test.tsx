/** @vitest-environment jsdom */
// v3 w2 (cards, item 1): the name card shows a short duty (one tap to the whole text), the avatar the colleague list
// draws, the long sections folded, and a joined colleague in ink with a small check (run 50, hire-s1 / hire-s2).
import { readFileSync } from 'node:fs';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const hr = vi.hoisted(() => ({ get: vi.fn(), confirm: vi.fn(), reject: vi.fn(), retry: vi.fn(), cancel: vi.fn() }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, fallback?: string | Record<string, unknown>) => (typeof fallback === 'string' ? fallback : key) }),
}));
vi.mock('../../api/domains/hrCreation', () => ({ hrCreationApi: hr }));

import { HrBlueprintPreviewCard } from './HrBlueprintPreviewCard';
import { colleagueAvatarInitial } from '../../utils/colleagueAvatar';
import type { HrPreviewToolResult } from './toolResultEnvelope';

afterEach(() => { cleanup(); vi.clearAllMocks(); });

// Run 50: the blueprint's role_description (sent as summary.mission) is the whole generated duty text.
const FIRST_SENTENCE = '你是「[E2E] 第五十轮助手」，面向销售团队的每周销售数据整理数字员工。';
const LONG_DUTY = `${FIRST_SENTENCE}职责范围：在用户已授权的数据源与数据范围内，收集、清洗并汇总每周销售数据，识别本周主线，归并同类事项，把碎片化的任务、进展、问题、数据整理成逻辑连贯的中文周报草稿与结构化汇总表。工作方式：以可回溯的事实为先，所有结论都能指回原始数据；对统计口径一致且基期数据齐全的核心指标说明同比与环比变化。`;

const preview: HrPreviewToolResult = {
  kind: 'hr_preview', blueprintId: 'draft-w2', blueprintVersion: 1, blueprintHash: 'h', status: 'awaiting_confirmation',
  name: '[E2E] 第五十轮助手', mission: LONG_DUTY, firstMission: '请用一句话介绍你能做什么。',
  primaryUsers: ['test123'], coreOutputs: ['可逐项回溯到原始记录的结构化汇总表', '逻辑连贯、可直接提交的中文周报草稿'],
  boundaries: '仅在用户已授权的数据源与数据范围内工作，不自行扩大采集范围。', permissionScope: 'self',
  firstTaskAutostart: false, sourceAttributions: [], riskClass: 'standard', missingGates: [], knowledgeDebt: [],
  confirmationRequirements: [], readyNow: [], willInstall: [], deferredCapabilities: [], warnings: [], manualSteps: [],
};
const mount = (draftStatus: 'awaiting_confirmation' | 'completed', over: Partial<HrPreviewToolResult> = {}) => {
  hr.get.mockResolvedValue({
    blueprint_id: 'draft-w2', blueprint_version: 1, draft_status: draftStatus, blueprint: {},
    ...(draftStatus === 'completed' ? { created_agent_id: 'agent-w2' } : {}),
  });
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><HrBlueprintPreviewCard agentId="assistant" preview={{ ...preview, ...over }} /></MemoryRouter></QueryClientProvider>);
};
const css = readFileSync('src/pages/agent-detail/HrBlueprintPreviewCard.css', 'utf8');
const rule = (selector: string) => {
  const start = css.indexOf(`${selector} {`);
  expect(start, `${selector} rule exists`).toBeGreaterThan(-1);
  // The declarations only: the selectors say "blueprint".
  return css.slice(css.indexOf('{', start), css.indexOf('}', start));
};

describe('the duty line', () => {
  it('shows the first sentence of the real duty text, and one tap shows the whole of it', async () => {
    mount('awaiting_confirmation');
    await screen.findByRole('button', { name: /Looks good, create it/ });
    const duty = () => document.querySelector('.hr-blueprint-mission') as HTMLElement;
    expect(duty().textContent).toBe(FIRST_SENTENCE);
    expect(duty().textContent).not.toContain('职责范围');
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
    expect(duty().textContent).toBe(LONG_DUTY);
    fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
    expect(duty().textContent).toBe(FIRST_SENTENCE);
  });

  it('is clamped to two lines in the stylesheet until it is opened', () => {
    const clamp = rule('.v3c-idc .hr-blueprint-mission:not(.is-open)');
    expect(clamp).toMatch(/-webkit-line-clamp:\s*2/);
    expect(rule('.v3c-idc .hr-blueprint-mission.is-open')).not.toMatch(/line-clamp/);
  });

  it('has no toggle when the whole duty already fits', async () => {
    mount('awaiting_confirmation', { mission: '每周一整理销售数据，写好周报草稿给你看。' });
    await screen.findByRole('button', { name: /Looks good, create it/ });
    expect(screen.queryByRole('button', { name: 'Show all' })).toBeNull();
  });

  it('leaves text without a full stop whole instead of cutting it', async () => {
    mount('awaiting_confirmation', { mission: '每周一整理销售数据' });
    await screen.findByRole('button', { name: /Looks good, create it/ });
    expect(document.querySelector('.hr-blueprint-mission')?.textContent).toBe('每周一整理销售数据');
  });
});

describe('the avatar is the colleague list\'s', () => {
  it('draws 第 for "[E2E] 第五十轮助手", not the bracket', async () => {
    mount('awaiting_confirmation');
    await screen.findByRole('button', { name: /Looks good, create it/ });
    expect(document.querySelector('.hr-blueprint-card .ui-avatar')?.textContent).toBe('第');
  });

  // The rows below are the colleague list's own cases (AppSidebar.new-session.mounted.test.tsx).
  it.each([
    ['[E2E] 白鹭-8 助手', '白'], ['[QA] [E2E] 周报助手', '周'],
    ['🤖 AI算力研究员', 'A'], ['  周报助手', '周'], ['[]', '?'],
  ])('uses the first real character of %s', (name, character) => {
    expect(colleagueAvatarInitial(name)).toBe(character);
  });
});

describe('the card fits a phone screen', () => {
  it('keeps the long sections inside one closed fold and the name, duty and buttons outside it', async () => {
    mount('awaiting_confirmation');
    const confirm = await screen.findByRole('button', { name: /Looks good, create it/ });
    const fold = document.querySelector('details.hr-blueprint-more') as HTMLDetailsElement;
    expect(fold).toBeTruthy();
    expect(fold.open).toBe(false);
    for (const text of [/Who can use it/, /Hands in/, /Boundaries/]) {
      expect(screen.getByText(text).closest('details')).toBe(fold);
    }
    for (const outside of [confirm, screen.getByRole('button', { name: 'Reject' }), screen.getByText('[E2E] 第五十轮助手'),
      document.querySelector('.hr-blueprint-mission') as HTMLElement]) {
      expect(outside.closest('details')).toBeNull();
    }
  });
});

describe('a joined colleague reads in ink with a small check', () => {
  it('marks the card and the pill joined, with a check and the word', async () => {
    mount('completed');
    await waitFor(() => expect(document.querySelector('.hr-blueprint-card')?.classList.contains('is-joined')).toBe(true));
    const pill = document.querySelector('.hr-blueprint-status') as HTMLElement;
    expect(pill.classList.contains('is-joined')).toBe(true);
    expect(pill.textContent).toBe('Joined');
    expect(pill.querySelector('svg')).toBeTruthy();
  });

  it('is not marked joined while it waits for the member', async () => {
    mount('awaiting_confirmation');
    await screen.findByRole('button', { name: /Looks good, create it/ });
    expect(document.querySelector('.hr-blueprint-card')?.classList.contains('is-joined')).toBe(false);
    expect(document.querySelector('.hr-blueprint-status svg')).toBeNull();
  });

  it('colours the joined pill and band with ink tokens only, never the accent or a literal colour', () => {
    const pill = rule('.v3c-idc .hr-blueprint-status.is-joined');
    const band = rule('.hr-blueprint-card.v3c-idc.is-joined .v3c-idc-band');
    expect(pill).toMatch(/color:\s*var\(--ink\)/);
    expect(band).toMatch(/var\(--ink\)/);
    for (const block of [pill, band]) {
      expect(block).not.toMatch(/accent|blue|#[0-9a-f]{3,8}\b|rgb/i);
    }
  });
});
