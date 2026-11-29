// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '../../i18n';
import { agentApi } from '../../api/domains/agents';
import { companyKnowledgeApi } from '../../api/domains/companyKnowledge';
import { fileApi } from '../../api/domains/files';
import { knowledgeApi } from '../../api/domains/knowledge';

vi.mock('../../api/domains/agents', () => ({
  agentApi: {
    list: vi.fn(),
  },
}));

vi.mock('../../api/domains/files', () => ({
  fileApi: {
    list: vi.fn(),
    read: vi.fn(),
    versions: vi.fn(),
    readVersion: vi.fn(),
    download: vi.fn(),
  },
}));

vi.mock('../../api/domains/knowledge', () => ({
  knowledgeApi: {
    myPersonalDocuments: vi.fn(),
    myPersonalDocument: vi.fn(),
    myPersonalDocumentSourcePreview: vi.fn(),
    myPersonalSearch: vi.fn(),
    myPersonalIngest: vi.fn(),
    myPersonalImportFile: vi.fn(),
    myPersonalImportUrl: vi.fn(),
    myPersonalImportJobs: vi.fn(),
    myPersonalRetryImportJob: vi.fn(),
    myPersonalCancelImportJob: vi.fn(),
    myPersonalPatchDocument: vi.fn(),
    myPersonalRestoreDocument: vi.fn(),
    myPersonalRebuildDocument: vi.fn(),
    myPersonalGraph: vi.fn(),
    myPersonalGrants: vi.fn(),
    myPersonalCreateGrant: vi.fn(),
    myPersonalDeleteGrant: vi.fn(),
    myPersonalProposals: vi.fn(),
    myPersonalDecideProposal: vi.fn(),
    myPersonalDocumentRevisions: vi.fn(),
    myPersonalRollbackDocument: vi.fn(),
  },
}));

vi.mock('../../api/domains/companyKnowledge', () => ({
  companyKnowledgeApi: {
    listLibrary: vi.fn(),
    searchLibrary: vi.fn(),
    readLibrary: vi.fn(),
    listIntakes: vi.fn(),
    submitPersonal: vi.fn(),
    retryIntake: vi.fn(),
  },
}));

import PersonalKnowledge from '../PersonalKnowledge';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockAgents = vi.mocked(agentApi);
const mockFiles = vi.mocked(fileApi);
const mockKnowledge = vi.mocked(knowledgeApi);
const mockCompany = vi.mocked(companyKnowledgeApi);

