import { describe, expect, it } from 'vitest';
import zh from '../i18n/zh.json';
import { translateFromCatalog } from '../test/i18nMock';
import {
  localizeBuiltinSkill,
  localizeBuiltinSubagent,
  localizeExtensionFormat,
  localizeExtensionPolicy,
  localizeExtensionStatus,
  localizeMarketplaceSourceType,
  localizeMcpAuthStatus,
  localizeMcpServerStatus,
  localizeSkillCommandDescription,
  localizeSyncStatus,
} from './builtinCatalogDisplay';

const t = (key: string, fallback?: string, options?: Record<string, unknown>) =>
  translateFromCatalog(zh, key, fallback, options);

describe('builtinCatalogDisplay', () => {
  it('maps built-in skills by stable id and preserves user-typed custom skills', () => {
    expect(localizeBuiltinSkill({ id: 'DingTalk Integration', folder_name: 'dingtalk-integration', name: 'DingTalk Integration' }, t))
      .toEqual({ name: '钉钉协作', description: '处理钉钉里的对话和消息通知', isBuiltin: true });
    expect(localizeBuiltinSkill({ id: 'Email Guide', folder_name: 'email-guide', name: 'Email Guide' }, t).name)
      .toBe('邮件收发');
    expect(localizeBuiltinSkill({ id: 'Feishu Integration', folder_name: 'feishu-integration', name: 'Feishu Integration' }, t).name)
      .toBe('飞书协作');
    expect(localizeBuiltinSkill({ id: 'MCP Tool Installer', folder_name: 'mcp-installer', name: 'MCP Tool Installer' }, t).name)
      .toBe('连接安装助手');
    expect(localizeBuiltinSkill({ id: 'skill-creator', name: 'skill-creator' }, t).name)
      .toBe('技能创建助手');

    expect(localizeBuiltinSkill({ id: 'custom-1', folder_name: 'custom-1', name: 'Quarterly Playbook', description: 'User typed' }, t))
      .toEqual({ name: 'Quarterly Playbook', description: 'User typed', isBuiltin: false });
  });

  it('maps built-in subagents by stable id and preserves user-created helpers', () => {
    expect(localizeBuiltinSubagent({ name: 'critic', scope: 'builtin', description: 'English critic' }, t).name).toBe('核查助手');
    expect(localizeBuiltinSubagent({ name: 'explorer', scope: 'builtin', description: 'English explorer' }, t).name).toBe('资料检索助手');
    expect(localizeBuiltinSubagent({ name: 'general-purpose', scope: 'builtin', description: 'English worker' }, t).name).toBe('通用协作助手');

    expect(localizeBuiltinSubagent({ name: 'critic', scope: 'agent', description: 'Custom user helper' }, t))
      .toEqual({ name: 'critic', description: 'Custom user helper', isBuiltin: false });
  });

  it('localizes slash skill descriptions and replaces backend English templates', () => {
    expect(localizeSkillCommandDescription({ name: 'skill-creator', description: 'Use the skill-creator Skill with this request.' }, t))
      .toBe('创建、修改和优化同事可复用的技能做法');
    expect(localizeSkillCommandDescription({ name: 'custom-flow', description: 'Use the Custom Flow Skill with this request.' }, t))
      .toBe('在本次请求中使用「Custom Flow」技能。');
    expect(localizeSkillCommandDescription({ name: 'custom-flow', description: '整理销售日报' }, t))
      .toBe('整理销售日报');
  });

  it('maps admin extension enums and falls back to plain generic Chinese labels for unknown values', () => {
    expect(localizeMarketplaceSourceType('manual', t)).toBe('手动');
    expect(localizeMarketplaceSourceType('weird_source_xyz', t)).toBe('外部来源');
    expect(localizeMarketplaceSourceType('weird_source_xyz', t)).not.toContain('weird_source_xyz');

    expect(localizeExtensionStatus('review_required', t)).toBe('待审核');
    expect(localizeExtensionStatus('enabled', t)).toBe('已启用');
    expect(localizeExtensionStatus('mystery_status_99', t)).toBe('状态更新中');
    expect(localizeExtensionStatus('mystery_status_99', t)).not.toContain('mystery_status_99');

    expect(localizeSyncStatus('synced', t)).toBe('已同步');
    expect(localizeSyncStatus('never_synced', t)).toBe('尚未同步');
    expect(localizeSyncStatus('weird_sync_state', t)).toBe('待同步');
    expect(localizeSyncStatus('weird_sync_state', t)).not.toContain('weird_sync_state');

    expect(localizeExtensionFormat('mcp_server', t)).toBe('外部服务连接');
    expect(localizeExtensionFormat('unknown_format_v2', t)).toBe('外部能力');
    expect(localizeExtensionFormat('unknown_format_v2', t)).not.toContain('unknown_format_v2');

    expect(localizeExtensionPolicy('allow', t)).toBe('已放行');
    expect(localizeExtensionPolicy('unlisted_policy', t)).toBe('公司策略');
    expect(localizeExtensionPolicy('unlisted_policy', t)).not.toContain('unlisted_policy');

    expect(localizeMcpServerStatus('connected', t)).toBe('已连接');
    expect(localizeMcpServerStatus('strange_server_state', t)).toBe('状态更新中');
    expect(localizeMcpServerStatus('strange_server_state', t)).not.toContain('strange_server_state');

    expect(localizeMcpAuthStatus('none', t)).toBe('无需单独登录');
    expect(localizeMcpAuthStatus('mystery_auth_mode', t)).toBe('由公司统一管理授权');
    expect(localizeMcpAuthStatus('mystery_auth_mode', t)).not.toContain('mystery_auth_mode');
  });
});
