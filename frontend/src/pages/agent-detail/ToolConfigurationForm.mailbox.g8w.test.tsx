// @vitest-environment jsdom
// G8 run, member L connecting a mailbox: the form read 「Email provider」, 「Email address」, 「App password」 and English
// provider names in a Chinese interface. The labels arrive from the backend schema in English; the form translates them.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ToolConfigurationForm from './ToolConfigurationForm';
import type { AgentTool } from '../../api/domains/tools';
import en from '../../i18n/en.json';
import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';

const catalog = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
      translateFromCatalog(catalog.current!, key, fallbackOrOptions, options),
  }),
}));
vi.mock('../../stores', () => {
  const state = { user: { id: 'member', role: 'member' } };
  return { useAuthStore: Object.assign((selector: (value: typeof state) => unknown) => selector(state), { getState: () => state }) };
}); 
afterEach(cleanup);

// The schema exactly as backend/app/services/email_accounts.py personal_config_schema sends it.
const providers = [['qq', 'QQ Mail'], ['163', '163 Mail'], ['gmail', 'Gmail'], ['outlook', 'Outlook / Microsoft 365'],
  ['qq_enterprise', 'Tencent Enterprise Mail'], ['aliyun', 'Alibaba Enterprise Mail'], ['custom', 'Company mail server']];
const mailbox = {
  agent_config: {}, global_config: {},
  config_schema: { fields: [
    { key: 'email_provider', label: 'Email provider', type: 'select', default: 'gmail', options: providers.map(([value, label]) => ({ value, label })) },
    { key: 'email_address', label: 'Email address' },
    { key: 'auth_code', label: 'App password', type: 'password' },
  ] },
} as unknown as AgentTool;

describe('the mailbox form speaks the interface language (G8 item 4)', () => {
  it('shows Chinese labels and provider names', () => {
    catalog.current = zh;
    const { container } = render(<ToolConfigurationForm tool={mailbox} onSave={vi.fn()} />);
    expect(screen.getByLabelText('邮箱服务商')).toBeTruthy();
    expect(screen.getByLabelText('邮箱地址')).toBeTruthy();
    expect(screen.getByLabelText('应用密码')).toBeTruthy();
    const options = Array.from(container.querySelectorAll('option')).map((option) => option.textContent);
    expect(options).toEqual(['QQ 邮箱', '163 邮箱', 'Gmail', 'Outlook / Microsoft 365', '腾讯企业邮箱', '阿里企业邮箱', '公司邮件服务器']);
    for (const english of ['Email provider', 'Email address', 'App password', 'Company mail server']) {
      expect(container.textContent).not.toContain(english);
    }
  });

  it('keeps the English labels in English', () => {
    catalog.current = en;
    render(<ToolConfigurationForm tool={mailbox} onSave={vi.fn()} />);
    expect(screen.getByLabelText('Email provider')).toBeTruthy();
    expect(screen.getByLabelText('Email address')).toBeTruthy();
    expect(screen.getByLabelText('App password')).toBeTruthy();
  });

  it('leaves another tool\'s auth_code field with the label its own schema sent', () => {
    catalog.current = zh;
    const other = { agent_config: {}, global_config: {}, config_schema: { fields: [{ key: 'auth_code', label: 'Vendor code', type: 'password' }] } } as unknown as AgentTool;
    render(<ToolConfigurationForm tool={other} onSave={vi.fn()} />);
    expect(screen.getByLabelText('Vendor code')).toBeTruthy();
  });
});
