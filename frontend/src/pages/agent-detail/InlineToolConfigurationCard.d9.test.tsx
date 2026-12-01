// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import InlineToolConfigurationCard from './InlineToolConfigurationCard';

// D9 card wording, read in the language members see: who cannot see a value they enter, and where an API key goes.
const translate = (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
  translateFromCatalog(zh, key, fallbackOrOptions, options);
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: translate }) }));
vi.mock('../../stores', () => {
  const state = { user: { id: 'requester', role: 'member' } };
  return { useAuthStore: Object.assign((selector: (value: typeof state) => unknown) => selector(state), { getState: () => state }) };
});
const api = vi.hoisted(() => ({ getSessionToolConfiguration: vi.fn(), listApiAccounts: vi.fn() }));
vi.mock('../../api/domains/tools', () => ({ toolsApi: api }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const generic = { id: 'search', name: 'web_search', display_name: 'Search', type: 'builtin', agent_config: {}, global_config: {},
  config_schema: { fields: [{ key: 'api_key', label: 'API key', type: 'password' }] } };
const configurationFor = (name: string, tool: unknown, extra: object = {}) =>
  ({ state: 'waiting', target_agent_id: 'employee', target_agent_name: name, tool, ...extra });
const mount = () => render(<InlineToolConfigurationCard agentId="source" sessionId="work" questionId="question" question="配置搜索" onAnswer={vi.fn()} />);

it.each([
  ['names the colleague', 'Analyst', 'Analyst看不到你填的值，由系统在用到时代为使用。'],
  ['names the default assistant 我的助理, not the stored English name', 'My Assistant', '我的助理看不到你填的值，由系统在用到时代为使用。'],
  ['falls back to 同事 when the name is empty', '', '同事看不到你填的值，由系统在用到时代为使用。'],
])('the generic tool card %s and claims no domain', async (_label, name, line) => {
  api.getSessionToolConfiguration.mockResolvedValue(configurationFor(name, generic));
  mount();
  await screen.findByText(line);
  expect(document.body.textContent).not.toContain('凭据不会发送到会话中');
  expect(document.body.textContent).not.toContain('只发往');
  expect(document.body.textContent).not.toContain('只用在');
  expect(document.body.textContent).not.toContain('只在用这个工具时');
});

const company = { id: null, owner_user_id: null, name: 'Company API', is_configured: true, account_use_enabled: true, revision: 'company-revision' };
const personal = { id: 'personal', owner_user_id: 'requester', name: 'My API', is_configured: true, account_use_enabled: true, version: 2, grant_version: 1 };
const apiTool = { ...generic, id: 'crm', name: 'custom_api__crm__read', type: 'custom_api' };
const mountApiAccount = async (connection: unknown) => {
  api.getSessionToolConfiguration.mockResolvedValue(configurationFor('Analyst', apiTool,
    { state: 'saved', api_account_selection: { account_id: 'personal' }, can_manage_company_api_account: false }));
  api.listApiAccounts.mockResolvedValue([company, { ...personal, connection }]);
  mount();
  await screen.findByRole('option', { name: /My API/ });
};

it('the API account card shows the backend host and prints no URL, port, path or query', async () => {
  await mountApiAccount({ base_url: 'https://user:pw@CRM.Fixture.test:8443/v1?key=abc', method: 'GET', path: '/contacts', host: 'crm.fixture.test' });
  await screen.findByText('只发往 crm.fixture.test');
  const text = document.body.textContent || '';
  for (const raw of ['https://', 'user:pw', '8443', '/v1', '/contacts', 'key=abc', 'GET']) expect(text).not.toContain(raw);
});

it('the API account card trusts the backend host and does not parse base_url in the browser', async () => {
  await mountApiAccount({ base_url: 'https://other.fixture.test/v1', method: 'GET', path: '/contacts', host: 'strasse.example' });
  await screen.findByText('只发往 strasse.example');
  expect(document.body.textContent).not.toContain('other.fixture.test');
});

it.each([[null], [undefined]])('the API account card shows no destination line when the backend names no host (%s), even with a base_url', async (host) => {
  await mountApiAccount({ base_url: 'https://crm.fixture.test/v1', method: 'GET', path: '/contacts', host });
  expect(document.body.textContent).not.toContain('只发往');
  expect(document.body.textContent).not.toContain('crm.fixture.test');
  expect(document.body.textContent).not.toContain('/contacts');
});
