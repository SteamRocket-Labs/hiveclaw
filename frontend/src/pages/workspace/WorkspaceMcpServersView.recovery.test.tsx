// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import en from '../../i18n/en.json';
import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import WorkspaceMcpServersView from './WorkspaceMcpServersView';

const mocks = vi.hoisted(() => ({
  listEnterpriseMcpServers: vi.fn(),
  getMcpOAuthStatus: vi.fn(),
  startMcpOAuth: vi.fn(),
  listEnterpriseMcpServerTools: vi.fn(),
  reviewEnterpriseMcpServerToolMetadata: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => translateFromCatalog(zh, key, fallback),
    i18n: { language: 'zh' },
  }),
}));

vi.mock('../../api/domains/extensions', () => ({
  extensionsApi: {
    listEnterpriseMcpServers: mocks.listEnterpriseMcpServers,
    getMcpOAuthStatus: mocks.getMcpOAuthStatus,
    startMcpOAuth: mocks.startMcpOAuth,
    listEnterpriseMcpServerTools: mocks.listEnterpriseMcpServerTools,
    reviewEnterpriseMcpServerToolMetadata: mocks.reviewEnterpriseMcpServerToolMetadata,
  },
}));

const historical = 'b'.repeat(64);
const firstDigest = 'a'.repeat(64);
const reloadedDigest = 'c'.repeat(64);

function candidate(fingerprint: string, permissions: string[], runtimeApproved = false) {
  return {
    tool_id: 'tool-1',
    tool_name: 'issue_search',
    display_name: 'Issue Search',
    canonical_description: 'Search issues by query.',
    canonical_schema: { type: 'object' },
    raw_description: '<script>window.pwned=true</script>',
    raw_schema: { type: 'object' },
    metadata_fingerprint: fingerprint,
    reviewed_fingerprint: runtimeApproved ? fingerprint : historical,
    activation: {
      endpoint: 'https://mcp.example/review',
      package: 'acme.ledger',
      permissions,
      configuration: {
        transport: 'sse',
        headers: { Authorization: 'set' },
        credential: 'set',
      },
    },
    risk_flags: [],
    trust_status: runtimeApproved ? 'approved' : 'approved',
    trust_tier: 'admin_approved',
    reviewed_by: null,
    reviewed_at: null,
    runtime_approved: runtimeApproved,
  };
}

