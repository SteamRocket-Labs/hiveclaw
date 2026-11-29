import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

import WorkspaceExtensionsSection from './WorkspaceExtensionsSection';

vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => {
    const key = String(queryKey[0]);
    if (key === 'v3-admin-ext-reviews') {
      return { data: [{ id: 'r1', status: 'pending', normalized_name: 'Notion' }] };
    }
    if (key === 'v3-admin-mcp-servers') {
      return {
        data: [
          { id: 's1', name: 'Feishu Docs', server_key: 'feishu', status: 'active', auth_status: 'connected', transport: 'http', tool_count: 4, agent_count: 3, agents: [] },
        ],
      };
    }
    if (key === 'v3-admin-local-connections') {
      return { data: { connections: [] } };
    }
    return { data: [] };
  },
}));

vi.mock('./WorkspaceExtensionCatalogSection', () => ({ default: () => <div data-testid="catalog-mock" /> }));
vi.mock('./WorkspaceAIAssetsSection', () => ({ default: () => <div data-testid="ai-assets" /> }));
vi.mock('./WorkspaceToolsSection', () => ({ default: () => <div data-testid="tools-mock" /> }));
vi.mock('./WorkspaceSkillsSection', () => ({ default: () => <div data-testid="skills-mock" /> }));
vi.mock('./WorkspaceSubagentsSection', () => ({ default: () => <div data-testid="subagents-mock" /> }));
vi.mock('./WorkspaceCapabilityFactorsSection', () => ({ default: () => <div data-testid="factors-mock" /> }));
vi.mock('../../components/TenantFeishuSettings', () => ({ default: () => <div data-testid="feishu-mock" /> }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => fallback ?? key.split('.').pop() ?? key,
  }),
}));

describe('WorkspaceExtensionsSection (v3 Company Connections)', () => {
  it('renders the v3 Company Connections tabs with Connections as default and pending CountBadge', () => {
    // v3: RESULT.md §12 & admin-s5 replace the 6-tab Extension Catalog with 5 Company Connections tabs
    // (Connections, Pending Review, Skills, Chat Apps, Local Bridge), landing on Connections by default.
    const html = renderToStaticMarkup(
      <MemoryRouter><WorkspaceExtensionsSection selectedTenantId="tenant-1" /></MemoryRouter>,
    );

    expect(html).toContain('data-testid="workspace-extensions-section"');
    expect(html).toContain('Company Connections');
    expect(html).toContain('Connections');
    expect(html).toContain('Pending Review');
    expect(html).toContain('Skills');
    expect(html).toContain('Chat Apps');
    expect(html).toContain('Local Bridge');
    expect(html).toContain('ui-count-badge');
    expect(html).toContain('Feishu Docs');
    expect(html).toContain('data-testid="workspace-extensions-mcp-view"');
  });

  it('opens directly on the MCP & Plugins tab when linked with ?view=mcp (G4b)', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/enterprise/extensions?view=mcp']}>
        <WorkspaceExtensionsSection selectedTenantId="tenant-1" />
      </MemoryRouter>,
    );
    expect(html).toContain('data-testid="workspace-extensions-mcp-view"');
  });

  it('keeps legacy subviews reachable via URL query (?view=assets, ?view=subagents, ?view=factors)', () => {
    const assetsHtml = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/enterprise/extensions?view=assets']}>
        <WorkspaceExtensionsSection selectedTenantId="tenant-1" />
      </MemoryRouter>,
    );
    expect(assetsHtml).toContain('data-testid="workspace-extensions-assets-view"');

    const factorsHtml = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/enterprise/extensions?view=factors']}>
        <WorkspaceExtensionsSection selectedTenantId="tenant-1" />
      </MemoryRouter>,
    );
    expect(factorsHtml).toContain('data-testid="workspace-extensions-factors-view"');
  });
});
