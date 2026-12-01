import { describe, expect, it } from 'vitest';

import en from '../i18n/en.json';
import zh from '../i18n/zh.json';
import { translateFromCatalog } from '../test/i18nMock';
import { offboardingRevocationSummary } from './offboardingRevocationSummary';

const none = { agent_permissions: 0, resource_permissions: 0, knowledge_grants: 0, refresh_tokens: 0,
  external_principals: 0, local_bridge_connections: 0, runtime_tasks: 0, pending_approvals: 0 };
const tIn = (catalog: Record<string, unknown>) => (key: string, fallback: string, values?: Record<string, unknown>) =>
  translateFromCatalog(catalog, key, fallback, values);

// G8 run, shots/08-A-preview-D.png: 「2 直接权限 · 0 知识授权 · 0 登录会话 · 0 身份绑定 · 0 在途任务与待审批」.
describe('the offboarding preview says what is revoked in a sentence (G8 item 6)', () => {
  it('reads as the run case in Chinese', () => {
    const text = offboardingRevocationSummary({ ...none, agent_permissions: 1, resource_permissions: 1 }, tIn(zh), 'zh');
    expect(text).toBe('会收回 2 项直接权限；没有知识授权、登录会话、身份绑定或没做完的事');
    expect(text).not.toContain('在途任务与待审批');
  });

  it('names every non-zero kind with its own measure word', () => {
    const text = offboardingRevocationSummary({ ...none, agent_permissions: 2, knowledge_grants: 4, refresh_tokens: 1,
      external_principals: 1, local_bridge_connections: 2, runtime_tasks: 1, pending_approvals: 2 }, tIn(zh), 'zh');
    expect(text).toBe('会收回 2 项直接权限、4 项知识授权、1 个登录会话、3 个身份绑定和3 件没做完的事');
  });

  it('says there is nothing when every count is zero', () => {
    expect(offboardingRevocationSummary(none, tIn(zh), 'zh')).toBe('没有直接权限、知识授权、登录会话、身份绑定或没做完的事');
  });

  it('reads in English from the English catalog', () => {
    expect(offboardingRevocationSummary({ ...none, agent_permissions: 2 }, tIn(en), 'en'))
      .toBe('Will revoke 2 direct permission(s); no knowledge grants, sign-in sessions, identity bindings, or unfinished work');
  });
});
