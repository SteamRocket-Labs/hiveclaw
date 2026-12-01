import { describe, expect, it } from 'vitest';

import { assistantNameForDisplay, wearsAssistantFace } from './assistantScope';

// Run 56 report-s1 on a phone: before the assistant binding had loaded, the header and the reply read 「我的助理」
// (the stored default name is localized without the binding) but drew the colleague glyph hashed from the id.
describe('我的助理 wears the ink hexagon exactly when the page calls it 我的助理 (v3 w8)', () => {
  it('lets a known binding decide', () => {
    expect(wearsAssistantFace('agent-me', 'agent-me', 'My Assistant')).toBe(true);
    expect(wearsAssistantFace('agent-me', 'agent-me', '周报助手')).toBe(true);
    expect(wearsAssistantFace('agent-other', 'agent-me', 'My Assistant')).toBe(false);
  });

  it('follows the shown name while the binding is unknown', () => {
    expect(wearsAssistantFace('agent-me', null, 'My Assistant')).toBe(true);
    expect(assistantNameForDisplay('My Assistant', '我的助理')).toBe('我的助理');
    expect(wearsAssistantFace('agent-weekly', null, '周报助手')).toBe(false);
    expect(wearsAssistantFace('agent-weekly', undefined, undefined)).toBe(false);
  });

  it('never gives the face to a page with no colleague', () => {
    expect(wearsAssistantFace(null, null, 'My Assistant')).toBe(false);
    expect(wearsAssistantFace('', 'agent-me', 'My Assistant')).toBe(false);
  });
});
