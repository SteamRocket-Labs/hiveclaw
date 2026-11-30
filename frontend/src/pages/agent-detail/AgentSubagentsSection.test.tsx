import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import AgentSubagentsSection, { toolFaceSummary } from './AgentSubagentsSection';
import type { SubagentRow } from '../../api/domains/subagents';
import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      // v3 w2: built-in helper rows now read through the real Chinese catalog (v3Catalog.subagents.*); the rest keep the key-tail stub.
      if (key.startsWith('v3Catalog.')) return translateFromCatalog(zh, key);
      if (options && 'count' in options) {
        return `${key.split('.').pop()}:${String(options.count)}`;
      }
      return key.split('.').pop() ?? key;
    },
    i18n: { language: 'en' },
  }),
}));

const listRows: SubagentRow[] = [
  {
    name: 'market-scout',
    description: 'Market research scout for DeFi landscape questions.',
    scope: 'agent',
    type: 'explorer',
    model: null,
    isolation: 'none',
    max_tool_rounds: 6,
    allowed_tools: ['web_search', 'web_fetch', 'read_file', 'grep_search'],
    excluded_tools: [],
  },
  {
    name: 'shared-critic',
    description: 'Company-wide adversarial reviewer.',
    scope: 'tenant',
    type: 'critic',
    model: 'claude-x',
    isolation: 'none',
    max_tool_rounds: null,
    allowed_tools: [],
    excluded_tools: [],
  },
  {
    name: 'explorer',
    description: 'Fast read-only agent specialized for exploring codebases.',
    scope: 'builtin',
    type: 'explorer',
    model: null,
    isolation: 'none',
    max_tool_rounds: null,
    allowed_tools: ['web_search'],
    excluded_tools: [],
  },
];

vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey, enabled }: { queryKey: unknown[]; enabled?: boolean }) => {
    if (enabled === false) {
      return { data: undefined, isLoading: false };
    }
    const key = String(queryKey[0]);
    if (key === 'agent-subagents') {
      return { data: { subagents: listRows }, isLoading: false };
    }
    return { data: undefined, isLoading: false };
  },
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

describe('AgentSubagentsSection', () => {
  it('renders the merged list with scope badges', () => {
    const html = renderToStaticMarkup(<AgentSubagentsSection agentId="agent-1" canManage={true} />);
    expect(html).toContain('market-scout');
    expect(html).toContain('shared-critic');
    // one row per scope, badge labels resolved through i18n keys
    expect(html).toContain('agent');
    expect(html).toContain('tenant');
    expect(html).toContain('builtin');
    // model surfaces on the row when set
    expect(html).toContain('claude-x');
    // whenToUse description surfaces on every row (CC parity)
    expect(html).toContain('Market research scout for DeFi landscape questions.');
    // v3 w2: the built-in explorer helper is the platform's own text, so its row shows the Chinese name and description
    // (v3Catalog.subagents.explorer) instead of the backend's English; helpers a person or company wrote stay as typed.
    expect(html).toContain('资料检索助手');
    expect(html).toContain('快速只读检索工作区文件');
    expect(html).not.toContain('Fast read-only agent specialized for exploring codebases.');
    expect(html).toContain('Company-wide adversarial reviewer.');
  });

  it('shows the new-definition button only with manage access', () => {
    const managed = renderToStaticMarkup(<AgentSubagentsSection agentId="agent-1" canManage={true} />);
    expect(managed).toContain('newButton');

    const readOnly = renderToStaticMarkup(<AgentSubagentsSection agentId="agent-1" canManage={false} />);
    expect(readOnly).not.toContain('newButton');
  });
});

describe('toolFaceSummary', () => {
  it('summarizes explicit allow-lists with overflow count', () => {
    expect(toolFaceSummary(listRows[0])).toBe('web_search, web_fetch, read_file +1');
  });

  it('returns empty for type-preset rows', () => {
    expect(toolFaceSummary(listRows[1])).toBe('');
  });
});
