/** @vitest-environment jsdom */
// v3 w2 (cards, item 1): the name card's layout and colour only (run 50, hire-s1 / hire-s2): the long sections wait in one
// fold so the name, the duty slot and the buttons fit a phone, waiting for the member is honey, and a joined colleague
// is ink with a small check. The duty text and the avatar belong to the identity slice and are not asserted here.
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
import type { HrPreviewToolResult } from './toolResultEnvelope';

afterEach(() => { cleanup(); vi.clearAllMocks(); });

// Run 50: the blueprint's role_description (sent as summary.mission) is the whole generated duty text.
const LONG_DUTY = `你是「[E2E] 第五十轮助手」，面向销售团队的每周销售数据整理数字员工。职责范围：在用户已授权的数据源与数据范围内，收集、清洗并汇总每周销售数据，识别本周主线，归并同类事项，把碎片化的任务、进展、问题、数据整理成逻辑连贯的中文周报草稿与结构化汇总表。工作方式：以可回溯的事实为先，所有结论都能指回原始数据；对统计口径一致且基期数据齐全的核心指标说明同比与环比变化。`;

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
    // The duty slot is whatever the card renders there; it stays outside the fold with the name and the buttons.
    for (const outside of [confirm, screen.getByRole('button', { name: 'Reject' }), screen.getByText('[E2E] 第五十轮助手'),
      document.querySelector('.hr-blueprint-mission') as HTMLElement]) {
      expect(outside.closest('details')).toBeNull();
    }
  });

  it('keeps the first thing and the buttons in the DOM order name, duty, first thing, fold, buttons', async () => {
    mount('awaiting_confirmation');
    await screen.findByRole('button', { name: /Looks good, create it/ });
    const order = ['h3', '.hr-blueprint-mission', '.hr-blueprint-boundaries', 'details.hr-blueprint-more', 'footer .btn-primary']
      .map((selector) => document.querySelector(`.hr-blueprint-card ${selector}`) as HTMLElement);
    order.forEach((node) => expect(node).toBeTruthy());
    for (let i = 1; i < order.length; i += 1) {
      expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });
});

describe('waiting for the member is the one colour', () => {
  it('marks the pill waiting only while the card asks for a confirmation', async () => {
    mount('awaiting_confirmation');
    await screen.findByRole('button', { name: /Looks good, create it/ });
    const pill = document.querySelector('.hr-blueprint-status') as HTMLElement;
    expect(pill.classList.contains('is-waiting')).toBe(true);
    expect(pill.classList.contains('is-joined')).toBe(false);
  });

  it('is not waiting once the colleague joined', async () => {
    mount('completed');
    await waitFor(() => expect(document.querySelector('.hr-blueprint-card')?.classList.contains('is-joined')).toBe(true));
    expect(document.querySelector('.hr-blueprint-status')?.classList.contains('is-waiting')).toBe(false);
  });

  it('is honey in the stylesheet, from the honey tokens only, never the accent', () => {
    const waiting = rule('.v3c-idc .hr-blueprint-status.is-waiting');
    expect(waiting).toMatch(/color:\s*var\(--honey\)/);
    expect(waiting).toMatch(/var\(--honey-tint\)/);
    expect(waiting).not.toMatch(/accent|blue|#[0-9a-f]{3,8}\b|rgb/i);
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

  it('colours the joined pill with the ink token only, never the accent or a literal colour', () => {
    const pill = rule('.v3c-idc .hr-blueprint-status.is-joined');
    expect(pill).toMatch(/color:\s*var\(--ink\)/);
    expect(pill).not.toMatch(/accent|blue|#[0-9a-f]{3,8}\b|rgb/i);
  });

  // v3 w2 (round 3): this used to assert an ink band. The prototype (hire-s2) keeps the band in the colleague's own
  // tone after joining and only the pill says 已加入; an ink band also read near-white in dark theme (--ink is the
  // light text colour there). So no rule recolours the band when joined.
  it('leaves the band in the colleague\'s own tone once joined: no joined rule recolours it', () => {
    expect(css).not.toMatch(/is-joined[^{}]*\.v3c-idc-band/);
    expect(css).toMatch(/\.v3c-idc-band \{[^}]*linear-gradient\(120deg, var\(--av-from\), var\(--av-to\)\)/);
  });
});

describe('the full-setup fold appears only when it has something to show', () => {
  // The first-task chip is hidden when the member gave an explicit first task, so that alone is not content.
  const bare = { explicitFirstTask: 'Introduce yourself in one sentence.', firstTaskAutostart: false, primaryUsers: [],
    coreOutputs: [], boundaries: '', permissionScope: null } as unknown as Partial<HrPreviewToolResult>;

  it('has no fold when only the hidden first-task chip would be in it', async () => {
    mount('awaiting_confirmation', bare);
    await screen.findByRole('button', { name: /Looks good, create it/ });
    expect(document.querySelector('details.hr-blueprint-more')).toBeNull();
  });

  it('has the fold, without an empty chip row, when only boundaries are in it', async () => {
    mount('awaiting_confirmation', { ...bare, boundaries: 'Ask before sending anything outside.' });
    await screen.findByRole('button', { name: /Looks good, create it/ });
    expect(document.querySelector('details.hr-blueprint-more')).toBeTruthy();
    expect(document.querySelector('details.hr-blueprint-more .hr-blueprint-facts')).toBeNull();
  });

  it('keeps one rule for the nested configuration details, not a copy of it', () => {
    expect(css.match(/\.v3c-idc[^{}]*technical-details \{/g)).toHaveLength(1);
  });
});
