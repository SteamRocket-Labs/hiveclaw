import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { agentApi } from '../../api/domains/agents';
import { knowledgeApi, type PersonalKnowledgeGrantSummary } from '../../api/domains/knowledge';
import { plazaApi } from '../../api/domains/plaza';
import { useAuthStore } from '../../stores';
import { assistantNameForDisplay, useAssistantTenant } from '../assistant/assistantScope';
import { SettingsIcon } from './settingsIcons';

function formatGrantDate(value?: string | null): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  const month = String(parsed.getMonth() + 1).padStart(2, '0');
  const day = String(parsed.getDate()).padStart(2, '0');
  return `${month}-${day}`;
}

export default function AlwaysAllowSection() {
  const { t } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const tenant = useAssistantTenant(user?.tenant_id || null);
  const queryClient = useQueryClient();
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const grantsQuery = useQuery({
    queryKey: ['my-standing-grants', user?.id],
    queryFn: () => knowledgeApi.myPersonalGrants(),
    enabled: Boolean(user?.id),
  });

  const activeGrants = useMemo(
    () => (grantsQuery.data?.grants ?? []).filter((grant) => grant.active && !grant.revoked_at),
    [grantsQuery.data],
  );

  const hasOtherUserGrant = useMemo(
    () => activeGrants.some((grant) => grant.grantee_type === 'user' && grant.grantee_id !== user?.id),
    [activeGrants, user?.id],
  );

  const agentsQuery = useQuery({
    queryKey: ['agents'],
    queryFn: () => agentApi.list(),
    enabled: Boolean(user?.id),
    staleTime: 60_000,
  });

  const orgUsersQuery = useQuery({
    queryKey: ['org-users', tenant],
    queryFn: () => plazaApi.listUsers(tenant || undefined),
    enabled: Boolean(user?.id && hasOtherUserGrant),
    staleTime: 60_000,
    retry: false,
  });

  const agentNameById = useMemo(() => {
    const map = new Map<string, string>();
    const assistantLabel = t('assistant.title', 'My Assistant');
    for (const agent of agentsQuery.data ?? []) {
      map.set(agent.id, assistantNameForDisplay(agent.name, assistantLabel));
    }
    return map;
  }, [agentsQuery.data, t]);

  const userNameById = useMemo(() => {
    const map = new Map<string, string>();
    if (user?.id) {
      const ownName = (user.display_name || user.username || '').trim();
      if (ownName) map.set(user.id, ownName);
    }
    const rawUsers = Array.isArray(orgUsersQuery.data) ? orgUsersQuery.data : [];
    for (const item of rawUsers as Array<{ id?: string; display_name?: string; username?: string }>) {
      if (!item?.id) continue;
      const name = (item.display_name || item.username || '').trim();
      if (name) map.set(String(item.id), name);
    }
    return map;
  }, [orgUsersQuery.data, user?.display_name, user?.id, user?.username]);

  const grantTitle = (grant: PersonalKnowledgeGrantSummary): string => {
    if (grant.permission === 'read') return t('v3Settings.alwaysAllow.permRead', 'Read your materials');
    if (grant.permission === 'search') return t('v3Settings.alwaysAllow.permSearch', 'Search your materials');
    if (grant.permission === 'manage') return t('v3Settings.alwaysAllow.permManage', 'Manage your materials');
    return t('v3Settings.alwaysAllow.permGeneric', 'Access your materials');
  };

  const handleRevoke = async (grantId: string) => {
    setRevokingId(grantId);
    setFeedback(null);
    try {
      await knowledgeApi.myPersonalDeleteGrant(grantId);
      setFeedback({ kind: 'ok', text: t('v3Settings.alwaysAllow.revoked', 'Permission revoked. You will be asked again next time.') });
      await queryClient.invalidateQueries({ queryKey: ['my-standing-grants', user?.id] });
    } catch {
      setFeedback({ kind: 'error', text: t('v3Settings.alwaysAllow.revokeFailed', 'Could not revoke permission. Please try again.') });
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <>
      <div className="v3-pg-title">
        <h2>{t('v3Settings.alwaysAllow.title', 'Always allow')}</h2>
        <p>
          {t('v3Settings.alwaysAllow.intro', 'Long-term access permissions you granted on the Library page are listed here. Revoke any item to remove access. Company rules still apply.')}
        </p>
      </div>

      {feedback && (
        <div className={`v3-banner ${feedback.kind === 'error' ? 'error' : 'ok'}`} role={feedback.kind === 'error' ? 'alert' : 'status'}>
          {feedback.text}
        </div>
      )}

      {grantsQuery.isError && (
        <div className="v3-banner error" role="alert">
          {t('v3Settings.alwaysAllow.loadFailed', 'Could not load standing permissions. Please try again.')}
        </div>
      )}

      {grantsQuery.isLoading ? (
        <p className="v3-meta">{t('common.loading', 'Loading...')}</p>
      ) : activeGrants.length === 0 ? (
        <div className="v3-list">
          <p className="v3-li-empty">
            {t('v3Settings.alwaysAllow.empty', 'No standing permissions yet. Grants you approve for future use will appear here.')}
          </p>
        </div>
      ) : (
        <div className="v3-list">
          {activeGrants.map((grant) => {
            const metadataName =
              typeof grant.metadata?.grantee_name === 'string' && grant.metadata.grantee_name.trim()
                ? grant.metadata.grantee_name.trim()
                : null;
            const targetName =
              grant.grantee_type === 'agent'
                ? agentNameById.get(grant.grantee_id) || metadataName || null
                : userNameById.get(grant.grantee_id) || metadataName || null;
            const dateText = formatGrantDate(grant.created_at);
            const subParts = [
              targetName,
              dateText ? t('v3Settings.alwaysAllow.since', { defaultValue: 'Since {{date}}', date: dateText }) : null,
            ].filter(Boolean) as string[];
            return (
              <div className="v3-li" key={grant.grant_id}>
                <span className="v3-li-ic" aria-hidden="true">
                  <SettingsIcon name="shield" />
                </span>
                <span className="v3-li-main">
                  <b>{grantTitle(grant)}</b>
                  {subParts.length > 0 && <span>{subParts.join(' · ')}</span>}
                </span>
                <span className="v3-li-end">
                  <button
                    type="button"
                    className="btn btn-sm btn-secondary"
                    disabled={revokingId === grant.grant_id}
                    onClick={() => void handleRevoke(grant.grant_id)}
                  >
                    {revokingId === grant.grant_id
                      ? t('v3Settings.alwaysAllow.revoking', 'Revoking…')
                      : t('v3Settings.alwaysAllow.revoke', 'Revoke')}
                  </button>
                </span>
              </div>
            );
          })}
        </div>
      )}

      <p className="v3-meta">
        {t('v3Settings.alwaysAllow.footerHint', 'Single-conversation permission levels live in the composer \'+\' menu and expire when the conversation ends.')}
      </p>
    </>
  );
}
