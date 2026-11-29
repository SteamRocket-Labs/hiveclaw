import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { agentApi } from '../../api/domains/agents';
import type { EnterpriseStats } from '../../api/domains/enterprise';
import type { WorkspaceLlmModel } from './WorkspaceLlmSection';
import WorkspaceQuotasSection from './WorkspaceQuotasSection';
import WorkspaceRuntimeBudgetsSection from './WorkspaceRuntimeBudgetsSection';

interface WorkspaceModelsBudgetSectionProps {
  selectedTenantId: string;
  stats?: EnterpriseStats;
  models: WorkspaceLlmModel[];
  modelPool: ReactNode;
}

function formatCompactTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(value);
}

export default function WorkspaceModelsBudgetSection({
  selectedTenantId,
  stats,
  models,
  modelPool,
}: WorkspaceModelsBudgetSectionProps) {
  const { t } = useTranslation();
  const [openLimit, setOpenLimit] = useState<'runtime' | 'quotas' | null>(null);

  const { data: agents = [] } = useQuery({
    queryKey: ['agents', selectedTenantId, 'models-budget-stats'],
    queryFn: () => agentApi.list(selectedTenantId || undefined, { summary: true }),
    retry: false,
  });

  const enabledModelsCount = models.filter((m) => m.enabled).length;
  const monthTokens = typeof stats?.tokens_used_month === 'number'
    ? stats.tokens_used_month
    : agents.reduce((sum, item) => sum + (item.tokens_used_month || 0), 0);
  const todayTokens = typeof stats?.tokens_used_today === 'number'
    ? stats.tokens_used_today
    : agents.reduce((sum, item) => sum + (item.tokens_used_today || 0), 0);

  const topAgent = [...agents].sort(
    (a, b) => (b.tokens_used_month || 0) - (a.tokens_used_month || 0),
  )[0];

  return (
    <div className="v3a-sec" style={{ gap: 22 }}>
      <div className="v3a-pg-title">
        <h2>{t('v3Admin.models.title', 'Models & Budget')}</h2>
        <p>{t('v3Admin.models.subtitle', 'Which models are available, usage, and where limits stop work. Members only see the model name in chat.')}</p>
      </div>

      <div className="v3a-stats">
        <div className="v3a-stat">
          <span className="v3a-meta">{t('v3Admin.models.statMonthTokens', 'Tokens this month')}</span>
          <b>{formatCompactTokens(monthTokens)}</b>
          <span className="v3a-meta">
            {t('v3Admin.models.statTodayTokens', 'Today {{count}}', { count: formatCompactTokens(todayTokens) })}
          </span>
        </div>
        <div className="v3a-stat">
          <span className="v3a-meta">{t('v3Admin.models.statTopEmployee', 'Highest usage')}</span>
          <b>{topAgent ? topAgent.name : '—'}</b>
          <span className="v3a-meta">
            {topAgent ? formatCompactTokens(topAgent.tokens_used_month || 0) : '—'}
          </span>
        </div>
        <div className="v3a-stat">
          <span className="v3a-meta">{t('v3Admin.models.statActiveModels', 'Enabled models')}</span>
          <b>{t('v3Admin.models.statModelsCount', '{{enabled}} / {{total}}', { enabled: enabledModelsCount, total: models.length })}</b>
          <span className="v3a-meta">
            {models.find((m) => m.is_default)?.label || '—'}
          </span>
        </div>
      </div>

      <section className="v3a-sec">
        <div className="v3a-sec-head">
          <h3>{t('v3Admin.models.sectionModels', 'Models')}</h3>
        </div>
        {modelPool}
      </section>

      <section className="v3a-sec">
        <div className="v3a-sec-head">
          <h3>{t('v3Admin.models.sectionLimits', 'Limits')}</h3>
          <p>{t('v3Admin.models.sectionLimitsDesc', 'When a limit is reached, the digital employee pauses and notifies its owner.')}</p>
        </div>
        <div className="v3a-list">
          <div className="v3a-li">
            <div className="v3a-li-main">
              <b>{t('v3Admin.models.limitRuntimeTitle', 'Runtime protection policies')}</b>
              <span className="v3a-meta">{t('v3Admin.models.limitRuntimeSub', 'Company-wide interactive and scheduled runtime limits')}</span>
            </div>
            <div className="v3a-li-end">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setOpenLimit(openLimit === 'runtime' ? null : 'runtime')}
              >
                {openLimit === 'runtime'
                  ? t('v3Admin.models.collapse', 'Collapse')
                  : t('v3Admin.models.expand', 'Configure')}
              </button>
            </div>
          </div>

          <div className="v3a-li">
            <div className="v3a-li-main">
              <b>{t('v3Admin.models.limitQuotasTitle', 'Default employee token quotas & trigger caps')}</b>
              <span className="v3a-meta">{t('v3Admin.models.limitQuotasSub', 'Default daily/monthly limits and scheduled trigger rates')}</span>
            </div>
            <div className="v3a-li-end">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setOpenLimit(openLimit === 'quotas' ? null : 'quotas')}
              >
                {openLimit === 'quotas'
                  ? t('v3Admin.models.collapse', 'Collapse')
                  : t('v3Admin.models.expand', 'Configure')}
              </button>
            </div>
          </div>

          <div className="v3a-li">
            <div className="v3a-li-main">
              <b>{t('v3Admin.models.limitMemberTitle', 'Per member · monthly')}</b>
              <span className="v3a-meta">{t('v3Admin.models.limitMemberSub', 'Set individual member quotas under Members & Login')}</span>
            </div>
            <div className="v3a-li-end">
              <Link to="/enterprise/users" className="btn btn-ghost btn-sm">
                {t('v3Admin.models.manageMembers', 'Manage')}
              </Link>
            </div>
          </div>
        </div>

        {openLimit === 'runtime' && (
          <div className="card">
            <WorkspaceRuntimeBudgetsSection />
          </div>
        )}
        {openLimit === 'quotas' && (
          <div className="card">
            <WorkspaceQuotasSection />
          </div>
        )}
      </section>
    </div>
  );
}
