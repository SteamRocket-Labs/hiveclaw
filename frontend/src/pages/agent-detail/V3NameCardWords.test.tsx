/** @vitest-environment jsdom */
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';

const hr = vi.hoisted(() => ({ get: vi.fn(), confirm: vi.fn(), reject: vi.fn(), retry: vi.fn(), cancel: vi.fn() }));
vi.mock('../../api/domains/hrCreation', () => ({ hrCreationApi: hr }));
// The member reads Chinese: the words are checked in the real zh catalog, not in the English fallbacks.
vi.mock('react-i18next', () => ({ useTranslation: () => ({
  t: (key: string, fallback?: string | Record<string, unknown>, options?: Record<string, unknown>) => translateFromCatalog(zh, key, fallback as never, options as never),
  i18n: { language: 'zh' },
}) }));

import { HrBlueprintPreviewCard } from './HrBlueprintPreviewCard';
import type { HrPreviewToolResult } from './toolResultEnvelope';

afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

const preview: HrPreviewToolResult = {
  kind: 'hr_preview', blueprintId: 'draft-1', blueprintVersion: 1, blueprintHash: 'h', status: 'awaiting_confirmation',
  name: '周报助手', mission: '每周一整理销售数据，写好周报草稿给你看', firstMission: '下周一 9:00 发你第一份草稿',
  primaryUsers: ['你'], coreOutputs: ['读销售台账'], boundaries: '对外发送、改动共享文件前先问你。', permissionScope: 'self',
  // risk "high" is the case where dropping the row matters most: the member never sees a raw risk class.
  firstTaskAutostart: false, sourceAttributions: [], riskClass: 'high', missingGates: [], knowledgeDebt: [], confirmationRequirements: [],
  readyNow: [], willInstall: [], deferredCapabilities: [], warnings: [], manualSteps: [],
};
const mount = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
  <MemoryRouter><HrBlueprintPreviewCard agentId="assistant" preview={preview} /></MemoryRouter></QueryClientProvider>);

describe('v3 name card speaks the member\'s words', () => {
  it('asks with plain buttons and plain field labels, and shows no builder wording or risk class', async () => {
    hr.get.mockResolvedValue({ blueprint_id: 'draft-1', blueprint_version: 1, draft_status: 'awaiting_confirmation', blueprint: {} });
    mount();
    expect(await screen.findByRole('button', { name: '就这样，建吧' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '改一改' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '拒绝' })).toBeTruthy();
    const text = document.body.textContent || '';
    for (const label of ['谁能用', '第一件事', '建好后', '帮谁', '交出什么']) expect(text).toContain(label);
    expect(text).toContain('先不做，等你吩咐');
    // The first mission is "第一件事"; the autostart chip does not claim to be the first thing (it said "none yet" next to a first mission).
    expect(text).not.toContain('首个任务');
    expect(text).not.toMatch(/第一件事[:：]\s*先不做/);
    for (const builderWord of ['确认并创建', '要求修改', '访问范围', '风险', '首任务', '主要服务对象', '核心交付物', '常规', '高风险']) {
      expect(text, builderWord).not.toContain(builderWord);
    }
  });

  it('says a created colleague has joined, and its main button greets it at the same address as before', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    hr.get.mockResolvedValue({ blueprint_id: 'draft-1', blueprint_version: 1, draft_status: 'completed', created_agent_id: 'agent-9', blueprint: {} });
    mount();
    const greet = await screen.findByRole('button', { name: '去跟它打个招呼' });
    expect(document.querySelector('.hr-blueprint-status')?.textContent).toBe('已加入');
    expect(document.body.textContent).not.toMatch(/已创建|前往详情页/);
    fireEvent.click(greet);
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/agents/agent-9'));
  });
});
