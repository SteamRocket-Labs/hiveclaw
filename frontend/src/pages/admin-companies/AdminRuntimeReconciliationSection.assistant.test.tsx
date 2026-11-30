// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import type { RuntimeReconciliationTask } from '../../api/domains/admin';
import AdminRuntimeReconciliationSection from './AdminRuntimeReconciliationSection';

const mocks = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock('../../api/domains/admin', () => ({
  adminApi: {
    listRuntimeReconciliation: mocks.list, getRuntimeReconciliation: vi.fn(),
    applyRuntimeReconciliationAction: vi.fn(), repairRuntimeReconciliationProjections: vi.fn(),
  },
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
      translateFromCatalog(zh, key, fallbackOrOptions, options),
    i18n: { language: 'zh' },
  }),
}));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

// A platform admin reads another company's task; that company's default assistant is stored as "My Assistant".
const task: RuntimeReconciliationTask = {
  task_id: 'task-assistant-1', tenant_id: 'tenant-1', task_type: 'web_chat_run', status: 'needs_reconciliation',
  child_agent_id: 'their-assistant', child_agent_name: 'My Assistant', reason: 'ambiguous_provider_send',
  side_effect_risk: 'unknown', retry_allowed: false, created_at: '2026-08-26T00:00:00Z', supported_actions: ['archive'],
};

it('v3 w3: a task row names another company\'s stored "My Assistant" as the neutral 助理, in the row and in its button labels', async () => {
  mocks.list.mockResolvedValue([task]);
  const { container } = render(<AdminRuntimeReconciliationSection initialTenantId="tenant-1" initialTasks={[task]} />);
  await screen.findByText('助理');
  expect(container.querySelector('.admin-reconcile-label')?.textContent).toBe('助理');
  const labels = Array.from(container.querySelectorAll('[aria-label]')).map((el) => el.getAttribute('aria-label') || '');
  expect(labels.some((label) => label.endsWith('— 助理'))).toBe(true);
  expect(container.textContent).not.toContain('My Assistant');
  expect(labels.join('|')).not.toContain('My Assistant');
});
