import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { IconAlertCircle, IconShieldCheck } from '@tabler/icons-react';

import { enterpriseApi, type AutomaticCheck } from '../../api/domains/enterprise';
import { showAppToast } from '../../components/AppDialogs';
import { Button } from '../../components/ui';
import WorkspaceApprovalsSection from './WorkspaceApprovalsSection';
import WorkspaceGuardPolicySection from './WorkspaceGuardPolicySection';
import WorkspaceMemorySection from './WorkspaceMemorySection';

interface WorkspaceRulesSectionProps {
  selectedTenantId: string;
}

function formatCheckTimestamp(value: string, locale?: string): string {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toLocaleString(locale);
}

export default function WorkspaceRulesSection({ selectedTenantId }: WorkspaceRulesSectionProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const locale = i18n?.resolvedLanguage || i18n?.language;

  const checksQueryKey = ['automatic-checks', selectedTenantId];
  const {
    data: automaticChecks = [],
    isLoading: checksLoading,
    isError: checksError,
    refetch: refetchChecks,
  } = useQuery({
    queryKey: checksQueryKey,
    queryFn: () => enterpriseApi.listAutomaticChecks(selectedTenantId || undefined),
    retry: false,
  });

  const onCheckUpdated = (updated: AutomaticCheck, successMessage: string) => {
    queryClient.setQueryData<AutomaticCheck[]>(checksQueryKey, (prev) =>
      Array.isArray(prev) ? prev.map((item) => (item.id === updated.id ? updated : item)) : [updated],
    );
    void queryClient.invalidateQueries({ queryKey: checksQueryKey });
    void queryClient.invalidateQueries({ queryKey: ['admin-pending-counts'] });
    showAppToast(successMessage, 'success');
  };

  const approveCheck = useMutation({
    mutationFn: (id: string) => enterpriseApi.approveAutomaticCheck(id, selectedTenantId || undefined),
    onSuccess: (updated) => onCheckUpdated(updated, t('v3Admin.rules.checkApprovedToast', 'Automatic check approved')),
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : t('v3Admin.rules.checkUpdateFailed', 'Failed to update automatic check');
      showAppToast(msg, 'error');
    },
  });

  const disableCheck = useMutation({
    mutationFn: (id: string) => enterpriseApi.disableAutomaticCheck(id, selectedTenantId || undefined),
    onSuccess: (updated) => onCheckUpdated(updated, t('v3Admin.rules.checkDisabledToast', 'Automatic check disabled')),
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : t('v3Admin.rules.checkUpdateFailed', 'Failed to update automatic check');
      showAppToast(msg, 'error');
    },
  });

  const busyCheckId = approveCheck.isPending
    ? approveCheck.variables
    : disableCheck.isPending
      ? disableCheck.variables
      : null;

  const renderStatus = (status: AutomaticCheck['status']) => {
    if (status === 'pending_approval') {
      return (
        <span className="ui-chip ui-chip-warning">
          {t('v3Admin.rules.checkStatusPending', 'Pending your approval')}
        </span>
      );
    }
    if (status === 'approved') {
      return (
        <span className="ui-chip ui-chip-success">
          {t('v3Admin.rules.checkStatusApproved', 'Active')}
        </span>
      );
    }
    return (
      <span className="v3a-pill-line">
        {t('v3Admin.rules.checkStatusDisabled', 'Disabled')}
      </span>
    );
  };

  return (
    <div className="v3a-sec" style={{ gap: 24 }}>
      <div className="v3a-pg-title">
        <h2>{t('v3Admin.rules.title', 'Rules')}</h2>
        <p>{t('v3Admin.rules.subtitle', 'What requires approval, what is never allowed, and what is never remembered. Nothing in chat can bypass rules set here.')}</p>
      </div>

      {/* 1. What requires approval */}
      <section className="v3a-sec">
        <div className="v3a-sec-head">
          <h3>{t('v3Admin.rules.sectionApproval', 'What requires approval')}</h3>
          <p>{t('v3Admin.rules.sectionApprovalDesc', 'Configure company-wide action guardrails and review pending approval requests.')}</p>
        </div>
        <div className="card">
          <WorkspaceGuardPolicySection />
        </div>
        <WorkspaceApprovalsSection selectedTenantId={selectedTenantId} />
      </section>

      {/* 2. Automatic checks */}
      <section className="v3a-sec" data-testid="workspace-rules-automatic-checks">
        <div className="v3a-sec-head">
          <h3>{t('v3Admin.rules.sectionChecks', 'Automatic checks')}</h3>
          <p>{t('v3Admin.rules.sectionChecksDesc', 'Automatic checks run before digital employees act and take effect once approved.')}</p>
        </div>

        {checksError ? (
          <div className="v3a-callout-row" role="alert">
            <span className="v3a-callout-icon"><IconAlertCircle size={17} stroke={1.75} /></span>
            <span className="v3a-callout-body">
              {t('v3Admin.rules.checksLoadFailed', 'Could not load automatic checks.')}
            </span>
            <Button variant="secondary" size="sm" onClick={() => void refetchChecks()}>
              {t('common.retry', 'Retry')}
            </Button>
          </div>
        ) : checksLoading ? (
          <div className="v3a-list">
            <div className="v3a-li-empty">{t('common.loading', 'Loading...')}</div>
          </div>
        ) : automaticChecks.length === 0 ? (
          <div className="v3a-list">
            <div className="v3a-li-empty">
              {t(
                'v3Admin.rules.checksEmpty',
                'Automatic checks bundled with imported extensions appear here and take effect after you approve them.',
              )}
            </div>
          </div>
        ) : (
          <div className="v3a-list">
            {automaticChecks.map((check) => {
              const formattedTime = formatCheckTimestamp(check.created_at, locale);
              const addedBy = check.created_by?.name || t('v3Admin.rules.checkUnknownCreator', 'Imported extension');
              const isBusy = busyCheckId === check.id;
              return (
                <div key={check.id} className="v3a-li top">
                  <span className="v3a-li-ic" aria-hidden="true">
                    <IconShieldCheck size={16} stroke={1.75} />
                  </span>
                  <div className="v3a-li-main">
                    <b>{check.name}</b>
                    {check.description && <span>{check.description}</span>}
                    <span className="v3a-meta">
                      {t('v3Admin.rules.checkAddedBy', 'Added by {{name}}', { name: addedBy })}
                      {formattedTime && (
                        <>
                          {' · '}
                          <time dateTime={check.created_at}>{formattedTime}</time>
                        </>
                      )}
                    </span>
                  </div>
                  <div className="v3a-li-end">
                    {renderStatus(check.status)}
                    {check.status === 'approved' ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => disableCheck.mutate(check.id)}
                      >
                        {t('v3Admin.rules.checkDisableBtn', 'Disable')}
                      </Button>
                    ) : (
                      <Button
                        variant={check.status === 'pending_approval' ? 'primary' : 'secondary'}
                        size="sm"
                        disabled={isBusy}
                        onClick={() => approveCheck.mutate(check.id)}
                      >
                        {t('v3Admin.rules.checkApproveBtn', 'Approve')}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 3. What to remember & never remember */}
      <section className="v3a-sec">
        <div className="v3a-sec-head">
          <h3>{t('v3Admin.rules.sectionMemory', 'What to remember & never remember')}</h3>
          <p>{t('v3Admin.rules.sectionMemoryDesc', 'Control how digital employees summarize conversations, extract facts, and compress context.')}</p>
        </div>

        <div className="card">
          <WorkspaceMemorySection selectedTenantId={selectedTenantId} />
        </div>
      </section>
    </div>
  );
}