function renderLibrary(initialEntry = '/knowledge') {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <PersonalKnowledge />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  await i18n.changeLanguage('zh');

  mockAgents.list.mockResolvedValue([
    { id: 'agent-1', name: '我的助理', role_description: '你的总助理', status: 'idle' } as never,
    { id: 'agent-2', name: '周报助手', role_description: '整理周报', status: 'idle' } as never,
  ]);
  // v3 fix: mock real backend files.py layout (root has workspace/, deliverables live under workspace/).
  mockFiles.list.mockImplementation(async (agentId: string, path?: string) => {
    if (!path) {
      return [
        { name: 'workspace', path: 'workspace', type: 'directory' as const, is_dir: true, size: 0, modified_at: '2026-11-29T09:00:00Z' },
        ...(agentId === 'agent-1'
          ? [{ name: 'soul.md', path: 'soul.md', type: 'file' as const, is_dir: false, size: 600, modified_at: '2026-11-29T08:00:00Z' }]
          : []),
      ];
    }
    if (agentId === 'agent-1' && path === 'workspace') {
      return [
        { name: 'reports', path: 'workspace/reports', type: 'directory', is_dir: true, size: 0, modified_at: '2026-11-29T09:19:00Z' },
      ];
    }
    if (agentId === 'agent-1' && path === 'workspace/reports') {
      return [
        { name: '销售分析报告.md', path: 'workspace/reports/销售分析报告.md', type: 'file', is_dir: false, size: 3200, modified_at: '2026-11-29T09:19:00Z' },
      ];
    }
    if (agentId === 'agent-2' && path === 'workspace') {
      return [
        { name: 'weekly', path: 'workspace/weekly', type: 'directory', is_dir: true, size: 0, modified_at: '2026-11-29T09:33:00Z' },
      ];
    }
    if (agentId === 'agent-2' && path === 'workspace/weekly') {
      return [
        { name: '本周销售周报.md', path: 'workspace/weekly/本周销售周报.md', type: 'file', is_dir: false, size: 5400, modified_at: '2026-11-29T09:33:00Z' },
      ];
    }
    return [];
  });
  mockFiles.read.mockResolvedValue({
    path: 'reports/销售分析报告.md',
    content: '# 销售分析报告\n\n企业版贡献了主要增长。',
  });
  mockFiles.versions.mockResolvedValue({
    path: 'reports/销售分析报告.md',
    current: { exists: true, content_hash: 'h1', size: 3200 },
    versions: [{ version_id: 'v-1', created_at: '2026-11-29T09:19:00Z', state: 'available', size: 3200, content_hash: 'h1', restorable: true }],
    total: 1,
    offset: 0,
    limit: 20,
    has_more: false,
    coverage_complete: true,
  });

  mockKnowledge.myPersonalDocuments.mockResolvedValue({
    documents: [
      {
        document_id: 'doc-saved-1',
        title: '报销流程（市场部）',
        source_kind: 'agent',
        source_uri: 'workspace://agent-1/reimbursement.md',
        source_sha256: 'a'.repeat(64),
        source_ref: 'kb://person/user-1/documents/doc-saved-1',
        canonical_md_path: 'persons/user-1/kb/doc-saved-1.md',
        status: 'ready',
        sensitivity: 'internal',
        agent_searchable: true,
        segment_count: 4,
        created_at: '2026-11-29T10:04:00Z',
        updated_at: '2026-11-29T10:04:00Z',
        // v3 fix: no backend writes citation_count metadata.
        metadata: {},
      },
      {
        document_id: 'doc-chat-1',
        title: 'sales.csv',
        source_kind: 'chat_attachment',
        source_uri: 'chat://session-1/sales.csv',
        source_sha256: 'b'.repeat(64),
        source_ref: 'kb://person/user-1/documents/doc-chat-1',
        canonical_md_path: 'persons/user-1/kb/doc-chat-1.md',
        status: 'ready',
        sensitivity: 'internal',
        agent_searchable: true,
        segment_count: 2,
        created_at: '2026-11-29T09:18:00Z',
        updated_at: null,
        metadata: {},
      },
      {
        document_id: 'doc-upload-1',
        title: '2026 市场预算.xlsx',
        source_kind: 'upload',
        source_uri: 'upload://budget.xlsx',
        source_sha256: 'c'.repeat(64),
        source_ref: 'kb://person/user-1/documents/doc-upload-1',
        canonical_md_path: 'persons/user-1/kb/doc-upload-1.md',
        status: 'ready',
        sensitivity: 'internal',
        agent_searchable: true,
        segment_count: 6,
        created_at: '2026-11-12T08:00:00Z',
        updated_at: null,
        metadata: {},
      },
    ],
  });
  mockKnowledge.myPersonalDocument.mockResolvedValue({
    document_id: 'doc-saved-1',
    title: '报销流程（市场部）',
    source_kind: 'agent',
    source_uri: 'workspace://agent-1/reimbursement.md',
    source_sha256: 'a'.repeat(64),
    source_ref: 'kb://person/user-1/documents/doc-saved-1',
    canonical_md_path: 'persons/user-1/kb/doc-saved-1.md',
    status: 'ready',
    sensitivity: 'internal',
    agent_searchable: true,
    segment_count: 1,
    created_at: '2026-11-29T10:04:00Z',
    updated_at: '2026-11-29T10:04:00Z',
    // v3 fix: no backend writes citation_count metadata.
    metadata: {},
    segments: [{ segment_id: 'seg-1', position: 0, heading_path: ['步骤'], content: '发票抬头写公司全称。', token_count: 10 }],
  });
  mockKnowledge.myPersonalDocumentRevisions.mockResolvedValue({ revisions: [] });
  mockKnowledge.myPersonalImportJobs.mockResolvedValue({ jobs: [] });
  mockKnowledge.myPersonalProposals.mockResolvedValue({
    proposals: [
      {
        proposal_id: 'prop-1',
        owner_user_id: 'user-1',
        proposed_by_agent_id: 'agent-1',
        delegated_by_agent_id: null,
        delegation_id: null,
        title: '周会纪要（11-28）',
        content: '本周市场活动复盘要点。',
        content_hash: 'd'.repeat(64),
        baseline_document_id: null,
        baseline_revision_id: null,
        baseline_content_hash: null,
        diff_unified: '+本周市场活动复盘要点。',
        target_collection: 'notes',
        source_refs: ['session://1'],
        sensitivity: 'PL1_public',
        purpose: '整理自 11-28 对话',
        dedupe_key: 'weekly-notes',
        idempotency_key: 'idem-1',
        policy_outcome: 'ask',
        policy_reason_codes: [],
        status: 'pending',
        review_reason: null,
        document_id: null,
        revision_id: null,
        rollback_ref: null,
        created_at: '2026-11-28T11:00:00Z',
        updated_at: null,
      },
    ],
  });
  mockKnowledge.myPersonalDecideProposal.mockResolvedValue({
    proposal_id: 'prop-1',
    status: 'committed',
    document_id: 'doc-new-1',
  } as never);
  mockKnowledge.myPersonalIngest.mockResolvedValue({
    document_id: 'doc-ingested-1',
    source_sha256: 'e'.repeat(64),
    artifact_hash: 'f'.repeat(64),
    canonical_md_path: 'persons/user-1/kb/ingested.md',
    segment_count: 1,
    status: 'ready',
  });
  mockKnowledge.myPersonalPatchDocument.mockResolvedValue({
    document_id: 'doc-chat-1',
    status: 'archived',
  } as never);

  mockCompany.listIntakes.mockResolvedValue([]);
  mockCompany.submitPersonal.mockResolvedValue(undefined);
  mockCompany.listLibrary.mockResolvedValue({
    documents: [
      {
        publicationKey: 'pub-secret-1',
        documentKey: 'cdoc-secret-1',
        title: '报销制度 2026',
        area: 'general',
        sensitivity: 'company',
        version: 3,
        validFrom: '2026-11-02T00:00:00Z',
        validUntil: null,
      },
      {
        publicationKey: 'pub-secret-2',
        documentKey: 'cdoc-secret-2',
        title: '报销流程（市场部）',
        area: 'team_notes',
        sensitivity: 'company',
        version: 1,
        validFrom: '2026-11-29T14:20:00Z',
        validUntil: null,
      },
    ],
  });
  mockCompany.readLibrary.mockResolvedValue({
    publicationKey: 'pub-secret-2',
    documentKey: 'cdoc-secret-2',
    title: '报销流程（市场部）',
    area: 'team_notes',
    sensitivity: 'company',
    version: 1,
    content: '1. 在飞书报销提单。\n2. 发票抬头写公司全称。',
    truncated: false,
  });
});

