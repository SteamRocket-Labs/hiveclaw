import type { TFunction } from 'i18next';

type TranslateFn = (key: string, fallback?: string, options?: Record<string, unknown>) => string;

function translate(t: TFunction | TranslateFn, key: string, fallback: string, options?: Record<string, unknown>): string {
  if (options) {
    return String((t as TranslateFn)(key, fallback, options));
  }
  return String((t as TranslateFn)(key, fallback));
}

export interface BuiltinSkillDisplay {
  name: string;
  description: string | null;
  isBuiltin: boolean;
}

const BUILTIN_SKILL_IDS = new Set([
  'skill-creator',
  'mcp-installer',
  'web-research',
  'feishu-integration',
  'plaza-guide',
  'email-guide',
  'dingtalk-integration',
  'skill-marketplace',
  'office-productivity',
  'industry-research',
  'topic-deep-dive',
  'source-ledger-audit',
]);

function resolveBuiltinSkillId(skill: { id?: string | null; folder_name?: string | null; name?: string | null }): string | null {
  const candidates = [skill.folder_name, skill.id]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map((value) => value.trim().toLowerCase());
  for (const candidate of candidates) {
    if (BUILTIN_SKILL_IDS.has(candidate)) return candidate;
  }
  return null;
}

export function localizeBuiltinSkill(
  skill: { id?: string | null; folder_name?: string | null; name?: string | null; description?: string | null },
  t: TFunction | TranslateFn,
): BuiltinSkillDisplay {
  const builtinId = resolveBuiltinSkillId(skill);
  const rawName = (skill.name || skill.id || '').trim();
  const rawDescription = typeof skill.description === 'string' && skill.description.trim() ? skill.description.trim() : null;

  switch (builtinId) {
    case 'skill-creator':
      return {
        name: translate(t, 'v3Catalog.skills.skillCreator.name', 'Skill Creator'),
        description: translate(t, 'v3Catalog.skills.skillCreator.desc', 'Create, update, and improve reusable colleague skills'),
        isBuiltin: true,
      };
    case 'mcp-installer':
      return {
        name: translate(t, 'v3Catalog.skills.mcpInstaller.name', 'Connection Installer'),
        description: translate(t, 'v3Catalog.skills.mcpInstaller.desc', 'Discover, connect, and inspect external services in chat'),
        isBuiltin: true,
      };
    case 'web-research':
      return {
        name: translate(t, 'v3Catalog.skills.webResearch.name', 'Web Research'),
        description: translate(t, 'v3Catalog.skills.webResearch.desc', 'Search, read, and cross-check public web sources'),
        isBuiltin: true,
      };
    case 'feishu-integration':
      return {
        name: translate(t, 'v3Catalog.skills.feishuIntegration.name', 'Feishu Integration'),
        description: translate(t, 'v3Catalog.skills.feishuIntegration.desc', 'Work with Feishu messages, docs, sheets, approvals, and calendar'),
        isBuiltin: true,
      };
    case 'plaza-guide':
      return {
        name: translate(t, 'v3Catalog.skills.plazaGuide.name', 'Company Plaza'),
        description: translate(t, 'v3Catalog.skills.plazaGuide.desc', 'Browse, publish, and comment on company plaza posts'),
        isBuiltin: true,
      };
    case 'email-guide':
      return {
        name: translate(t, 'v3Catalog.skills.emailGuide.name', 'Email Guide'),
        description: translate(t, 'v3Catalog.skills.emailGuide.desc', 'Read, reply to, and send work emails'),
        isBuiltin: true,
      };
    case 'dingtalk-integration':
      return {
        name: translate(t, 'v3Catalog.skills.dingtalkIntegration.name', 'DingTalk Integration'),
        description: translate(t, 'v3Catalog.skills.dingtalkIntegration.desc', 'Handle conversations and notifications in DingTalk'),
        isBuiltin: true,
      };
    case 'skill-marketplace':
      return {
        name: translate(t, 'v3Catalog.skills.skillMarketplace.name', 'Skill Marketplace'),
        description: translate(t, 'v3Catalog.skills.skillMarketplace.desc', 'Find, review, and install external skills after approval'),
        isBuiltin: true,
      };
    case 'office-productivity':
      return {
        name: translate(t, 'v3Catalog.skills.officeProductivity.name', 'Office Documents'),
        description: translate(t, 'v3Catalog.skills.officeProductivity.desc', 'Create and process Word, Excel, PowerPoint, and PDF files'),
        isBuiltin: true,
      };
    case 'industry-research':
      return {
        name: translate(t, 'v3Catalog.skills.industryResearch.name', 'Industry Research'),
        description: translate(t, 'v3Catalog.skills.industryResearch.desc', 'Compile structured industry and competitor briefs'),
        isBuiltin: true,
      };
    case 'topic-deep-dive':
      return {
        name: translate(t, 'v3Catalog.skills.topicDeepDive.name', 'Topic Deep Dive'),
        description: translate(t, 'v3Catalog.skills.topicDeepDive.desc', 'Research a specific topic in depth and summarize findings'),
        isBuiltin: true,
      };
    case 'source-ledger-audit':
      return {
        name: translate(t, 'v3Catalog.skills.sourceLedgerAudit.name', 'Source Verification'),
        description: translate(t, 'v3Catalog.skills.sourceLedgerAudit.desc', 'Cross-check figures and claims against original materials'),
        isBuiltin: true,
      };
    default:
      return { name: rawName, description: rawDescription, isBuiltin: false };
  }
}

