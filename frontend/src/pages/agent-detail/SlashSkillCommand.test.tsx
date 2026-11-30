import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import type { CommandIndexEntry } from '../../api/domains/ccParity';
import SlashCommandMenu from './SlashCommandMenu';
import { commandDescriptionForDisplay } from './sessionCommandPanelPresentation';

const translate = (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
  translateFromCatalog(zh, key, fallbackOrOptions, options);

// The index entry GET /agents/{id}/commands?surface=user returns for the built-in /skill command
// (command_registry.py: source "skill", no aliases, description in English for the model).
const skillCommand: CommandIndexEntry = {
  name: 'skill',
  canonical_name: 'skill',
  aliases: [],
  description: 'List or invoke installed Skills. Individual Skills also appear as slash commands.',
  category: 'skill',
  source: 'skill',
  execution_mode: 'runtime',
  permission_mode: 'default',
  bridge_safe: true,
  remote_safe: true,
};

// What _dynamic_skill_commands (api/commands.py) returns for one installed skill.
const installedSkill: CommandIndexEntry = {
  name: 'sales-audit',
  canonical_name: 'sales-audit',
  aliases: [],
  description: 'Use the Sales Audit Skill with this request.',
  category: 'skill',
  source: 'skill',
  execution_mode: 'runtime',
  permission_mode: 'default',
  bridge_safe: true,
  remote_safe: true,
};

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: translate }) }));
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: [skillCommand, installedSkill], isLoading: false, isError: false, error: null }),
}));

describe('the /skill command in the slash menu', () => {
  it('reads in plain Chinese with no English words and no internal term', () => {
    const text = commandDescriptionForDisplay(skillCommand, translate as never);
    expect(text).toBe('查看或使用已安装的技能。');
    expect(text).not.toMatch(/[A-Za-z]/);
  });

  it('shows that Chinese description in the menu, not the model-facing English one', () => {
    const markup = renderToStaticMarkup(
      <SlashCommandMenu agentId="a-1" sessionId="s-1" inputValue="/sk" onPickCommand={() => undefined} />,
    );
    expect(markup).toContain('查看或使用已安装的技能。');
    expect(markup).not.toContain('List or invoke');
    expect(markup).not.toContain('Individual Skills');
  });

  it('still describes an installed skill from its own name', () => {
    expect(commandDescriptionForDisplay(installedSkill, translate as never)).toBe('在本次请求中使用「Sales Audit」技能。');
  });
});
