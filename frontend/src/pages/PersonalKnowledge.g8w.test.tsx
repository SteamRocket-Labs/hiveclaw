import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import en from '../i18n/en.json';
import zh from '../i18n/zh.json';
import { translateFromCatalog } from '../test/i18nMock';

const catalog = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
      translateFromCatalog(catalog.current!, key, fallbackOrOptions, options),
  }),
}));
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useQuery: () => ({ data: undefined, isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock('react-router-dom', () => ({
  Link: ({ to, children }: any) => <a href={to}>{children}</a>,
  useSearchParams: () => [new URLSearchParams(), vi.fn()],
}));
vi.mock('../api/domains/knowledge', () => ({ knowledgeApi: {} }));

import { DocumentDetail } from './PersonalKnowledge';

const document = (sensitivity: string, status: string) => ({
  document_id: 'doc-1', title: 'l-knowledge.txt', source_kind: 'upload', source_uri: null, source_sha256: 'a'.repeat(64),
  source_ref: 'kb://person/user-1/documents/doc-1', canonical_md_path: 'persons/user-1/kb/doc.md', status, sensitivity,
  agent_searchable: true, segment_count: 1, created_at: '2026-12-01T03:13:00Z', updated_at: null, metadata: {},
  segments: [{ segment_id: 's1', position: 0, heading_path: [], content: 'L-KNOW-1 报价规则：满一万打九五折', token_count: 12 }],
});
const detail = (sensitivity: string, status: string) => renderToStaticMarkup(
  <DocumentDetail document={document(sensitivity, status) as any} onRebuild={vi.fn()} onToggleAgentSearchable={vi.fn()}
    onArchive={vi.fn()} onRestore={vi.fn()} rebuildPending={false} patchPending={false} restorePending={false}
    revisions={[]} revisionsLoading={false} rollbackPendingVersion={null} onRollback={vi.fn()} onRetryRevisions={vi.fn()} />,
);

// G8 run, shots/13-S-knowledge-open-D.png: a page that says 「别人看不到」 headed the document 「公开」 and 「部分索引」.
describe('the personal document detail reads plainly (G8 items 2 and 6)', () => {
  it('calls the lowest sensitivity 普通, not 公开, and a degraded document 可搜索，未整理关联 (full-text search works; only the relation graph was skipped or failed)', () => {
    catalog.current = zh;
    for (const sensitivity of ['public', 'PL1_public']) {
      const html = detail(sensitivity, 'degraded');
      expect(html).toContain('>普通<');
      expect(html).toContain('可搜索，未整理关联');
      expect(html).not.toContain('公开');
      expect(html).not.toContain('部分索引');
    }
  });

  it('keeps the other sensitivity levels as they were', () => {
    catalog.current = zh;
    expect(detail('internal', 'ready')).toContain('>内部<');
    expect(detail('private', 'ready')).toContain('>私密<');
    expect(detail('confidential', 'ready')).toContain('>机密<');
  });

  it('reads Standard in English', () => {
    catalog.current = en;
    const html = detail('PL1_public', 'degraded');
    expect(html).toContain('>Standard<');
    expect(html).toContain('Searchable; links not built');
    expect(html).not.toContain('>Public<');
  });
});
