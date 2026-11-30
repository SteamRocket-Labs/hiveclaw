import type { TFunction } from 'i18next';

// Platform-shipped skills: folder_name -> [i18n key under v3Catalog.skills, the English name the shipped copy carries].
// The name is the SKILL.md frontmatter name (backend/app/templates/system_skills, agent_template, packs, hr_agent_template)
// or the library seed name (backend/app/services/skill_seeder.py); `skill-creator` ships under both spellings.
const SHIPPED_SKILLS: Record<string, [key: string, original: string]> = {
  'skill-creator': ['skillCreator', 'Skill Creator'],
  'mcp-installer': ['mcpInstaller', 'MCP Tool Installer'],
  'web-research': ['webResearch', 'Advanced Web Research'],
  'feishu-integration': ['feishuIntegration', 'Feishu Integration'],
  'plaza-guide': ['plazaGuide', 'Plaza Guide'],
  'email-guide': ['emailGuide', 'Email Guide'],
  'dingtalk-integration': ['dingtalkIntegration', 'DingTalk Integration'],
  'skill-marketplace': ['skillMarketplace', 'Skill Marketplace Vetting'],
  'office-productivity': ['officeProductivity', 'Office Productivity'],
  'create-employee': ['createEmployee', 'create_employee'],
};
const HELPERS: Record<string, string> = { critic: 'critic', explorer: 'explorer', 'general-purpose': 'generalPurpose' };

// Only case, spaces, '-' and '_' are ignored ("Skill Creator" = "skill-creator"); any other text a person added keeps it theirs.
const slug = (value: unknown) => String(value ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
const norm = (value: unknown) => String(value ?? '').trim().toLowerCase();
const own = <T,>(table: Record<string, T>, key: string): T | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);
const pick = (value: unknown, known: readonly string[]) => (known.includes(norm(value)) ? norm(value) : 'other');

interface SkillLike {
  name?: string | null;
  id?: string | null;
  description?: string | null;
  folder_name?: string | null;
  source?: string | null;
  is_builtin?: boolean | null;
}

/**
 * A skill reads in Chinese only when it is still the platform's own copy: a workspace skill (or a library preset flagged
 * is_builtin) in a shipped folder that still carries its shipped English name. Anything a person renamed, a third party
 * installed, or a company wrote shows exactly as typed.
 */
export function localizeBuiltinSkill(skill: SkillLike, t: TFunction): { name: string; description: string | null } {
  const shipped = own(SHIPPED_SKILLS, String(skill.folder_name ?? ''));
  const platformCopy = skill.source === 'workspace' || skill.is_builtin === true;
  if (shipped && platformCopy && slug(skill.name) === slug(shipped[1])) {
    return { name: t(`v3Catalog.skills.${shipped[0]}.name`), description: t(`v3Catalog.skills.${shipped[0]}.desc`) };
  }
  return { name: (skill.name || skill.id || '').trim(), description: skill.description?.trim() || null };
}

export function localizeBuiltinSubagent(
  row: { name: string; scope?: string | null; description?: string | null },
  t: TFunction,
): { name: string; description: string } {
  const key = row.scope === 'builtin' ? own(HELPERS, norm(row.name)) : undefined;
  if (key) return { name: t(`v3Catalog.subagents.${key}.name`), description: t(`v3Catalog.subagents.${key}.desc`) };
  return { name: row.name, description: row.description || '' };
}

const SKILL_COMMAND_RE = /^Use the (.+) Skill with this request\.$/i;

/**
 * The "/" menu entry carries no source or folder, only the skill's name and the backend's English template. It reads as
 * the shipped skill only when that template names the very same shipped skill; otherwise a generic sentence with the typed name.
 */
export function localizeSkillCommandDescription(
  command: { name: string; description?: string | null },
  t: TFunction,
): string {
  const raw = (command.description || '').trim();
  const named = SKILL_COMMAND_RE.exec(raw)?.[1]?.trim();
  const asShipped = localizeBuiltinSkill(
    { name: command.name, folder_name: command.name.replace(/_/g, '-'), source: 'workspace' },
    t,
  );
  if (named === command.name && asShipped.description) return asShipped.description;
  if (named) return t('agent.chat.commands.skillGenericDescription', 'Use the "{{name}}" skill for this request.', { name: named });
  return raw || t('agent.chat.commands.category.skill', 'Skill');
}

// One lookup per enum, keyed by the values the backend really writes; anything else reads as a neutral `.other` label.
export const localizeExtensionStatus = (v: unknown, t: TFunction) =>
  t(`enterprise.extensions.statusLabels.${pick(v, ['enabled', 'disabled', 'available', 'review_required', 'missing'])}`);
export const localizeSyncStatus = (v: unknown, t: TFunction) =>
  t(`enterprise.extensions.syncLabels.${pick(v, ['never_synced', 'synced', 'failed'])}`);
export const localizeExtensionFormat = (v: unknown, t: TFunction) =>
  t(`enterprise.extensions.formatLabels.${pick(v, ['cc_plugin', 'codex_plugin', 'legacy_pack', 'slash_command', 'skill', 'subagent', 'hook', 'mcp_server'])}`);
export const localizeMcpServerStatus = (v: unknown, t: TFunction) =>
  t(`agent.extensions.status.${pick(v, ['available', 'connected', 'pending_review', 'needs_auth', 'expired', 'failed', 'error', 'disabled'])}`);
export const localizeMcpAuthStatus = (v: unknown, t: TFunction) =>
  t(`agent.extensions.authStatus.${pick(v, ['none', 'configured', 'expired', 'error'])}`);

// Where an installed skill came from: the backend's `workspace`, or an install kind (mcp_server_service.py SKILL_INSTALL_KINDS).
export function localizeSkillSource(source: unknown, t: TFunction): string {
  switch (norm(source)) {
    case 'workspace': return t('v3Settings.colleague.abilities.skillSourceWorkspace', 'Workspace skill');
    case 'platform_skill': return t('v3Settings.colleague.abilities.skillSourceCompany', 'Company skill');
    case 'clawhub_skill': return t('v3Settings.colleague.abilities.skillSourceClawhub', 'Installed from ClawHub');
    case 'external_skill_url': return t('v3Settings.colleague.abilities.skillSourceUrl', 'Imported from a link');
    default: return t('v3Settings.colleague.abilities.skillSourceOther', 'Other source');
  }
}