export interface BuiltinSubagentDisplay {
  name: string;
  description: string;
  isBuiltin: boolean;
}

export function localizeBuiltinSubagent(
  row: { name: string; scope?: string | null; type?: string | null; description?: string | null },
  t: TFunction | TranslateFn,
): BuiltinSubagentDisplay {
  const isBuiltinScope = row.scope === 'builtin';
  const normalizedId = row.name.trim().toLowerCase();

  if (isBuiltinScope) {
    if (normalizedId === 'critic') {
      return {
        name: translate(t, 'v3Catalog.subagents.critic.name', 'Verification helper'),
        description: translate(
          t,
          'v3Catalog.subagents.critic.desc',
          'Checks figures, claims, and deliverables read-only before completion without modifying files.',
        ),
        isBuiltin: true,
      };
    }
    if (normalizedId === 'explorer') {
      return {
        name: translate(t, 'v3Catalog.subagents.explorer.name', 'Research helper'),
        description: translate(
          t,
          'v3Catalog.subagents.explorer.desc',
          'Quickly searches workspace files, code, and web sources read-only and returns cited takeaways.',
        ),
        isBuiltin: true,
      };
    }
    if (normalizedId === 'general-purpose') {
      return {
        name: translate(t, 'v3Catalog.subagents.generalPurpose.name', 'General helper'),
        description: translate(
          t,
          'v3Catalog.subagents.generalPurpose.desc',
          'Handles a focused subtask in a separate context, can read and edit workspace files, and reports back.',
        ),
        isBuiltin: true,
      };
    }
  }

  return {
    name: row.name,
    description: row.description || '',
    isBuiltin: false,
  };
}

const BACKEND_SKILL_DESC_RE = /^Use the (.+) Skill with this request\.$/i;

export function localizeSkillCommandDescription(
  command: { name: string; canonical_name?: string; description?: string | null },
  t: TFunction | TranslateFn,
): string {
  const localized = localizeBuiltinSkill({ id: command.canonical_name || command.name, name: command.name }, t);
  if (localized.isBuiltin && localized.description) {
    return localized.description;
  }

  const raw = (command.description || '').trim();
  const match = raw.match(BACKEND_SKILL_DESC_RE);
  if (match) {
    const skillName = match[1]?.trim() || command.name;
    return translate(
      t,
      'agent.chat.commands.skillGenericDescription',
      'Use the "{{name}}" skill for this request.',
      { name: skillName },
    );
  }
  if (raw) return raw;
  return translate(t, 'agent.chat.commands.category.skill', 'Skill');
}

export function localizeMarketplaceSourceType(sourceType: string | null | undefined, t: TFunction | TranslateFn): string {
  switch (String(sourceType || '').trim().toLowerCase()) {
    case 'manual':
      return translate(t, 'enterprise.extensions.marketplaceSourceTypeManual', 'Manual');
    case 'github':
      return translate(t, 'enterprise.extensions.marketplaceSourceTypeGithub', 'GitHub manifest');
    case 'cc_marketplace':
      return translate(t, 'enterprise.extensions.marketplaceSourceTypeCc', 'Extension directory');
    case 'codex_marketplace':
      return translate(t, 'enterprise.extensions.marketplaceSourceTypeCodex', 'Extension directory');
    default:
      return translate(t, 'enterprise.extensions.sourceTypeOther', 'External source');
  }
}

export function localizeExtensionStatus(status: string | null | undefined, t: TFunction | TranslateFn): string {
  switch (String(status || '').trim().toLowerCase()) {
    case 'enabled':
    case 'active':
      return translate(t, 'enterprise.extensions.statusLabels.enabled', 'Enabled');
    case 'disabled':
      return translate(t, 'enterprise.extensions.statusLabels.disabled', 'Disabled');
    case 'available':
      return translate(t, 'enterprise.extensions.statusLabels.available', 'Ready to submit');
    case 'review_required':
    case 'pending_review':
      return translate(t, 'enterprise.extensions.statusLabels.reviewRequired', 'Pending review');
    case 'approved':
      return translate(t, 'enterprise.extensions.statusLabels.approved', 'Approved');
    case 'rejected':
      return translate(t, 'enterprise.extensions.statusLabels.rejected', 'Rejected');
    case 'revoked':
      return translate(t, 'enterprise.extensions.statusLabels.revoked', 'Revoked');
    default:
      return translate(t, 'enterprise.extensions.statusLabels.other', 'Status updating');
  }
}

