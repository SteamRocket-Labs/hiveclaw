import { describe, expect, it } from 'vitest';
import zh from './zh.json';

describe('v3 w2 repair: wording that must agree or stay plain', () => {
  it('names the three action boundaries the same way on the rules summary and on the boundary card (minor 8)', () => {
    // zh only: the rules page the review looked at is the Chinese one.
    for (const catalog of [zh]) {
      const summary = catalog.v3Settings.colleague.rules;
      const card = catalog.agent.settings.actionPolicy.actions;
      expect(summary.actionExternal).toBe(card.externalEffect.title);
      expect(summary.actionLocalRead).toBe(card.localRead.title);
      expect(summary.actionLocalWrite).toBe(card.localWrite.title);
    }
  });

  it('keeps jargon out of the connection queue and connection sign-in words in zh (minor 9)', () => {
    const e = zh.enterprise.extensions as Record<string, unknown>;
    const words = [
      e.marketplaceSources, e.marketplaceEntries, e.marketplaceSourceType, e.legacyMigrationMode,
      e.legacyMigrationBlocksEntrypoint, e.legacyMigrationReadOnly, e.legacyRuntimeWrites, e.components,
      e.createSource, e.marketplaceSourceConfigPlaceholder, zh.agent.mcpOAuth.title, zh.agent.mcpOAuth.close,
    ].map(String);
    for (const word of words) {
      expect(word).not.toMatch(/市场|投影|阻断|运行时|组件|OAuth|JSON|创建源|手动源/);
    }
  });

  it('calls the rewind action 从这里重来 everywhere, including the checkpoint panel button (minor 10)', () => {
    expect(zh.sessionWorkbench.rewind.sameSessionHere).toBe(zh.agent.chat.actions.rewind);
    expect(zh.sessionWorkbench.rewind.sameSessionHere).toBe('从这里重来');
    expect(zh.sessionWorkbench.rewind.activeRunBlocked).not.toContain('回退');
  });
});
