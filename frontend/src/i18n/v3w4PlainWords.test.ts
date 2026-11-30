import { describe, expect, it } from 'vitest';

import en from './en.json';
import zh from './zh.json';

describe('v3 w4 plain wording for member and admin surfaces', () => {
  it('replaces engineering jargon in session permission mode descriptions', () => {
    const desc = zh.agent.chat.composer.permissionModeDesc;
    expect(desc.default).not.toMatch(/敏感会话动作/);
    expect(desc.bypassPermissions).not.toMatch(/跳过会话内批准弹窗|企业硬规则/);
    expect(desc.default).toBe('做重要操作前先问你');
    expect(desc.bypassPermissions).toBe('不在这段对话里逐项询问，但仍遵守公司规则');

    expect(en.agent.chat.composer.permissionModeDesc.default).not.toMatch(/sensitive session actions/i);
    expect(en.agent.chat.composer.permissionModeDesc.bypassPermissions).not.toMatch(/Bypass session prompts|enterprise rules/i);
  });

  it('replaces engineering jargon on admin models, connections, and rules surfaces', () => {
    expect(zh.v3Admin.models.limitRuntimeTitle).not.toContain('运行保护策略');
    expect(zh.runtimeBudgets.profileTabs).not.toContain('运行保护策略');
    expect(zh.approvalRequest.actions.planAuthorization).not.toContain('计划授权');
    expect(zh.v3Admin.connections.subtabCustomApi).not.toContain('自定义接口');

    expect(zh.v3Admin.models.limitRuntimeTitle).toBe('运行上限与保护');
    expect(zh.v3Admin.models.limitRuntimeSub).not.toContain('用量上限');
    expect(zh.v3Admin.models.limitRuntimeSub).toBe('每次运行最多能做多少');
    expect(en.v3Admin.models.limitRuntimeSub).toBe('How much a single run can do');
    expect(zh.approvalRequest.actions.planAuthorization).toBe('按确认过的方案继续执行');
    expect(zh.v3Admin.connections.subtabCustomApi).toBe('自建连接');
    expect(en.approvalRequest.actions.planAuthorization).not.toMatch(/plan authorization/i);
  });
});