afterEach(() => {
  cleanup();
});

describe('v3 资料 (Library) four-tab page', () => {
  it('renders 成果 by default (library-s1), filters by colleague, and saves a result to 我的资料', async () => {
    renderLibrary('/knowledge?tab=results');

    await screen.findByText('销售分析报告.md');
    expect(screen.getByText('本周销售周报.md')).toBeTruthy();

    // Filter to 周报助手
    fireEvent.click(screen.getByRole('tab', { name: '周报助手' }));
    expect(screen.getByText('本周销售周报.md')).toBeTruthy();
    expect(screen.queryByText('销售分析报告.md')).toBeNull();

    // Switch back to 全部 and save 销售分析报告.md
    fireEvent.click(screen.getByRole('tab', { name: '全部' }));
    const saveButtons = await screen.findAllByRole('button', { name: '存进资料' });
    fireEvent.click(saveButtons[0]);

    await waitFor(() => {
      expect(mockFiles.read).toHaveBeenCalled();
      expect(mockKnowledge.myPersonalIngest).toHaveBeenCalled();
    });
  });

  it('groups 我的资料 into saved, chat, and uploads (library-s2), and supports removing an item', async () => {
    renderLibrary('/knowledge?tab=mine');

    await screen.findByText('存下来的整理');
    expect(screen.getByText('对话里收到的')).toBeTruthy();
    expect(screen.getByText('你上传的')).toBeTruthy();
    expect(screen.getByText('报销流程（市场部）')).toBeTruthy();
    expect(screen.getByText('sales.csv')).toBeTruthy();
    expect(screen.getByText('2026 市场预算.xlsx')).toBeTruthy();

    // Open row menu for sales.csv and remove it
    const moreButtons = screen.getAllByRole('button', { name: '更多' });
    fireEvent.click(moreButtons[1]);
    fireEvent.click(await screen.findByRole('menuitem', { name: '移除' }));

    await waitFor(() => {
      expect(mockKnowledge.myPersonalPatchDocument).toHaveBeenCalledWith('doc-chat-1', { status: 'archived' });
    });
  });

  it('supports submitting a personal item to company knowledge (memory-s3) and displays 审核中 (memory-s4)', async () => {
    mockCompany.listLibrary.mockResolvedValue({
      documents: [
        {
          publicationKey: 'pub-secret-1',
          documentKey: 'cdoc-secret-1',
          title: '报销制度 2026',
          area: 'general',
          sensitivity: 'company',
          version: 3,
          validFrom: '2026-11-02T00:00:00Z',
          validUntil: null,
        },
      ],
    });
    mockCompany.listIntakes
      .mockResolvedValueOnce([])
      .mockResolvedValue([
        {
          intakeKey: 'intake-1',
          reviewKey: 'rev-1',
          kind: 'personal',
          title: '报销流程（市场部）',
          sourceLabel: '报销流程（市场部）',
          area: 'team_notes',
          sensitivity: 'company',
          status: 'ready_for_review',
          recovery: 'none',
          attemptCount: 1,
          reviewStatus: 'submitted',
          createdAt: '2026-11-29T10:06:00Z',
          updatedAt: '2026-11-29T10:06:00Z',
        },
      ]);

    renderLibrary('/knowledge?tab=mine');
    await screen.findByText('报销流程（市场部）');

    const moreButtons = screen.getAllByRole('button', { name: '更多' });
    fireEvent.click(moreButtons[0]);
    fireEvent.click(await screen.findByRole('menuitem', { name: '提交到公司知识库' }));

    const dialog = await screen.findByRole('dialog', { name: '提交到公司知识库' });
    expect(dialog.textContent).toContain('发布的是一份副本，你资料里的原件不变');

    const submitBtn = screen.getByRole('button', { name: '提交审核' }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    fireEvent.change(screen.getByPlaceholderText(/写一句给审核人的理由/), {
      target: { value: '新人报销老出错，按这份做能少走弯路' },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    expect(submitBtn.disabled).toBe(false);

    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(mockCompany.submitPersonal).toHaveBeenCalledWith(
        expect.objectContaining({
          documentKey: 'doc-saved-1',
          purpose: '新人报销老出错，按这份做能少走弯路',
        }),
      );
    });

    await screen.findByText(/已提交/);
    await screen.findByText(/审核中/);
  });

  it('shows pending honey badge and allows viewing content, accepting, or dismissing proposals in 等你确认 (library-s3)', async () => {
    renderLibrary('/knowledge?tab=pending');

    await screen.findByText('想存：周会纪要（11-28）');
    // Honey badge count = 1 on 等你确认 nav link
    const navLink = screen.getByRole('link', { name: /等你确认/ });
    expect(navLink.textContent).toContain('1');

    // Expand content preview
    fireEvent.click(screen.getByRole('button', { name: '查看内容' }));
    expect(screen.getByText(/\+本周市场活动复盘要点。/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '存' }));
    await waitFor(() => {
      expect(mockKnowledge.myPersonalDecideProposal).toHaveBeenCalledWith(
        'prop-1',
        expect.objectContaining({ decision: 'approve' }),
      );
    });
  });

  it('supports dismissing (不存) a proposal in 等你确认 (library-s3)', async () => {
    mockKnowledge.myPersonalDecideProposal.mockResolvedValue({
      proposal_id: 'prop-1',
      status: 'rejected',
      document_id: null,
    } as never);

    renderLibrary('/knowledge?tab=pending');
    await screen.findByText('想存：周会纪要（11-28）');

    fireEvent.click(screen.getByRole('button', { name: '不存' }));
    await waitFor(() => {
      expect(mockKnowledge.myPersonalDecideProposal).toHaveBeenCalledWith(
        'prop-1',
        expect.objectContaining({ decision: 'reject' }),
      );
    });
  });

  it('renders read-only 公司知识 grouped by area with version, source, and zero internal ids (library-s4 / memory-s6)', async () => {
    renderLibrary('/knowledge?tab=company');

    await screen.findByText('报销制度 2026');
    expect(screen.getByText('报销流程（市场部）')).toBeTruthy();
    expect(screen.getByText(/第 3 版/)).toBeTruthy();
    // v3 fix: remove title-guessed "你提交的" and fabricated citation counts / fake citation line (no backend data).
    expect(screen.getByText(/第 1 版 · 团队整理发布/)).toBeTruthy();
    expect(screen.queryByText(/你提交的/)).toBeNull();
    expect(screen.queryByText(/被引用/)).toBeNull();

    // Privacy check: internal publication/document IDs never leak into the DOM
    expect(document.body.innerHTML).not.toContain('pub-secret-1');
    expect(document.body.innerHTML).not.toContain('cdoc-secret-1');

    // Clicking opens read-only reader with real published content (no fake citation line)
    fireEvent.click(screen.getByText('报销流程（市场部）'));
    await screen.findByText(/在飞书报销提单/);
    expect(screen.queryByText(/公司知识 · 报销流程（市场部） 第 1 版/)).toBeNull();
  });
});
