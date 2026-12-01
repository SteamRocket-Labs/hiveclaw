import type { UserOffboardingPreview } from '../api/domains/users';

type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string;

/** One sentence for what an offboarding revokes, in the words an admin uses: what will be taken back, and what there
 * is none of. Replaces the five-count line 「2 直接权限 · 0 知识授权 · 0 登录会话 · 0 身份绑定 · 0 在途任务与待审批」. */
export function offboardingRevocationSummary(
  revocations: UserOffboardingPreview['revocations'], t: Translate, language?: string,
): string {
  const rows = [
    { count: revocations.agent_permissions + revocations.resource_permissions,
      noun: t('userManagement.directPermissions', 'direct permissions'),
      phrase: (count: number) => t('userManagement.revokeCount.directPermissions', '{{count}} direct permission(s)', { count }) },
    { count: revocations.knowledge_grants,
      noun: t('userManagement.knowledgeGrants', 'knowledge grants'),
      phrase: (count: number) => t('userManagement.revokeCount.knowledgeGrants', '{{count}} knowledge grant(s)', { count }) },
    { count: revocations.refresh_tokens,
      noun: t('userManagement.loginSessions', 'sign-in sessions'),
      phrase: (count: number) => t('userManagement.revokeCount.loginSessions', '{{count}} sign-in session(s)', { count }) },
    { count: revocations.external_principals + revocations.local_bridge_connections,
      noun: t('userManagement.identityBindings', 'identity bindings'),
      phrase: (count: number) => t('userManagement.revokeCount.identityBindings', '{{count}} identity binding(s)', { count }) },
    { count: revocations.runtime_tasks + revocations.pending_approvals,
      noun: t('userManagement.inFlightAuthority', 'unfinished work'),
      phrase: (count: number) => t('userManagement.revokeCount.inFlightAuthority', '{{count}} unfinished item(s)', { count }) },
  ];
  const list = (items: string[], type: 'conjunction' | 'disjunction') =>
    new Intl.ListFormat(language || 'en', { style: 'long', type }).format(items);
  const revoked = rows.filter((row) => row.count > 0).map((row) => row.phrase(row.count));
  const none = rows.filter((row) => row.count === 0).map((row) => row.noun);
  const revokedText = revoked.length ? list(revoked, 'conjunction') : '';
  const noneText = none.length ? list(none, 'disjunction') : '';
  if (revokedText && noneText) return t('userManagement.revokeSummary.both', 'Will revoke {{revoked}}; no {{none}}', { revoked: revokedText, none: noneText });
  if (revokedText) return t('userManagement.revokeSummary.revokedOnly', 'Will revoke {{revoked}}', { revoked: revokedText });
  return t('userManagement.revokeSummary.noneOnly', 'No {{none}}', { none: noneText });
}
