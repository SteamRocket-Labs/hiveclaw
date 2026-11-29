import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { agentApi } from '../../api/domains/agents';
import { knowledgeApi, type PersonalKnowledgeGrantSummary } from '../../api/domains/knowledge';
import { useAuthStore } from '../../stores';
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
  const queryClient = useQueryClient();
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const grantsQuery = useQuery({
    queryKey: ['my-standing-grants', user?.id],
    queryFn: () => knowledgeApi.myPersonalListGrants(),
    enabled: Boolean(user?.id),
  });

  const agentsQuery = useQuery({
    queryKey: ['agents'],
    queryFn: () => agentApi.list(),
    enabled: Boolean(user?.id),
    staleTime: 60_000,
  });

  const agentNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const agent of agentsQuery.data ?? []) {
      map.set(agent.id, agent.name);
    }
    return map;
  }, [agentsQuery.data]);

  const activeGrants = useMemo(
    () => (grantsQuery.data?.grants ?? []).filter((grant) => grant.active && !grant.revoked_at),
    [grantsQuery.data],
  );

  const grantTitle = (grant: PersonalKnowledgeGrantSummary): string => {
    if (grant.permission === 'read') return t('v3Settings.alwaysAllow.permRead', '读你的资料');
    if (grant.permission === 'search') return t('v3Settings.alwaysAllow.permSearch', '搜索你的资料');
    if (grant.permission === 'manage') return t('v3Settings.alwaysAllow.permManage', '管理你的资料');
    return t('v3Settings.alwaysAllow.permGeneric', '使用你的资料权限');
  };

  const handleRevoke = async (grantId: string) => {
    setRevokingId(grantId);
    setFeedback(null);
    try {
      await knowledgeApi.myPersonalDeleteGrant(grantId);
      setFeedback({ kind: 'ok', text: t('v3Settings.alwaysAllow.revoked', '已撤销授权，下次用到时会先问你。') });
      await queryClient.invalidateQueries({ queryKey: ['my-standing-grants', user?.id] });
    } catch {
      setFeedback({ kind: 'error', text: t('v3Settings.alwaysAllow.revokeFailed', '撤销失败，请稍后重试。') });
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <>
      <div className="v3-pg-title">
        <h2>{t('v3Settings.alwaysAllow.title', '以后都允许')}</h2>
        <p>
          {t(
            'v3Settings.alwaysAllow.intro',
            '你在确认卡上点过“以后不用问我”的，都在这里。撤销后，下次还会先问你。公司规定不受这里影响。',
          )}
        </p>
      </div>

      {feedback && (
        <div className={`v3-banner ${feedback.kind === 'error' ? 'error' : 'ok'}`} role={feedback.kind === 'error' ? 'alert' : 'status'}>
          {feedback.text}
        </div>
      )}

      {grantsQuery.isError && (
        <div className="v3-banner error" role="alert">
          {t('v3Settings.alwaysAllow.loadFailed', '暂时无法加载授权列表，请稍后重试。')}
        </div>
      )}

      {grantsQuery.isLoading ? (
        <p className="v3-meta">{t('common.loading', '加载中…')}</p>
      ) : activeGrants.length === 0 ? (
        <div className="v3-list">
          <p className="v3-li-empty">
            {t(
              'v3Settings.alwaysAllow.empty',
              '还没有“以后都允许”的长期授权。你在确认卡上选择长期允许，或授权同事查阅资料后，会出现在这里。',
            )}
          </p>
        </div>
      ) : (
        <div className="v3-list">
          {activeGrants.map((grant) => {
            const targetName =
              grant.grantee_type === 'agent'
                ? agentNameById.get(grant.grantee_id) || t('v3Settings.alwaysAllow.colleagueFallback', '同事')
                : grant.grantee_id;
            const dateText = formatGrantDate(grant.created_at);
            const sub = dateText
              ? `${targetName} · ${t('v3Settings.alwaysAllow.since', { defaultValue: '{{date}} 起', date: dateText })}`
              : targetName;
            return (
              <div className="v3-li" key={grant.grant_id}>
                <span className="v3-li-ic" aria-hidden="true">
                  <SettingsIcon name="shield" />
                </span>
                <span className="v3-li-main">
                  <b>{grantTitle(grant)}</b>
                  <span>{sub}</span>
                </span>
                <span className="v3-li-end">
                  <button
                    type="button"
                    className="btn btn-sm btn-secondary"
                    disabled={revokingId === grant.grant_id}
                    onClick={() => void handleRevoke(grant.grant_id)}
                  >
                    {revokingId === grant.grant_id
                      ? t('v3Settings.alwaysAllow.revoking', '撤销中…')
                      : t('v3Settings.alwaysAllow.revoke', '撤销')}
                  </button>
                </span>
              </div>
            );
          })}
        </div>
      )}

      <p className="v3-meta">
        {t(
          'v3Settings.alwaysAllow.footerHint',
          '只管某一段对话的放手程度，在输入框的“+”里调，对话结束就失效，不会出现在这里。',
        )}
      </p>
    </>
  );
}