export function localizeSyncStatus(syncStatus: string | null | undefined, t: TFunction | TranslateFn): string {
  switch (String(syncStatus || '').trim().toLowerCase()) {
    case 'synced':
      return translate(t, 'enterprise.extensions.syncLabels.synced', 'Synced');
    case 'syncing':
      return translate(t, 'enterprise.extensions.syncLabels.syncing', 'Syncing');
    case 'failed':
    case 'error':
      return translate(t, 'enterprise.extensions.syncLabels.failed', 'Sync failed');
    case 'never_synced':
    case '':
      return translate(t, 'enterprise.extensions.syncLabels.neverSynced', 'Not synced yet');
    default:
      return translate(t, 'enterprise.extensions.syncLabels.other', 'Pending sync');
  }
}

export function localizeExtensionFormat(format: string | null | undefined, t: TFunction | TranslateFn): string {
  switch (String(format || '').trim().toLowerCase()) {
    case 'mcp_server':
    case 'mcp':
      return translate(t, 'enterprise.extensions.formatLabels.mcpServer', 'Service connection');
    case 'skill':
    case 'platform_skill':
    case 'clawhub_skill':
      return translate(t, 'enterprise.extensions.formatLabels.skill', 'Skill');
    case 'hook':
      return translate(t, 'enterprise.extensions.formatLabels.hook', 'Automatic check');
    case 'plugin':
    case 'pack':
    case 'extension_pack':
      return translate(t, 'enterprise.extensions.formatLabels.pack', 'Extension bundle');
    case 'subagent':
      return translate(t, 'enterprise.extensions.formatLabels.subagent', 'Helper');
    default:
      return translate(t, 'enterprise.extensions.formatLabels.other', 'External capability');
  }
}

export function localizeExtensionPolicy(policy: string | null | undefined, t: TFunction | TranslateFn): string {
  switch (String(policy || '').trim().toLowerCase()) {
    case 'allow':
    case 'allowed':
    case 'auto_allow':
      return translate(t, 'enterprise.extensions.policyLabels.allow', 'Allowed');
    case 'approval_required':
    case 'require_approval':
    case 'review_required':
      return translate(t, 'enterprise.extensions.policyLabels.requireApproval', 'Requires approval');
    case 'deny':
    case 'denied':
    case 'blocked':
      return translate(t, 'enterprise.extensions.policyLabels.deny', 'Blocked');
    default:
      return translate(t, 'enterprise.extensions.policyLabels.other', 'Company policy');
  }
}

export function localizeMcpServerStatus(status: string | null | undefined, t: TFunction | TranslateFn): string {
  switch (String(status || '').trim().toLowerCase()) {
    case 'connected':
      return translate(t, 'agent.extensions.status.connected', 'Connected');
    case 'pending_review':
      return translate(t, 'agent.extensions.status.pending_review', 'Pending review');
    case 'needs_auth':
      return translate(t, 'agent.extensions.status.needs_auth', 'Needs sign-in');
    case 'expired':
      return translate(t, 'agent.extensions.status.expired', 'Sign-in expired');
    case 'failed':
    case 'error':
      return translate(t, 'agent.extensions.status.failed', 'Connection failed');
    case 'disabled':
      return translate(t, 'agent.extensions.status.disabled', 'Disabled');
    case 'available':
      return translate(t, 'agent.extensions.status.available', 'Available');
    default:
      return translate(t, 'enterprise.extensions.statusLabels.other', 'Status updating');
  }
}

export function localizeMcpAuthStatus(authStatus: string | null | undefined, t: TFunction | TranslateFn): string {
  switch (String(authStatus || '').trim().toLowerCase()) {
    case 'none':
    case '':
      return translate(t, 'enterprise.tools.authSummaryNone', 'No separate sign-in required');
    case 'connected':
    case 'configured':
    case 'valid':
    case 'authorized':
      return translate(t, 'enterprise.tools.authSummaryConnected', 'Signed in');
    case 'needs_auth':
    case 'required':
    case 'unauthenticated':
      return translate(t, 'enterprise.tools.authSummaryRequired', 'Sign-in required');
    case 'expired':
      return translate(t, 'enterprise.tools.authSummaryExpired', 'Sign-in expired');
    default:
      return translate(t, 'enterprise.tools.authSummaryOther', 'Sign-in managed by company');
  }
}
