// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '../../i18n';
import { ApiError } from '../../api/core';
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
import { collectColleagueDeliverables } from './LibraryResultsTab';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockAgents = vi.mocked(agentApi);
const mockFiles = vi.mocked(fileApi);
const mockKnowledge = vi.mocked(knowledgeApi);
const mockCompany = vi.mocked(companyKnowledgeApi);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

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

function makeDoc(overrides: Record<string, unknown> = {}) {
  return {
    document_id: 'doc-1',
    title: '报销流程（市场部）',
    source_kind: 'agent',
    source_uri: 'workspace://agent-1/workspace/reimbursement.md',
    source_sha256: 'a'.repeat(64),
    source_ref: 'kb://person/user-1/documents/doc-1',
    canonical_md_path: 'persons/user-1/kb/doc-1.md',
    status: 'ready',
    sensitivity: 'internal',
    agent_searchable: true,
    segment_count: 4,
    created_at: '2026-11-29T10:04:00Z',
    updated_at: '2026-11-29T10:04:00Z',
    metadata: {},
    ...overrides,
  };
}

function makeIntake(overrides: Record<string, unknown> = {}) {
  return {
    intakeKey: 'intake-1',
    reviewKey: 'rev-1',
    kind: 'personal' as const,
    title: '报销流程（市场部）',
    sourceLabel: '报销流程（市场部）',
    area: 'general',
    sensitivity: 'company' as const,
    status: 'ready_for_review',
    recovery: 'none' as const,
    attemptCount: 1,
    reviewStatus: 'submitted',
    createdAt: '2026-11-29T10:06:00Z',
    updatedAt: '2026-11-29T10:06:00Z',
    ...overrides,
  };
}

function makeProposal(overrides: Record<string, unknown> = {}) {
  return {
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
    ...overrides,
  };
}

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  await i18n.changeLanguage('zh');

  mockAgents.list.mockResolvedValue([
    { id: 'agent-1', name: '我的助理', role_description: '你的总助理', status: 'idle' } as never,
    { id: 'agent-2', name: '周报助手', role_description: '整理周报', status: 'idle' } as never,
  ]);
  mockFiles.list.mockImplementation(async (agentId: string, path?: string) => {
    if (!path) {
      if (agentId === 'agent-1') {
        return [
          { name: 'workspace', path: 'workspace', type: 'directory', is_dir: true, size: 0, modified_at: '2026-11-29T09:00:00Z' },
          { name: 'soul.md', path: 'soul.md', type: 'file', is_dir: false, size: 800, modified_at: '2026-11-29T08:00:00Z' },
        ];
      }
      return [
        { name: 'workspace', path: 'workspace', type: 'directory', is_dir: true, size: 0, modified_at: '2026-11-29T09:00:00Z' },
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
        { name: '本周销售周报.md', path: 'workspace/本周销售周报.md', type: 'file', is_dir: false, size: 5400, modified_at: '2026-11-29T09:33:00Z' },
      ];
    }
    return [];
  });
  mockFiles.read.mockResolvedValue({ path: 'workspace/reports/销售分析报告.md', content: '# 销售分析报告' });
  mockFiles.versions.mockResolvedValue({
    path: 'workspace/reports/销售分析报告.md',
    current: { exists: true, content_hash: 'h1', size: 3200 },
    versions: [],
    total: 0,
    offset: 0,
    limit: 20,
    has_more: false,
    coverage_complete: true,
  });
  mockFiles.download.mockResolvedValue(new Blob(['%PDF-1.4'], { type: 'application/pdf' }));

  mockKnowledge.myPersonalDocuments.mockResolvedValue({ documents: [makeDoc()] as never });
  mockKnowledge.myPersonalDocument.mockResolvedValue({
    ...makeDoc(),
    segments: [{ segment_id: 'seg-1', position: 0, heading_path: ['步骤'], content: '发票抬头写公司全称。', token_count: 10 }],
  } as never);
  mockKnowledge.myPersonalDocumentRevisions.mockResolvedValue({ revisions: [] });
  mockKnowledge.myPersonalImportJobs.mockResolvedValue({ jobs: [] });
  mockKnowledge.myPersonalProposals.mockResolvedValue({ proposals: [makeProposal()] as never });
  mockKnowledge.myPersonalDecideProposal.mockResolvedValue({ proposal_id: 'prop-1', status: 'rejected' } as never);
  mockKnowledge.myPersonalIngest.mockResolvedValue({
    document_id: 'doc-ingested-1',
    source_sha256: 'e'.repeat(64),
    artifact_hash: 'f'.repeat(64),
    canonical_md_path: 'persons/user-1/kb/ingested.md',
    segment_count: 1,
    status: 'ready',
  });
  mockKnowledge.myPersonalImportFile.mockResolvedValue({
    document_id: 'doc-imported-pdf',
    job_id: 'job-pdf-1',
    source_sha256: 'e'.repeat(64),
    artifact_hash: 'f'.repeat(64),
    canonical_md_path: 'persons/user-1/kb/imported.md',
    segment_count: 0,
    status: 'queued',
  });
  mockKnowledge.myPersonalPatchDocument.mockResolvedValue({ document_id: 'doc-1', status: 'archived' } as never);
  mockKnowledge.myPersonalRestoreDocument.mockResolvedValue({ document_id: 'doc-1', status: 'ready' } as never);
  mockKnowledge.myPersonalSearch.mockResolvedValue({ results: [] });

  mockCompany.listIntakes.mockResolvedValue([]);
  mockCompany.submitPersonal.mockResolvedValue(undefined);
  mockCompany.listLibrary.mockResolvedValue({ documents: [] });
  mockCompany.readLibrary.mockResolvedValue({
    publicationKey: 'pub-1',
    documentKey: 'cdoc-1',
    title: '报销流程（市场部）',
    area: 'team_notes',
    sensitivity: 'company',
    version: 1,
    content: '1. 在飞书报销提单。',
    truncated: false,
  });
});

