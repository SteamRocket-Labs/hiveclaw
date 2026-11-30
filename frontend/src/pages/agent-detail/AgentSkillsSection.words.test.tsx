// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import AgentSkillsSection from './AgentSkillsSection';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
      translateFromCatalog(zh, key, fallbackOrOptions, options),
    i18n: { language: 'zh' },
  }),
}));

const mocks = vi.hoisted(() => ({
  getAgentExtensions: vi.fn(),
  importSkill: vi.fn(),
  uninstallSkill: vi.fn(),
  list: vi.fn(),
  toast: vi.fn(),
}));
vi.mock('../../api/domains/extensions', () => ({ extensionsApi: { getAgentExtensions: mocks.getAgentExtensions } }));
vi.mock('../../api/domains/files', () => ({ fileApi: { importSkill: mocks.importSkill, uninstallSkill: mocks.uninstallSkill } }));
vi.mock('../../api/domains/skills', () => ({ skillApi: { list: mocks.list, clawhub: { search: vi.fn() }, agentImport: {} } }));
vi.mock('../../components/AppDialogs', () => ({ showAppToast: mocks.toast }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderSection() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <AgentSkillsSection agentId="agent-1" />
    </QueryClientProvider>,
  );
}

describe('AgentSkillsSection uses the same display names as the settings list (v3 w2 repair S6)', () => {
  it('shows shipped skills by their Chinese name in the installed list and keeps typed or third-party names as they are', async () => {
    mocks.getAgentExtensions.mockResolvedValue({
      skills: [
        { id: 'DingTalk Integration', name: 'DingTalk Integration', folder_name: 'dingtalk-integration', source: 'workspace', status: 'available' },
        { id: 'Quarterly Mail Playbook', name: 'Quarterly Mail Playbook', folder_name: 'email-guide', source: 'workspace', status: 'available' },
        { id: 'skill-creator', name: 'skill-creator', source: 'clawhub_skill', status: 'installed' },
      ],
      mcp_servers: [],
    });
    const { container } = renderSection();

    expect(await screen.findByText('钉钉协作')).toBeTruthy();
    expect(container.textContent).toContain('Quarterly Mail Playbook');
    expect(container.textContent).toContain('skill-creator');
    expect(container.textContent).not.toContain('DingTalk Integration');
    expect(container.textContent).not.toContain('技能创建助手');
  });

  it('lists company library presets by Chinese name and description, without the raw folder id, and confirms the import in Chinese', async () => {
    mocks.getAgentExtensions.mockResolvedValue({ skills: [], mcp_servers: [] });
    // GET /skills/ (backend/app/api/skills.py:696-709): seeded presets carry is_builtin true and English text.
    mocks.list.mockResolvedValue([
      {
        id: 'sk-1',
        name: 'Skill Creator',
        description: 'Create new skills, modify and improve existing skills, and measure skill performance',
        category: 'development',
        icon: '🛠️',
        folder_name: 'skill-creator',
        is_builtin: true,
        is_default: true,
      },
      {
        id: 'sk-2',
        name: 'Sales Audit',
        description: 'Audit weekly sales numbers',
        category: 'general',
        icon: '📋',
        folder_name: 'sales-audit',
        is_builtin: false,
        is_default: false,
      },
    ]);
    mocks.importSkill.mockResolvedValue({ files_written: 3 });
    const { container } = renderSection();

    fireEvent.click(await screen.findByRole('button', { name: zh.agent.skills.importPreset }));
    expect(await screen.findByText('技能创建助手')).toBeTruthy();
    expect(container.textContent).toContain('创建、修改和优化同事可复用的技能做法');
    expect(container.textContent).toContain('Sales Audit');
    expect(container.textContent).toContain('Audit weekly sales numbers');
    expect(container.textContent).not.toContain('Skill Creator');
    expect(container.textContent).not.toContain('Create new skills');
    expect(container.textContent).not.toContain('📁');
    expect(container.textContent).not.toContain('skill-creator');
    expect(container.textContent).not.toContain('sales-audit');

    const importButtons = screen.getAllByRole('button', { name: /导入/ }).filter((button) => button.className.includes('agent-skills-import-btn'));
    fireEvent.click(importButtons[0]!);
    await waitFor(() => expect(mocks.importSkill).toHaveBeenCalledWith('agent-1', 'sk-1'));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
    const message = String(mocks.toast.mock.calls[0]![0]);
    expect(message).toContain('技能创建助手');
    expect(message).not.toContain('Imported');
    expect(message).not.toContain('Skill Creator');
  });
});