describe('MCP metadata review recovery', () => {
  afterEach(() => cleanup());

  it('submits no authored description when the platform default is unchanged', async () => {
    mocks.listEnterpriseMcpServers.mockReset().mockResolvedValue([{ id: 'server-1', name: '账本', server_key: 'ledger',
      status: 'pending_review', auth_status: 'none', transport: 'sse', tool_count: 1, agent_count: 0, agents: [] }]);
    const pending = { ...candidate(firstDigest, ['ledger:read']), trust_status: 'pending_review',
      trust_tier: 'external_unreviewed', reviewed_fingerprint: null };
    mocks.listEnterpriseMcpServerTools.mockReset().mockResolvedValue([pending]);
    mocks.reviewEnterpriseMcpServerToolMetadata.mockReset().mockResolvedValue({ runtime_approved: true });
    render(<WorkspaceMcpServersView selectedTenantId="company-default" />);
    // v3 w2: plain Chinese label replacing 审查元数据 (admin-s5)
    fireEvent.click(await screen.findByRole('button', { name: '查看并审核能力' }));
    expect((await screen.findByLabelText('审核后的工具用途') as HTMLTextAreaElement).value).toBe(pending.canonical_description);
    fireEvent.click(screen.getByRole('button', { name: '批准工具' }));
    await waitFor(() => expect(mocks.reviewEnterpriseMcpServerToolMetadata).toHaveBeenCalledExactlyOnceWith(
      'server-1', 'issue_search', { decision: 'approve', expected_fingerprint: firstDigest }));
  });

  it('reloads the API candidate after a stale rejection and approves that digest', async () => {
    expect(en.enterprise.tools.mcpActivationEndpoint).toBe('Endpoint');
    expect(zh.enterprise.tools.mcpActivationEndpoint).toBe('连接地址');
    expect(zh.enterprise.tools.mcpPreviouslyApproved).toBe('先前已批准');
    mocks.listEnterpriseMcpServers.mockResolvedValue([
      {
        id: 'server-1',
        name: '账本',
        server_key: 'ledger',
        status: 'connected',
        auth_status: 'configured',
        transport: 'sse',
        tool_count: 1,
        agent_count: 0,
        agents: [],
      },
    ]);
    mocks.listEnterpriseMcpServerTools
      .mockResolvedValueOnce([candidate(firstDigest, ['ledger:read'])])
      .mockResolvedValueOnce([candidate(reloadedDigest, ['ledger:admin'])])
      .mockResolvedValueOnce([candidate(reloadedDigest, ['ledger:admin'], true)]);
    mocks.reviewEnterpriseMcpServerToolMetadata
      .mockRejectedValueOnce(new Error('MCP metadata fingerprint changed; reload before reviewing'))
      .mockResolvedValueOnce({
        tool_name: 'issue_search',
        trust_status: 'approved',
        runtime_approved: true,
      });

    render(<WorkspaceMcpServersView selectedTenantId="tenant-1" />);
    // v3 w2: plain Chinese label replacing 审查元数据 (admin-s5)
    fireEvent.click(await screen.findByRole('button', { name: '查看并审核能力' }));

    expect(await screen.findByText('https://mcp.example/review')).toBeTruthy();
    expect(screen.getByText('acme.ledger')).toBeTruthy();
    expect(screen.getByText('ledger:read')).toBeTruthy();
    expect(screen.getByText('已设置')).toBeTruthy();
    expect(screen.getByText('先前已批准')).toBeTruthy();
    expect(screen.getByText('暂不可使用')).toBeTruthy();
    expect(screen.getByText(/<script>/)).toBeTruthy();
    expect(document.body.innerHTML).not.toContain('<script>window.pwned=true</script>');
    expect(document.body.innerHTML).not.toContain('synthetic-header-secret');

    fireEvent.click(screen.getByRole('button', { name: '批准工具' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'MCP metadata fingerprint changed; reload before reviewing',
    );
    expect(screen.getByText('暂不可使用')).toBeTruthy();
    expect(mocks.reviewEnterpriseMcpServerToolMetadata).toHaveBeenCalledWith('server-1', 'issue_search', {
      decision: 'approve',
      expected_fingerprint: firstDigest,
      canonical_description: 'Search issues by query.',
    });

    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    // v3 w2: plain Chinese label replacing 审查元数据 (admin-s5)
    fireEvent.click(screen.getByRole('button', { name: '查看并审核能力' }));
    expect(await screen.findByText('ledger:admin')).toBeTruthy();
    const description = screen.getByLabelText('审核后的工具用途') as HTMLTextAreaElement;
    fireEvent.change(description, { target: { value: 'Search the reviewed ledger.' } });
    fireEvent.click(screen.getByRole('button', { name: '批准工具' }));

    await waitFor(() => expect(screen.getByText('可使用')).toBeTruthy());
    expect(screen.queryByText('先前已批准')).toBeNull();
    expect(mocks.reviewEnterpriseMcpServerToolMetadata).toHaveBeenLastCalledWith('server-1', 'issue_search', {
      decision: 'approve',
      expected_fingerprint: reloadedDigest,
      canonical_description: 'Search the reviewed ledger.',
    });
    // G4b r2: the approved tool shows its reviewed purpose read-only with the
    // revoke/edit actions; the 批准工具 / 拒绝 pair no longer renders.
    expect(screen.getByText('Search issues by query.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '批准工具' })).toBeNull();
    expect(screen.queryByRole('button', { name: '拒绝' })).toBeNull();
    expect(screen.getByRole('button', { name: '修改用途' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '撤销批准' })).toBeTruthy();
  });

  it('keeps revoke and edit on an approved tool through the existing review decisions', async () => {
    mocks.listEnterpriseMcpServers.mockResolvedValue([{ id: 'server-1', name: 'DeepWiki', server_key: 'deepwiki',
      status: 'connected', auth_status: 'none', oauth_configured: false, transport: 'streamable_http',
      tool_count: 1, agent_count: 0, agents: [] }]);
    mocks.listEnterpriseMcpServerTools.mockResolvedValue([candidate(firstDigest, ['wiki:read'], true)]);
    mocks.reviewEnterpriseMcpServerToolMetadata.mockReset().mockResolvedValue({ runtime_approved: true });
    render(<WorkspaceMcpServersView selectedTenantId="tenant-1" />);
    // v3 w2: plain Chinese label replacing 审查元数据 (admin-s5)
    fireEvent.click(await screen.findByRole('button', { name: '查看并审核能力' }));
    await screen.findByText('可使用');
    // Edit: 修改用途 reveals the editor prefilled with the approved purpose.
    fireEvent.click(screen.getByRole('button', { name: '修改用途' }));
    const editor = screen.getByLabelText('审核后的工具用途') as HTMLTextAreaElement;
    expect(editor.value).toBe('Search issues by query.');
    fireEvent.change(editor, { target: { value: '只读查询 wiki，回答成员问题。' } });
    fireEvent.click(screen.getByRole('button', { name: '批准工具' }));
    await waitFor(() => expect(mocks.reviewEnterpriseMcpServerToolMetadata).toHaveBeenCalledWith(
      'server-1', 'issue_search',
      { decision: 'approve', expected_fingerprint: firstDigest, canonical_description: '只读查询 wiki，回答成员问题。' }));
    // Revoke: 撤销批准 submits the existing reject decision.
    fireEvent.click(await screen.findByRole('button', { name: '撤销批准' }));
    await waitFor(() => expect(mocks.reviewEnterpriseMcpServerToolMetadata).toHaveBeenLastCalledWith(
      'server-1', 'issue_search', { decision: 'reject', expected_fingerprint: firstDigest }));
  });

  it('keeps the purpose editor open with the draft when the review request fails, and 取消 leaves silently', async () => {
    mocks.listEnterpriseMcpServers.mockResolvedValue([{ id: 'server-1', name: 'DeepWiki', server_key: 'deepwiki',
      status: 'connected', auth_status: 'none', oauth_configured: false, transport: 'streamable_http',
      tool_count: 1, agent_count: 0, agents: [] }]);
    mocks.listEnterpriseMcpServerTools.mockResolvedValue([candidate(firstDigest, ['wiki:read'], true)]);
    mocks.reviewEnterpriseMcpServerToolMetadata.mockReset()
      .mockRejectedValueOnce(new Error('MCP metadata description must be 1-500 characters'))
      .mockResolvedValue({ runtime_approved: true });
    render(<WorkspaceMcpServersView selectedTenantId="tenant-1" />);
    // v3 w2: plain Chinese label replacing 审查元数据 (admin-s5)
    fireEvent.click(await screen.findByRole('button', { name: '查看并审核能力' }));
    await screen.findByText('可使用');
    fireEvent.click(screen.getByRole('button', { name: '修改用途' }));
    const editor = screen.getByLabelText('审核后的工具用途') as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: '这句超长的用途会被后端拒绝' } });
    // The failing request keeps the editor and the draft (G4b final, fix 7).
    fireEvent.click(screen.getByRole('button', { name: '批准工具' }));
    await screen.findByRole('alert');
    const kept = screen.getByLabelText('审核后的工具用途') as HTMLTextAreaElement;
    expect(kept.value).toBe('这句超长的用途会被后端拒绝');
    // 取消 leaves edit mode without sending anything.
    const callsBefore = mocks.reviewEnterpriseMcpServerToolMetadata.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.getByTestId('mcp-approved-purpose')).toBeTruthy();
    expect(screen.getByRole('button', { name: '修改用途' })).toBeTruthy();
    expect(mocks.reviewEnterpriseMcpServerToolMetadata.mock.calls.length).toBe(callsBefore);
    // A successful submit still closes the editor.
    fireEvent.click(screen.getByRole('button', { name: '修改用途' }));
    fireEvent.change(screen.getByLabelText('审核后的工具用途'), { target: { value: '只读查询 wiki。' } });
    fireEvent.click(screen.getByRole('button', { name: '批准工具' }));
    await waitFor(() => expect(screen.getByTestId('mcp-approved-purpose')).toBeTruthy());
  });

  it('omits the OAuth action for a no-auth server, pending or connected, but keeps it when authorization is involved', async () => {
    // G4b r2: a public no-auth connection never shows OAuth 授权 — the ruling
    // covers pending_review (right after import) as well as connected.
    mocks.listEnterpriseMcpServers.mockResolvedValue([
      { id: 'public-1', name: 'DeepWiki', server_key: 'deepwiki', status: 'connected',
        auth_status: 'none', oauth_configured: false, transport: 'streamable_http', tool_count: 3, agent_count: 0, agents: [] },
      { id: 'pending-1', name: 'Fresh docs', server_key: 'fresh', status: 'pending_review',
        auth_status: 'none', oauth_configured: false, transport: 'sse', tool_count: 1, agent_count: 0, agents: [] },
      { id: 'oauth-1', name: 'Ledger', server_key: 'ledger', status: 'connected',
        auth_status: 'none', oauth_configured: true, transport: 'sse', tool_count: 1, agent_count: 0, agents: [] },
      { id: 'needs-1', name: 'Docs', server_key: 'docs', status: 'needs_auth',
        auth_status: 'none', transport: 'sse', tool_count: 1, agent_count: 0, agents: [] },
    ]);
    render(<WorkspaceMcpServersView selectedTenantId="tenant-1" />);
    await screen.findByText('DeepWiki');
    // Exactly two OAuth actions remain: the configured and the needs_auth servers.
    // v3 w2: the button label OAuth 授权 became 登录授权 (plain words for admins); the rule it guards is unchanged.
    expect(screen.queryAllByRole('button', { name: '登录授权' })).toHaveLength(2);
  });
});

