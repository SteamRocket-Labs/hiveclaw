/**
 * Slice-local /api mocks for v3 资料 (library) visual specs.
 * Registered AFTER `mockMemberApp(page, ...)` so Playwright evaluates these
 * routes first and falls back to `mockMemberApp` for all other /api calls.
 */

import type { Page, Route } from '@playwright/test';
import { COLLEAGUES, USER_ID } from './mockApi';

export type LibraryMockScenario = 'default' | 'preSubmit' | 'inReview' | 'publishedCited';

export async function mockLibraryApi(
  page: Page,
  scenario: LibraryMockScenario = 'default',
): Promise<void> {
  const [me, weekly, check, research] = COLLEAGUES;

  // Real backend/app/api/files.py layout: agent root holds workspace/ (and soul.md for owned agents);
  // colleague deliverables live inside workspace/ and its subdirectories.
  const filesByAgentAndPath: Record<string, Record<string, Array<Record<string, unknown>>>> = {
    [weekly.id]: {
      '': [
        { name: 'workspace', path: 'workspace', type: 'directory', is_dir: true, size: 0, modified_at: '2026-11-29T09:33:00Z' },
      ],
      workspace: [
        { name: 'weekly', path: 'workspace/weekly', type: 'directory', is_dir: true, size: 0, modified_at: '2026-11-29T09:33:00Z' },
      ],
      'workspace/weekly': [
        {
          name: '本周销售周报（11-16–11-22）.md',
          path: 'workspace/weekly/本周销售周报（11-16–11-22）.md',
          type: 'file',
          is_dir: false,
          size: 6200,
          modified_at: '2026-11-29T09:33:00Z',
        },
      ],
    },
    [me.id]: {
      '': [
        { name: 'workspace', path: 'workspace', type: 'directory', is_dir: true, size: 0, modified_at: '2026-11-29T10:04:00Z' },
        { name: 'soul.md', path: 'soul.md', type: 'file', is_dir: false, size: 920, modified_at: '2026-11-20T08:00:00Z' },
      ],
      workspace: [
        { name: 'reports', path: 'workspace/reports', type: 'directory', is_dir: true, size: 0, modified_at: '2026-11-29T09:19:00Z' },
        { name: 'notes', path: 'workspace/notes', type: 'directory', is_dir: true, size: 0, modified_at: '2026-11-29T10:04:00Z' },
      ],
      'workspace/reports': [
        {
          name: '销售分析报告.md',
          path: 'workspace/reports/销售分析报告.md',
          type: 'file',
          is_dir: false,
          size: 4100,
          modified_at: '2026-11-29T09:19:00Z',
        },
      ],
      'workspace/notes': [
        {
          name: '报销流程（市场部）',
          path: 'workspace/notes/报销流程（市场部）.md',
          type: 'file',
          is_dir: false,
          size: 3072,
          modified_at: '2026-11-29T10:04:00Z',
        },
      ],
    },
    [check.id]: {
      '': [
        { name: 'workspace', path: 'workspace', type: 'directory', is_dir: true, size: 0, modified_at: '2026-11-26T15:10:00Z' },
      ],
      workspace: [
        { name: 'contracts', path: 'workspace/contracts', type: 'directory', is_dir: true, size: 0, modified_at: '2026-11-26T15:10:00Z' },
      ],
      'workspace/contracts': [
        {
          name: '合同付款条款汇总表',
          path: 'workspace/contracts/合同付款条款汇总表.md',
          type: 'file',
          is_dir: false,
          size: 12400,
          modified_at: '2026-11-26T15:10:00Z',
        },
      ],
    },
    [research.id]: {
      '': [
        { name: 'workspace', path: 'workspace', type: 'directory', is_dir: true, size: 0, modified_at: '2026-11-25T11:20:00Z' },
      ],
      workspace: [
        { name: 'research', path: 'workspace/research', type: 'directory', is_dir: true, size: 0, modified_at: '2026-11-25T11:20:00Z' },
      ],
      'workspace/research': [
        {
          name: '竞品 A 降价分析.md',
          path: 'workspace/research/竞品 A 降价分析.md',
          type: 'file',
          is_dir: false,
          size: 5120,
          modified_at: '2026-11-25T11:20:00Z',
        },
      ],
    },
  };

  const personalDocuments = [
    {
      document_id: 'doc-reimb',
      title: '报销流程（市场部）',
      source_kind: 'agent',
      source_uri: `workspace://${me.id}/workspace/notes/报销流程（市场部）.md`,
      source_sha256: 'a'.repeat(64),
      source_ref: `kb://person/${USER_ID}/documents/doc-reimb`,
      canonical_md_path: `persons/${USER_ID}/kb/doc-reimb.md`,
      status: 'ready',
      sensitivity: 'internal',
      agent_searchable: true,
      segment_count: 4,
      created_at: '2026-11-29T10:04:00Z',
      updated_at: '2026-11-29T10:04:00Z',
      metadata: {},
    },
    {
      document_id: 'doc-contracts',
      title: '合同付款条款汇总表',
      source_kind: 'agent',
      source_uri: `workspace://${check.id}/workspace/contracts/合同付款条款汇总表.md`,
      source_sha256: 'b'.repeat(64),
      source_ref: `kb://person/${USER_ID}/documents/doc-contracts`,
      canonical_md_path: `persons/${USER_ID}/kb/doc-contracts.md`,
      status: 'ready',
      sensitivity: 'internal',
      agent_searchable: true,
      segment_count: 8,
      created_at: '2026-11-26T15:10:00Z',
      updated_at: '2026-11-26T15:10:00Z',
      metadata: {},
    },
    {
      document_id: 'doc-client-note',
      title: '客户 A 的财年和采购节奏',
      source_kind: 'paste',
      source_uri: 'browser://knowledge/personal',
      source_sha256: 'c'.repeat(64),
      source_ref: `kb://person/${USER_ID}/documents/doc-client-note`,
      canonical_md_path: `persons/${USER_ID}/kb/doc-client-note.md`,
      status: 'ready',
      sensitivity: 'internal',
      agent_searchable: true,
      segment_count: 2,
      created_at: '2026-11-20T09:00:00Z',
      updated_at: '2026-11-20T09:00:00Z',
      metadata: {},
    },
    {
      document_id: 'doc-sales-csv',
      title: 'sales.csv',
      source_kind: 'chat_attachment',
      source_uri: 'chat://session-1/sales.csv',
      source_sha256: 'd'.repeat(64),
      source_ref: `kb://person/${USER_ID}/documents/doc-sales-csv`,
      canonical_md_path: `persons/${USER_ID}/kb/doc-sales-csv.md`,
      status: 'ready',
      sensitivity: 'internal',
      agent_searchable: true,
      segment_count: 3,
      created_at: '2026-11-29T09:18:00Z',
      updated_at: '2026-11-29T09:18:00Z',
      metadata: {},
    },
    {
      document_id: 'doc-budget-xlsx',
      title: '2026 市场预算.xlsx',
      source_kind: 'upload',
      source_uri: 'upload://2026-budget.xlsx',
      source_sha256: 'e'.repeat(64),
      source_ref: `kb://person/${USER_ID}/documents/doc-budget-xlsx`,
      canonical_md_path: `persons/${USER_ID}/kb/doc-budget-xlsx.md`,
      status: 'ready',
      sensitivity: 'internal',
      agent_searchable: true,
      segment_count: 5,
      created_at: '2026-11-12T10:00:00Z',
      updated_at: '2026-11-12T10:00:00Z',
      metadata: {},
    },
    {
      document_id: 'doc-brand-pdf',
      title: '品牌规范 v3.pdf',
      source_kind: 'upload',
      source_uri: 'upload://brand-v3.pdf',
      source_sha256: 'f'.repeat(64),
      source_ref: `kb://person/${USER_ID}/documents/doc-brand-pdf`,
      canonical_md_path: `persons/${USER_ID}/kb/doc-brand-pdf.md`,
      status: 'ready',
      sensitivity: 'internal',
      agent_searchable: true,
      segment_count: 18,
      created_at: '2026-10-30T10:00:00Z',
      updated_at: '2026-10-30T10:00:00Z',
      metadata: {},
    },
  ];

  const proposals = [
    {
      proposal_id: 'prop-weekly-notes',
      owner_user_id: USER_ID,
      proposed_by_agent_id: me.id,
      delegated_by_agent_id: null,
      delegation_id: null,
      title: '周会纪要（11-28）',
      content: '1. Q4 市场活动预算核对完毕。\n2. 下周三前汇总渠道转化数据。\n3. 新人报销流程已同步整理。',
      content_hash: '1'.repeat(64),
      baseline_document_id: null,
      baseline_revision_id: null,
      baseline_content_hash: null,
      diff_unified: '+1. Q4 市场活动预算核对完毕。\n+2. 下周三前汇总渠道转化数据。',
      target_collection: 'notes',
      source_refs: ['session://weekly-1128'],
      sensitivity: 'PL1_public',
      purpose: '整理自你们 11-28 的对话 · 3 段 · 1 KB',
      dedupe_key: 'weekly-notes-1128',
      idempotency_key: 'prop-weekly-notes',
      policy_outcome: 'ask',
      policy_reason_codes: [],
      status: 'pending',
      review_reason: null,
      document_id: null,
      revision_id: null,
      rollback_ref: null,
      created_at: '2026-11-28T17:30:00Z',
      updated_at: null,
    },
  ];

  let submittedNow = scenario === 'inReview';
  let submittedNamespace = 'company/general';

  const baseCompanyDocs = [
    {
      publication_id: 'pub-reimb-policy',
      document_id: 'cdoc-reimb-policy',
      title: '报销制度 2026',
      namespace: 'company/general',
      sensitivity: 'PL1_public',
      version: 3,
      valid_from: '2026-11-02T09:00:00Z',
      valid_until: null,
    },
    {
      publication_id: 'pub-brand',
      document_id: 'cdoc-brand',
      title: '品牌规范',
      namespace: 'company/general',
      sensitivity: 'PL1_public',
      version: 3,
      valid_from: '2026-10-30T09:00:00Z',
      valid_until: null,
    },
    {
      publication_id: 'pub-onboarding',
      document_id: 'cdoc-onboarding',
      title: '新人入职手册',
      namespace: 'company/general',
      sensitivity: 'PL1_public',
      version: 1,
      valid_from: '2026-09-15T09:00:00Z',
      valid_until: null,
    },
  ];

  const publishedReimbDoc = {
    publication_id: 'pub-mkt-reimb',
    document_id: 'cdoc-mkt-reimb',
    title: '报销流程（市场部）',
    namespace: 'company/team-notes',
    sensitivity: 'PL1_public',
    version: 1,
    valid_from: '2026-11-29T14:20:00Z',
    valid_until: null,
  };

  function currentCompanyDocs() {
    if (scenario === 'preSubmit' || scenario === 'inReview') return baseCompanyDocs;
    return [...baseCompanyDocs, publishedReimbDoc];
  }

  function currentIntakes() {
    if (scenario === 'preSubmit' && !submittedNow) return [];
    if (submittedNow || scenario === 'inReview') {
      return [
        {
          intake_id: 'intake-reimb-1',
          kind: 'personal_promotion',
          title: '报销流程（市场部）',
          source_label: '报销流程（市场部）',
          namespace: submittedNamespace,
          sensitivity: 'PL1_public',
          status: 'ready_for_review',
          recovery: 'none',
          attempt_count: 1,
          proposal_id: 'proposal-reimb-1',
          proposal_status: 'submitted',
          created_at: '2026-11-29T10:06:00Z',
          updated_at: '2026-11-29T10:06:00Z',
        },
      ];
    }
    return [
      {
        intake_id: 'intake-reimb-pub',
        kind: 'personal_promotion',
        title: '报销流程（市场部）',
        source_label: '报销流程（市场部）',
        namespace: 'company/team-notes',
        sensitivity: 'PL1_public',
        status: 'ready_for_review',
        recovery: 'none',
        attempt_count: 1,
        proposal_id: 'proposal-reimb-pub',
        proposal_status: 'published',
        created_at: '2026-11-29T10:06:00Z',
        updated_at: '2026-11-29T14:20:00Z',
      },
    ];
  }

  await page.route('**/api/**', async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const path = url.pathname;

    // Agent workspace files (成果 tab)
    const filesMatch = path.match(/^\/api\/agents\/([^/]+)\/files\/?$/);
    if (method === 'GET' && filesMatch) {
      const requestedPath = (url.searchParams.get('path') ?? '').replace(/^\/+|\/+$/g, '');
      return route.fulfill({ json: filesByAgentAndPath[filesMatch[1]]?.[requestedPath] ?? [] });
    }
    if (method === 'GET' && /^\/api\/agents\/[^/]+\/files\/download$/.test(path)) {
      return route.fulfill({
        status: 200,
        contentType: 'application/octet-stream',
        body: Buffer.from('mock binary payload'),
      });
    }
    if (method === 'GET' && /^\/api\/agents\/[^/]+\/files\/content$/.test(path)) {
      return route.fulfill({
        json: {
          path: url.searchParams.get('path') ?? 'report.md',
          content: '# 销售分析报告\n\n企业版贡献了 68% 的季度增量。',
        },
      });
    }
    if (method === 'GET' && /^\/api\/agents\/[^/]+\/files\/versions$/.test(path)) {
      return route.fulfill({
        json: {
          path: url.searchParams.get('path') ?? 'report.md',
          current: { exists: true, content_hash: 'h1', size: 4100 },
          versions: [
            { version_id: 'v-2', created_at: '2026-11-29T09:19:00Z', state: 'available', size: 4100, content_hash: 'h2', restorable: true },
            { version_id: 'v-1', created_at: '2026-11-28T18:00:00Z', state: 'available', size: 3800, content_hash: 'h1', restorable: true },
          ],
          total: 2,
          offset: 0,
          limit: 20,
          has_more: false,
          coverage_complete: true,
        },
      });
    }

    // Personal Knowledge endpoints
    if (method === 'GET' && path === '/api/knowledge/personal/documents') {
      return route.fulfill({ json: { documents: personalDocuments } });
    }
    if (method === 'GET' && path === '/api/knowledge/personal/proposals') {
      return route.fulfill({ json: { proposals } });
    }
    if (method === 'GET' && path === '/api/knowledge/personal/import-jobs') {
      return route.fulfill({ json: { jobs: [] } });
    }
    if (method === 'GET' && path === '/api/knowledge/personal/grants') {
      return route.fulfill({ json: { grants: [] } });
    }
    const docDetailMatch = path.match(/^\/api\/knowledge\/personal\/documents\/([^/]+)$/);
    if (method === 'GET' && docDetailMatch) {
      const doc = personalDocuments.find((item) => item.document_id === docDetailMatch[1]) ?? personalDocuments[0];
      return route.fulfill({
        json: {
          ...doc,
          segments: [
            {
              segment_id: 'seg-1',
              position: 0,
              heading_path: ['报销步骤'],
              content: '1. 在飞书「报销」里提单，预算科目选「市场部 · 活动」。\n2. 发票抬头写公司全称，写错了需要请对方重开，不能手改。',
              token_count: 34,
            },
          ],
        },
      });
    }
    if (method === 'GET' && /^\/api\/knowledge\/personal\/documents\/[^/]+\/revisions$/.test(path)) {
      return route.fulfill({ json: { revisions: [] } });
    }

    // Company Knowledge member endpoints
    if (method === 'GET' && path === '/api/knowledge/company/documents') {
      return route.fulfill({ json: { documents: currentCompanyDocs() } });
    }
    const companyReadMatch = path.match(/^\/api\/knowledge\/company\/documents\/([^/]+)$/);
    if (method === 'GET' && companyReadMatch) {
      const doc = currentCompanyDocs().find((item) => item.document_id === companyReadMatch[1]) ?? publishedReimbDoc;
      return route.fulfill({
        json: {
          status: 'ok',
          publication_id: doc.publication_id,
          document_id: doc.document_id,
          title: doc.title,
          namespace: doc.namespace,
          sensitivity: doc.sensitivity,
          version: doc.version,
          truncated: false,
          segments: [
            {
              segment_id: 'cseg-1',
              content:
                '1. 在飞书「报销」里提单，预算科目选「市场部 · 活动」。\n'
                + '2. 发票抬头写公司全称，税号在《报销制度 2026》第 2 节。发票抬头写错了要请对方重开发票，旧的作废，不能手改。\n'
                + '3. 附活动照片或合同，金额超过 5,000 元要部门负责人先批。\n'
                + '4. 每月 25 日前提交，财务次月 5 日打款。',
            },
          ],
        },
      });
    }
    if (method === 'GET' && path === '/api/knowledge/company/promotion-intakes') {
      return route.fulfill({ json: { intakes: currentIntakes() } });
    }
    if (method === 'POST' && path === '/api/knowledge/company/promotion-intakes/personal') {
      const body = request.postDataJSON() as { proposed_namespace?: string } | null;
      if (body?.proposed_namespace) submittedNamespace = body.proposed_namespace;
      submittedNow = true;
      return route.fulfill({ status: 202, json: { intake_id: 'intake-reimb-1', status: 'queued', recovery: 'automatic' } });
    }

    return route.fallback();
  });
}
