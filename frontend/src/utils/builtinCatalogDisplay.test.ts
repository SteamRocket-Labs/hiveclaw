import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';
import en from '../i18n/en.json';
import zh from '../i18n/zh.json';
import { translateFromCatalog } from '../test/i18nMock';
import {
  localizeBuiltinSkill,
  localizeBuiltinSubagent,
  localizeExtensionFormat,
  localizeExtensionStatus,
  localizeMcpAuthStatus,
  localizeMcpServerStatus,
  localizeSkillCommandDescription,
  localizeSyncStatus,
} from './builtinCatalogDisplay';

const t = ((key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
  translateFromCatalog(zh, key, fallbackOrOptions, options)) as unknown as TFunction;

// Every skill the platform ships: folder_name plus the name its SKILL.md / library seed carries
// (backend/app/services/skill_seeder.py:140-215, backend/app/templates/system_skills/*/SKILL.md,
// backend/hr_agent_template/skills/create-employee/SKILL.md).
const SHIPPED: Array<[folder: string, original: string, zhName: string]> = [
  ['skill-creator', 'skill-creator', '技能创建助手'],
  ['skill-creator', 'Skill Creator', '技能创建助手'],
  ['mcp-installer', 'MCP Tool Installer', '连接安装助手'],
  ['web-research', 'Advanced Web Research', '深度网页检索'],
  ['feishu-integration', 'Feishu Integration', '飞书协作'],
  ['plaza-guide', 'Plaza Guide', '广场发布'],
  ['email-guide', 'Email Guide', '邮件收发'],
  ['dingtalk-integration', 'DingTalk Integration', '钉钉协作'],
  ['skill-marketplace', 'Skill Marketplace Vetting', '技能甄选安装'],
  ['office-productivity', 'Office Productivity', '办公文档处理'],
  ['create-employee', 'create_employee', '招聘数字员工'],
];

describe('localizeBuiltinSkill', () => {
  it.each(SHIPPED)('maps the shipped workspace skill %s (%s) to its Chinese name and description', (folder, original, zhName) => {
    const shown = localizeBuiltinSkill({ id: original, name: original, folder_name: folder, source: 'workspace' }, t);
    expect(shown.name).toBe(zhName);
    expect(shown.description).toBeTruthy();
    expect(shown.description).toMatch(/\p{Script=Han}/u);
  });

  it('maps the company library preset (is_builtin, no source field) the same way', () => {
    expect(localizeBuiltinSkill({ name: 'Email Guide', folder_name: 'email-guide', is_builtin: true, description: 'English seed text' }, t))
      .toEqual({ name: '邮件收发', description: '读取、回复和发送工作邮件' });
  });

  it('shows a skill as typed when it is not the shipped one', () => {
    // A person renamed the shipped skill inside skills/email-guide/ (source 'workspace', same folder).
    expect(localizeBuiltinSkill({ name: 'Quarterly Mail Playbook', folder_name: 'email-guide', source: 'workspace', description: 'Mine' }, t))
      .toEqual({ name: 'Quarterly Mail Playbook', description: 'Mine' });
    // v3 w2 (repair check): a rename that keeps the shipped English and adds Chinese or punctuation is still the person's.
    for (const name of ['Email Guide 财务版', 'Email Guide（市场部）', 'Email Guide v2']) {
      expect(localizeBuiltinSkill({ name, folder_name: 'email-guide', source: 'workspace', description: 'Mine' }, t))
        .toEqual({ name, description: 'Mine' });
    }
    // The shipped name in either spelling still maps.
    expect(localizeBuiltinSkill({ name: 'skill-creator', folder_name: 'skill-creator', source: 'workspace' }, t).name).not.toBe('skill-creator');
    expect(localizeBuiltinSkill({ name: 'create_employee', folder_name: 'create-employee', source: 'workspace' }, t).name).not.toBe('create_employee');
    // A third-party / ClawHub install whose normalized key happens to be a shipped id: no folder, not a workspace skill.
    expect(localizeBuiltinSkill({ name: 'skill-creator', source: 'clawhub' }, t).name).toBe('skill-creator');
    expect(localizeBuiltinSkill({ name: 'skill-creator', folder_name: 'skill-creator', source: 'url' }, t).name).toBe('skill-creator');
    // A tenant's own library skill with a shipped folder name and name is not flagged as platform-made.
    expect(localizeBuiltinSkill({ name: 'Email Guide', folder_name: 'email-guide', is_builtin: false }, t).name).toBe('Email Guide');
    // A retired platform skill has no mapping any more.
    expect(localizeBuiltinSkill({ name: 'Industry Research', folder_name: 'industry-research', source: 'workspace' }, t).name).toBe('Industry Research');
    // Nothing known: falls back to the id, never to a made-up name.
    expect(localizeBuiltinSkill({ name: '' }, t).name).toBe('');
  });
});

describe('localizeBuiltinSubagent', () => {
  it('maps the three built-in helpers and leaves a person\'s helper of the same name alone', () => {
    expect(localizeBuiltinSubagent({ name: 'critic', scope: 'builtin', description: 'English' }, t).name).toBe('核查助手');
    expect(localizeBuiltinSubagent({ name: 'explorer', scope: 'builtin', description: 'English' }, t).name).toBe('资料检索助手');
    expect(localizeBuiltinSubagent({ name: 'general-purpose', scope: 'builtin', description: 'English' }, t).name).toBe('通用协作助手');
    expect(localizeBuiltinSubagent({ name: 'critic', scope: 'agent', description: 'Custom user helper' }, t))
      .toEqual({ name: 'critic', description: 'Custom user helper' });
    expect(localizeBuiltinSubagent({ name: 'new-builtin', scope: 'builtin', description: 'Typed' }, t))
      .toEqual({ name: 'new-builtin', description: 'Typed' });
  });
});

describe('localizeSkillCommandDescription', () => {
  it('describes shipped skills in Chinese only when the entry still names the shipped skill', () => {
    expect(localizeSkillCommandDescription({ name: 'skill-creator', description: 'Use the skill-creator Skill with this request.' }, t))
      .toBe('创建、修改和优化同事可复用的技能做法');
    // minor 11: the HR colleague's entry must not print the raw id create_employee.
    const hr = localizeSkillCommandDescription({ name: 'create_employee', description: 'Use the create_employee Skill with this request.' }, t);
    expect(hr).not.toContain('create_employee');
    expect(hr).toBe('通过确认方案的流程招聘并配置新的数字员工');
    // A third-party skill whose key is skill-creator but whose own name differs: shown generically, with its typed name.
    expect(localizeSkillCommandDescription({ name: 'skill-creator', description: 'Use the Fancy Builder Skill with this request.' }, t))
      .toBe('在本次请求中使用「Fancy Builder」技能。');
    expect(localizeSkillCommandDescription({ name: 'custom-flow', description: 'Use the Custom Flow Skill with this request.' }, t))
      .toBe('在本次请求中使用「Custom Flow」技能。');
    expect(localizeSkillCommandDescription({ name: 'custom-flow', description: '整理销售日报' }, t)).toBe('整理销售日报');
    expect(localizeSkillCommandDescription({ name: 'custom-flow', description: '' }, t)).toBe('技能');
  });
});

describe('enum labels use real backend values and a neutral fallback', () => {
  it('maps marketplace source / entry statuses and sync states', () => {
    expect(localizeExtensionStatus('enabled', t)).toBe('已启用');
    expect(localizeExtensionStatus('disabled', t)).toBe('已停用');
    expect(localizeExtensionStatus('available', t)).toBe('可提交审核');
    expect(localizeExtensionStatus('review_required', t)).toBe('待审核');
    expect(localizeSyncStatus('never_synced', t)).toBe('尚未同步');
    expect(localizeSyncStatus('synced', t)).toBe('已同步');
    expect(localizeSyncStatus('failed', t)).toBe('同步失败');
  });

  it('maps every format and component type the backend writes', () => {
    for (const [value, label] of [
      ['cc_plugin', 'Claude Code 扩展包'],
      ['codex_plugin', 'Codex 扩展包'],
      ['legacy_pack', '旧版能力包'],
      ['slash_command', '快捷指令'],
      ['skill', '技能'],
      ['subagent', '协作助手'],
      ['hook', '自动检查'],
      ['mcp_server', '外部服务连接'],
    ]) {
      expect(localizeExtensionFormat(value, t)).toBe(label);
    }
  });

  it('maps every connection status and sign-in state, so a failed sign-in reads as a failure', () => {
    expect(localizeMcpServerStatus('connected', t)).toBe('已连接');
    expect(localizeMcpServerStatus('needs_auth', t)).toBe('需要授权');
    expect(localizeMcpServerStatus('failed', t)).toBe(zh.agent.extensions.status.failed);
    expect(localizeMcpAuthStatus('none', t)).toBe('无需单独登录');
    expect(localizeMcpAuthStatus('configured', t)).toBe('已授权');
    expect(localizeMcpAuthStatus('expired', t)).toBe('授权已过期');
    expect(localizeMcpAuthStatus('error', t)).toBe('授权失败');
  });

  it('falls back to one neutral label per enum that claims no state and never echoes the raw value', () => {
    const labels = [
      localizeExtensionStatus('mystery_status_99', t),
      localizeSyncStatus('weird_sync_state', t),
      localizeExtensionFormat('unknown_format_v2', t),
      localizeMcpServerStatus('strange_server_state', t),
      localizeMcpAuthStatus('mystery_auth_mode', t),
      localizeExtensionStatus(null, t),
      localizeMcpAuthStatus(undefined, t),
    ];
    for (const label of labels) {
      expect(label).toMatch(/^其他/);
      expect(label).not.toMatch(/mystery|weird|unknown_format|strange/);
    }
  });

  it('keeps zh and en catalogs on the same key set for every key these helpers read', () => {
    const keys = (catalog: Record<string, any>) => [
      Object.keys(catalog.v3Catalog.skills).sort(),
      Object.keys(catalog.v3Catalog.subagents).sort(),
      Object.keys(catalog.enterprise.extensions.statusLabels).sort(),
      Object.keys(catalog.enterprise.extensions.syncLabels).sort(),
      Object.keys(catalog.enterprise.extensions.formatLabels).sort(),
      Object.keys(catalog.agent.extensions.status).sort(),
      Object.keys(catalog.agent.extensions.authStatus).sort(),
    ];
    expect(keys(zh)).toEqual(keys(en));
    // Retired platform skills have no strings left.
    expect(Object.keys(zh.v3Catalog.skills)).not.toContain('industryResearch');
    expect(Object.keys(zh.v3Catalog.skills)).not.toContain('topicDeepDive');
    expect(Object.keys(zh.v3Catalog.skills)).not.toContain('sourceLedgerAudit');
  });
});