it('keeps the workspace OAuth draft and pending link through manual status and server readback', async () => {
  mocks.listEnterpriseMcpServers.mockResolvedValue([{ id: 'server-1', name: 'Company documents', server_key: 'docs',
    status: 'needs_auth', auth_status: 'none', transport: 'sse', tool_count: 1, agent_count: 0, agents: [] }]);
  mocks.getMcpOAuthStatus.mockResolvedValue({ auth_status: 'none', attempt: { id: 'pending', outcome: 'pending' },
    registration: { authorization_endpoint: 'https://auth.test/authorize', token_endpoint: 'https://auth.test/token', client_id: 'client', redirect_uri: 'https://hive.test/callback' } });
  mocks.startMcpOAuth.mockResolvedValue({ authorization_url: 'https://auth.test/authorize?state=pending', attempt_id: 'pending' });
  const view = render(<WorkspaceMcpServersView selectedTenantId="tenant-1" />);
  // v3 w2: the button label OAuth 授权 became 登录授权 (plain words for admins); the flow it opens is unchanged.
  fireEvent.click(await screen.findByRole('button', { name: '登录授权' }));
  await waitFor(() => expect((screen.getByLabelText('客户端 ID') as HTMLInputElement).value).toBe('client'));
  fireEvent.change(screen.getByLabelText('请求范围（可选）'), { target: { value: 'documents:read' } });
  fireEvent.click(screen.getByRole('button', { name: '生成授权链接' }));
  await screen.findByRole('link', { name: '前往应用授权' });
  const before = mocks.listEnterpriseMcpServers.mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: '回读授权状态' }));
  await waitFor(() => expect(mocks.listEnterpriseMcpServers.mock.calls.length).toBeGreaterThan(before));
  expect(screen.getByRole('link', { name: '前往应用授权' })).toBeTruthy();
  expect((screen.getByLabelText('请求范围（可选）') as HTMLInputElement).value).toBe('documents:read');
  view.rerender(<WorkspaceMcpServersView selectedTenantId="tenant-2" />);
  await waitFor(() => expect(screen.queryByLabelText('客户端 ID')).toBeNull());
});