afterEach(() => {
  cleanup();
});

describe('v3-fix-lib review findings', () => {
  it('item 1: lists files recursively under workspace/ and never exposes root soul.md', async () => {
    renderLibrary('/knowledge?tab=results');

    await screen.findByText('销售分析报告.md');
    expect(screen.getByText('本周销售周报.md')).toBeTruthy();
    expect(screen.queryByText('soul.md')).toBeNull();
    expect(mockFiles.list).toHaveBeenCalledWith('agent-1', 'workspace');
    expect(mockFiles.list).toHaveBeenCalledWith('agent-1', 'workspace/reports');
    expect(mockFiles.list).toHaveBeenCalledWith('agent-2', 'workspace');
    expect(mockFiles.list).not.toHaveBeenCalledWith('agent-1');
  });

  it('item 2: saves binary files via download + myPersonalImportFile and shows plain binary preview copy', async () => {
    mockFiles.list.mockImplementation(async (agentId: string, path?: string) => {
      if (agentId === 'agent-1' && (!path || path === 'workspace')) {
        return [
          { name: '报价单.pdf', path: 'workspace/报价单.pdf', type: 'file', is_dir: false, size: 12000, modified_at: '2026-11-29T10:00:00Z' },
        ];
      }
      return [];
    });
    mockFiles.read.mockResolvedValue({
      path: 'workspace/报价单.pdf',
      content: '[二进制文件: 报价单.pdf, 12000 bytes]',
    });

    renderLibrary('/knowledge?tab=results');
    await screen.findByText('报价单.pdf');

    fireEvent.click(screen.getByRole('button', { name: '存进资料' }));
    await waitFor(() => {
      expect(mockFiles.download).toHaveBeenCalledWith('agent-1', 'workspace/报价单.pdf');
      expect(mockKnowledge.myPersonalImportFile).toHaveBeenCalledWith(
        expect.any(File),
        expect.objectContaining({ title: '报价单.pdf' }),
      );
    });
    expect(mockKnowledge.myPersonalIngest).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '打开' }));
    await screen.findByText('这个文件不能直接预览，可以下载');
    expect(screen.queryByText(/\[二进制文件:/)).toBeNull();
  });

  it('item 3: removes citation counts and fake citation line from mine and company tabs', async () => {
    mockKnowledge.myPersonalDocuments.mockResolvedValue({
      documents: [makeDoc({ metadata: { citation_count: 3 } })] as never,
    });
    mockCompany.listIntakes.mockResolvedValue([makeIntake({ reviewStatus: 'published', area: 'team_notes' })]);
    mockCompany.listLibrary.mockResolvedValue({
      documents: [
        {
          publicationKey: 'pub-1',
          documentKey: 'cdoc-1',
          title: '报销流程（市场部）',
          area: 'team_notes',
          sensitivity: 'company',
          version: 1,
          validFrom: '2026-11-29T14:20:00Z',
          validUntil: null,
        },
      ],
    });

    const mineView = renderLibrary('/knowledge?tab=mine');
    await screen.findByText('报销流程（市场部）');
    expect(screen.queryByText(/被引用/)).toBeNull();
    mineView.unmount();

    renderLibrary('/knowledge?tab=company');
    await screen.findByText('报销流程（市场部）');
    expect(screen.queryByText(/被引用/)).toBeNull();

    fireEvent.click(screen.getByText('报销流程（市场部）'));
    await screen.findByText(/在飞书报销提单/);
    expect(screen.queryByText(/公司知识 · 报销流程（市场部） 第 1 版/)).toBeNull();
    expect(screen.queryByText(/被引用/)).toBeNull();
  });

  it('item 4: removes nonexistent chat-notification and offboarding-handover promises', async () => {
    renderLibrary('/knowledge?tab=mine');
    await screen.findByText('报销流程（市场部）');

    expect(document.body.textContent).not.toContain('资料归公司');
    expect(document.body.textContent).not.toContain('交给接手');

    // Open upload modal
    fireEvent.click(screen.getByRole('button', { name: '上传' }));
    const uploadDialog = await screen.findByRole('dialog', { name: '上传到我的资料' });
    expect(uploadDialog.textContent).not.toContain('资料归公司');
    expect(uploadDialog.textContent).not.toContain('交给接手');
    fireEvent.click(within(uploadDialog).getByRole('button', { name: '关闭' }));

    // Open promotion modal and submit
    fireEvent.click(screen.getByRole('button', { name: '更多' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '提交到公司知识库' }));
    const promoDialog = await screen.findByRole('dialog', { name: '提交到公司知识库' });
    expect(promoDialog.textContent).not.toContain('会在对话里告诉你');

    fireEvent.change(within(promoDialog).getByPlaceholderText(/写一句给审核人的理由/), {
      target: { value: '团队共用流程' },
    });
    fireEvent.click(within(promoDialog).getByRole('checkbox'));
    fireEvent.click(within(promoDialog).getByRole('button', { name: '提交审核' }));

    await screen.findByText('已提交，等公司管理员审核。审核前不会公开给其他人。');
    expect(document.body.textContent).not.toContain('会在对话里告诉你');
  });

  it('item 5: maps all backend review statuses, never guesses published from company titles, and removes title-based 你提交的', async () => {
    mockKnowledge.myPersonalDocuments.mockResolvedValue({
      documents: [
        makeDoc({ document_id: 'd-title-match', title: '同名文档' }),
        makeDoc({ document_id: 'd-held', title: '待转交文档' }),
        makeDoc({ document_id: 'd-changes', title: '需修改文档' }),
        makeDoc({ document_id: 'd-rejected', title: '未通过文档' }),
        makeDoc({ document_id: 'd-failed', title: '发布失败文档' }),
        makeDoc({ document_id: 'd-withdrawn', title: '撤回文档' }),
        makeDoc({ document_id: 'd-retired', title: '下线文档' }),
        makeDoc({ document_id: 'd-superseded', title: '替代文档' }),
      ] as never,
    });
    mockCompany.listLibrary.mockResolvedValue({
      documents: [
        {
          publicationKey: 'pub-same',
          documentKey: 'cdoc-same',
          title: '同名文档',
          area: 'general',
          sensitivity: 'company',
          version: 1,
          validFrom: '2026-11-20T00:00:00Z',
          validUntil: null,
        },
      ],
    });
    mockCompany.listIntakes.mockResolvedValue([
      makeIntake({ intakeKey: 'i-1', title: '待转交文档', sourceLabel: '待转交文档', status: 'held', reviewStatus: null }),
      makeIntake({ intakeKey: 'i-2', title: '需修改文档', sourceLabel: '需修改文档', reviewStatus: 'changes_requested' }),
      makeIntake({ intakeKey: 'i-3', title: '未通过文档', sourceLabel: '未通过文档', reviewStatus: 'rejected' }),
      makeIntake({ intakeKey: 'i-4', title: '发布失败文档', sourceLabel: '发布失败文档', reviewStatus: 'publish_failed' }),
      makeIntake({ intakeKey: 'i-5', title: '撤回文档', sourceLabel: '撤回文档', reviewStatus: 'withdrawn' }),
      makeIntake({ intakeKey: 'i-6', title: '下线文档', sourceLabel: '下线文档', reviewStatus: 'retired' }),
      makeIntake({ intakeKey: 'i-7', title: '替代文档', sourceLabel: '替代文档', reviewStatus: 'superseded' }),
    ]);

    const mineView = renderLibrary('/knowledge?tab=mine');
    await screen.findByText('同名文档');

    // Step 3 removed: 同名文档 has no intake so must NOT be marked 已发布
    expect(screen.queryByText(/已发布/)).toBeNull();
    expect(screen.getByText(/审核中/)).toBeTruthy();
    expect(screen.getByText('要你修改')).toBeTruthy();
    expect(screen.getByText('没通过')).toBeTruthy();
    expect(screen.getByText('发布没成功，管理员会重试')).toBeTruthy();
    expect(screen.getByText('已撤回')).toBeTruthy();
    expect(screen.getAllByText('已下线').length).toBe(2);
    mineView.unmount();

    // Company tab must never guess 你提交的 from title
    mockCompany.listIntakes.mockResolvedValue([
      makeIntake({ intakeKey: 'i-pub', title: '同名文档', sourceLabel: '同名文档', reviewStatus: 'published' }),
    ]);
    renderLibrary('/knowledge?tab=company');
    await screen.findByText('同名文档');
    expect(screen.queryByText(/你提交的/)).toBeNull();
  });

  it('item 6: defaults promotion namespace to general and presents categories instead of audiences', async () => {
    mockCompany.listLibrary.mockResolvedValue({
      documents: [
        {
          publicationKey: 'pub-team',
          documentKey: 'cdoc-team',
          title: '团队SOP',
          area: 'team_notes',
          sensitivity: 'company',
          version: 1,
          validFrom: '2026-11-20T00:00:00Z',
          validUntil: null,
        },
      ],
    });

    const mineView = renderLibrary('/knowledge?tab=mine');
    await screen.findByText('报销流程（市场部）');

    fireEvent.click(screen.getByRole('button', { name: '更多' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '提交到公司知识库' }));

    const promoDialog = await screen.findByRole('dialog', { name: '提交到公司知识库' });
    expect(within(promoDialog).getByRole('radiogroup', { name: '放进哪个分类' })).toBeTruthy();
    expect(promoDialog.textContent).not.toContain('给谁看');
    expect(promoDialog.textContent).not.toContain('方便同组同事引用');

    fireEvent.change(within(promoDialog).getByPlaceholderText(/写一句给审核人的理由/), {
      target: { value: '常见流程' },
    });
    fireEvent.click(within(promoDialog).getByRole('checkbox'));
    fireEvent.click(within(promoDialog).getByRole('button', { name: '提交审核' }));

    await waitFor(() => {
      expect(mockCompany.submitPersonal).toHaveBeenCalledWith(
        expect.objectContaining({ area: 'general' }),
      );
    });
    mineView.unmount();

    renderLibrary('/knowledge?tab=company');
    await screen.findByText('团队SOP');
    expect(document.body.textContent).not.toContain('供团队成员和他们的同事引用');
  });

  it('item 7: hides kb:// URIs, token counts, internal button jargon, and removed 收集箱 hints', async () => {
    mockKnowledge.myPersonalSearch
      .mockResolvedValueOnce({
        results: [
          {
            document_id: 'doc-1',
            segment_id: 'seg-1',
            title: '报销流程（市场部）',
            snippet: '发票抬头写公司全称。',
            source_ref: 'kb://person/user-1/documents/doc-1#segment=seg-1',
            score: 0.95,
            heading_path: ['步骤'],
            sensitivity: 'internal',
            metadata: {},
          },
        ],
      })
      .mockResolvedValueOnce({ results: [] });

    renderLibrary('/knowledge?tab=mine');
    await screen.findByText('报销流程（市场部）');

    // Search with hit: no kb:// URI
    fireEvent.click(screen.getByRole('button', { name: '搜索' }));
    const input = screen.getByPlaceholderText(/搜索你的文档和笔记/);
    fireEvent.change(input, { target: { value: '发票' } });
    fireEvent.submit(screen.getByRole('search'));
    await screen.findByText('发票抬头写公司全称。');
    expect(document.body.textContent).not.toContain('kb://');

    // Search with zero hits: no 收集箱
    fireEvent.change(input, { target: { value: '不存在的关键词' } });
    fireEvent.submit(screen.getByRole('search'));
    await screen.findByText(/不存在的关键词/);
    expect(document.body.textContent).not.toContain('收集箱');

    // Detail drawer: no tok, 重新整理, 不让同事参考
    fireEvent.click(screen.getAllByText('报销流程（市场部）')[0]);
    const drawer = await screen.findByRole('dialog', { name: '报销流程（市场部）' });
    await within(drawer).findByText('发票抬头写公司全称。');
    expect(drawer.textContent).not.toContain('tok');
    expect(within(drawer).getByRole('button', { name: '重新整理' })).toBeTruthy();
    expect(within(drawer).getByRole('button', { name: '不让同事参考' })).toBeTruthy();
    expect(within(drawer).queryByRole('button', { name: '重建索引' })).toBeNull();
    expect(within(drawer).queryByRole('button', { name: '禁止 Agent 检索' })).toBeNull();
  });

  it('item 8: renders InboxPanel format list inside live Upload modal and supports dismiss (不存) in 等你确认', async () => {
    const mineView = renderLibrary('/knowledge?tab=mine');
    await screen.findByText('报销流程（市场部）');

    fireEvent.click(screen.getByRole('button', { name: '上传' }));
    const uploadDialog = await screen.findByRole('dialog', { name: '上传到我的资料' });
    expect(uploadDialog.textContent).toContain('PDF');
    expect(uploadDialog.textContent).toContain('Word / DOCX');
    expect(uploadDialog.textContent).toContain('md · txt');
    expect(uploadDialog.textContent).not.toContain('mp3 · wav');
    mineView.unmount();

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

  it('item 9: disables row menu actions while pending and displays row-level errors in mine and pending tabs', async () => {
    const patchDeferred = deferred<never>();
    const restoreDeferred = deferred<never>();
    mockKnowledge.myPersonalPatchDocument.mockReturnValueOnce(patchDeferred.promise);
    mockKnowledge.myPersonalRestoreDocument.mockReturnValueOnce(restoreDeferred.promise);
    mockKnowledge.myPersonalDocuments.mockResolvedValue({
      documents: [
        makeDoc({ document_id: 'doc-1', title: '报销流程（市场部）', status: 'ready' }),
        makeDoc({ document_id: 'doc-archived', title: '旧版手册', status: 'archived' }),
      ] as never,
    });

    const mineView = renderLibrary('/knowledge?tab=mine');
    await screen.findByText('报销流程（市场部）');

    // Trigger Remove -> stays disabled while in flight
    const moreButtons = screen.getAllByRole('button', { name: '更多' });
    fireEvent.click(moreButtons[0]);
    fireEvent.click(await screen.findByRole('menuitem', { name: '移除' }));

    fireEvent.click(moreButtons[0]);
    const disabledRemove = (await screen.findByRole('menuitem', { name: '移除' })) as HTMLButtonElement;
    expect(disabledRemove.disabled).toBe(true);

    // Failure shows alert right next to the row
    patchDeferred.reject(new ApiError(500, 'Internal Server Error'));
    await screen.findByRole('alert');

    // Trigger Restore on archived row -> stays disabled while in flight and shows row alert on failure
    fireEvent.click(moreButtons[1]);
    fireEvent.click(await screen.findByRole('menuitem', { name: '恢复' }));
    fireEvent.click(moreButtons[1]);
    const disabledRestore = (await screen.findByRole('menuitem', { name: '恢复' })) as HTMLButtonElement;
    expect(disabledRestore.disabled).toBe(true);
    restoreDeferred.reject(new ApiError(409, 'Conflict', { code: 'restore_no_consumable_state' }));
    await screen.findByText(/没有可恢复的可用版本/);
    mineView.unmount();

    // Pending tab accept/dismiss disables buttons while in flight and shows inline alert on failure
    const decideDeferred = deferred<never>();
    mockKnowledge.myPersonalDecideProposal.mockReturnValueOnce(decideDeferred.promise);
    renderLibrary('/knowledge?tab=pending');
    await screen.findByText('想存：周会纪要（11-28）');
    fireEvent.click(screen.getByRole('button', { name: '不存' }));
    expect((screen.getByRole('button', { name: '不存' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: '存' }) as HTMLButtonElement).disabled).toBe(true);
    decideDeferred.reject(new ApiError(500, 'Internal Server Error'));
    await screen.findByRole('alert');
  });

  it('item 10: collapsing search bar clears filter query and active search results', async () => {
    mockKnowledge.myPersonalProposals.mockResolvedValue({
      proposals: [
        makeProposal({ proposal_id: 'prop-1', title: '周会纪要（11-28）' }),
        makeProposal({ proposal_id: 'prop-2', title: '客户合同复盘' }),
      ] as never,
    });
    renderLibrary('/knowledge?tab=pending');
    await screen.findByText('想存：周会纪要（11-28）');
    expect(screen.getByText('想存：客户合同复盘')).toBeTruthy();

    // Open search and filter
    fireEvent.click(screen.getByRole('button', { name: '搜索' }));
    fireEvent.change(screen.getByPlaceholderText(/搜索你的文档和笔记/), {
      target: { value: '合同' },
    });
    expect(screen.queryByText('想存：周会纪要（11-28）')).toBeNull();
    expect(screen.getByText('想存：客户合同复盘')).toBeTruthy();

    // Collapse search -> query clears and hidden item returns
    fireEvent.click(screen.getByRole('button', { name: '搜索', expanded: true }));
    await screen.findByText('想存：周会纪要（11-28）');
  });

  it('item 11: renders no nested <main> and collects deliverables for more than 12 agents', async () => {
    const { container } = renderLibrary('/knowledge?tab=mine');
    await screen.findByText('报销流程（市场部）');
    expect(container.querySelector('main')).toBeNull();

    const manyAgents = Array.from({ length: 15 }, (_, idx) => ({
      id: `agent-${idx + 1}`,
      name: idx === 0 ? '我的助理' : `同事 ${idx + 1}`,
      role_description: '',
      status: 'idle',
    }));
    mockFiles.list.mockImplementation(async (agentId: string, path?: string) => {
      if (path === 'workspace') {
        return [
          {
            name: `${agentId}-output.md`,
            path: `workspace/${agentId}-output.md`,
            type: 'file',
            is_dir: false,
            size: 100,
            modified_at: '2026-11-29T10:00:00Z',
          },
        ];
      }
      return [];
    });

    const deliverables = await collectColleagueDeliverables(manyAgents as never, '我的助理');
    expect(deliverables.length).toBe(15);
    expect(deliverables.some((item) => item.agentId === 'agent-15')).toBe(true);
  });

  it('v3-fix2 item 2a: HTTP 200 failed import (unsupported_file_type) shows plain failure on that row and no success', async () => {
    mockFiles.list.mockImplementation(async (agentId: string, path?: string) => {
      if (agentId === 'agent-1' && path === 'workspace') {
        return [
          { name: 'archive.bin', path: 'workspace/archive.bin', type: 'file', is_dir: false, size: 4096, modified_at: '2026-11-29T10:00:00Z' },
        ];
      }
      return [];
    });
    mockFiles.read.mockResolvedValue({
      path: 'workspace/archive.bin',
      content: '[二进制文件: archive.bin, 4096 bytes]',
    });
    mockKnowledge.myPersonalImportFile.mockResolvedValue({
      document_id: 'doc-failed-1',
      job_id: 'job-failed-1',
      source_sha256: 'e'.repeat(64),
      artifact_hash: 'e'.repeat(64),
      canonical_md_path: '',
      segment_count: 0,
      status: 'failed',
      warnings: ['unsupported_file_type:.bin'],
      error_code: 'unsupported_file_type',
    } as never);

    renderLibrary('/knowledge?tab=results');
    const rowTitle = await screen.findByText('archive.bin');
    const row = rowTitle.closest('.v3-lib-row') as HTMLElement;

    fireEvent.click(within(row).getByRole('button', { name: '存进资料' }));

    const rowAlert = await within(row).findByRole('alert');
    expect(rowAlert.textContent).toContain('这个文件转不了，没有存进资料');
    expect(screen.queryByText(/已存进「我的资料」/)).toBeNull();
    expect(within(row).queryByText(/已在我的资料/)).toBeNull();
    expect(within(row).getByRole('button', { name: '存进资料' })).toBeTruthy();
  });

  it('v3-fix2 item 2b: successful import still shows success and extensionless text file previews and saves as text', async () => {
    mockFiles.list.mockImplementation(async (agentId: string, path?: string) => {
      if (agentId === 'agent-1' && path === 'workspace') {
        return [
          { name: 'Makefile', path: 'workspace/Makefile', type: 'file', is_dir: false, size: 120, modified_at: '2026-11-29T10:05:00Z' },
          { name: '报价单.pdf', path: 'workspace/报价单.pdf', type: 'file', is_dir: false, size: 12000, modified_at: '2026-11-29T10:00:00Z' },
        ];
      }
      return [];
    });
    mockFiles.read.mockImplementation(async (_agentId: string, path: string) => {
      if (path === 'workspace/Makefile') {
        return { path, content: 'build:\n\techo hello\n' };
      }
      return { path, content: '[二进制文件: 报价单.pdf, 12000 bytes]' };
    });

    renderLibrary('/knowledge?tab=results');
    const makefileRow = (await screen.findByText('Makefile')).closest('.v3-lib-row') as HTMLElement;
    const pdfRow = screen.getByText('报价单.pdf').closest('.v3-lib-row') as HTMLElement;

    // Extensionless text file previews via backend response instead of being blocked by an extension list
    fireEvent.click(within(makefileRow).getByRole('button', { name: '打开' }));
    await screen.findByText(/echo hello/);
    expect(screen.queryByText('这个文件不能直接预览，可以下载')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));

    // Extensionless text file saves via myPersonalIngest and shows success
    fireEvent.click(within(makefileRow).getByRole('button', { name: '存进资料' }));
    await screen.findByText(/已存进「我的资料」/);
    expect(mockKnowledge.myPersonalIngest).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Makefile', markdown: 'build:\n\techo hello\n' }),
    );
    expect(within(makefileRow).queryByRole('alert')).toBeNull();

    // Successful binary file import still shows success
    fireEvent.click(within(pdfRow).getByRole('button', { name: '存进资料' }));
    await waitFor(() => expect(mockKnowledge.myPersonalImportFile).toHaveBeenCalledTimes(1));
    await screen.findByText(/已存进「我的资料」/);
    expect(within(pdfRow).queryByRole('alert')).toBeNull();
  });
});
