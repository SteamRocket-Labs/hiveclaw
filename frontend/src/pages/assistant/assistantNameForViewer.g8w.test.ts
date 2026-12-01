import { describe, expect, it } from 'vitest';

import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import { assistantNameForViewer } from './assistantScope';

const t = (key: string, fallback: string) => translateFromCatalog(zh, key, fallback);

// G8 run, member S after an offboarding handover: the sidebar showed two colleagues both named 「我的助理」, the bound
// one and the assistant S inherited from L. Only the viewer's own bound assistant keeps that name.
describe('only the viewer\'s own assistant is called 我的助理 (G8 item 1)', () => {
  it('names the bound assistant 我的助理', () => {
    expect(assistantNameForViewer({ name: 'My Assistant', agentId: 'a-me', assistantAgentId: 'a-me', t })).toBe('我的助理');
  });

  it('names an inherited assistant 助理, never 我的助理', () => {
    expect(assistantNameForViewer({ name: 'My Assistant', agentId: 'a-inherited', assistantAgentId: 'a-me', t })).toBe('助理');
  });

  it('leaves every other stored name alone', () => {
    expect(assistantNameForViewer({ name: 'L 的报价助手', agentId: 'a-quote', assistantAgentId: 'a-me', t })).toBe('L 的报价助手');
    expect(assistantNameForViewer({ name: '周报助手', agentId: 'a-me', assistantAgentId: 'a-me', t })).toBe('周报助手');
  });

  it('follows the face rule while the binding is unknown, so a slow binding never splits name and glyph', () => {
    expect(assistantNameForViewer({ name: 'My Assistant', agentId: 'a-me', assistantAgentId: null, t })).toBe('我的助理');
  });

  it('reads English from the catalog fallbacks too', () => {
    const en = (_key: string, fallback: string) => fallback;
    expect(assistantNameForViewer({ name: 'My Assistant', agentId: 'a-inherited', assistantAgentId: 'a-me', t: en })).toBe('Assistant');
  });
});
