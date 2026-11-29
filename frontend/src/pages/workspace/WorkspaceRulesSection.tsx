import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { IconAlertCircle, IconLock, IconPlus, IconShieldCheck } from '@tabler/icons-react';

import { governanceApi } from '../../api/domains/governance';
import { Modal, Switch } from '../../components/ui';
import WorkspaceApprovalsSection from './WorkspaceApprovalsSection';
import WorkspaceGuardPolicySection, { readGuardrailControls, type GuardrailPosture } from './WorkspaceGuardPolicySection';
import WorkspaceMemorySection from './WorkspaceMemorySection';

interface WorkspaceRulesSectionProps {
  selectedTenantId: string;
}

export default function WorkspaceRulesSection({ selectedTenantId }: WorkspaceRulesSectionProps) {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const [showNewCheckModal, setShowNewCheckModal] = useState(searchParams.get('newCheck') === '1');

  const { data: guardPolicy } = useQuery({
    queryKey: ['guard-policy', selectedTenantId || 'current'],
    queryFn: governanceApi.getGuardPolicy,
    retry: false,
  });

  const guardControls = guardPolicy ? readGuardrailControls(guardPolicy) : null;

  const postureLabel = (posture: GuardrailPosture): string => {
    if (posture === 'deny') return t('v3Admin.rules.hookPostureDeny', 'Block with reason');
    if (posture === 'require_approval') return t('v3Admin.rules.hookPostureApproval', 'Ask a person first');
    return t('v3Admin.rules.hookPostureInherit', 'Follow normal permissions');
  };

  const closeNewCheckModal = () => {
    setShowNewCheckModal(false);
    if (searchParams.has('newCheck')) {
      const next = new URLSearchParams(searchParams);
      next.delete('newCheck');
      setSearchParams(next, { replace: true });
    }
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

      {/* 2. Automatic checks (hooks — read-only until tenant creation API exists) */}
      <section className="v3a-sec">
        <div className="v3a-sec-head">
          <h3>{t('v3Admin.rules.sectionHooks', 'Automatic checks')}</h3>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setShowNewCheckModal(true)}
          >
            <IconPlus size={14} stroke={2} />
            {t('v3Admin.rules.newHookBtn', 'New automatic check')}
          </button>
          <p>{t('v3Admin.rules.sectionHooksDesc', 'Automatic checks run before and after actions without relying on employee judgment.')}</p>
        </div>

        <div className="v3a-list">
          <div className="v3a-li">
            <span className="v3a-li-ic" aria-hidden="true"><IconShieldCheck size={16} stroke={1.75} /></span>
            <div className="v3a-li-main">
              <b>{t('v3Admin.rules.hookBuiltinCredentialTitle', 'Passwords, secrets, and sensitive credentials (PL4) are never sent or stored')}</b>
              <span className="v3a-meta">{t('v3Admin.rules.hookBuiltinCredentialSub', 'Before outbound actions & memory writes · Block with reason · Company-wide')}</span>
            </div>
            <div className="v3a-li-end">
              <span className="v3a-lock">
                <IconLock size={13} stroke={1.75} />
                {t('v3Admin.rules.hookBuiltinLock', 'Built-in')}
              </span>
              <Switch
                checked={true}
                disabled={true}
                onChange={() => {}}
                aria-label={t('v3Admin.rules.hookBuiltinCredentialTitle', 'Passwords, secrets, and sensitive credentials (PL4) are never sent or stored')}
              />
            </div>
          </div>

          {guardControls && (
            <>
              <div className="v3a-li">
                <span className="v3a-li-ic" aria-hidden="true"><IconShieldCheck size={16} stroke={1.75} /></span>
                <div className="v3a-li-main">
                  <b>{t('v3Admin.rules.hookGuardExternalTitle', 'Outbound action boundary check')}</b>
                  <span className="v3a-meta">{postureLabel(guardControls.externalActions)}</span>
                </div>
                <div className="v3a-li-end">
                  <Switch
                    checked={guardControls.externalActions !== 'inherit'}
                    disabled={true}
                    onChange={() => {}}
                    aria-label={t('v3Admin.rules.hookGuardExternalTitle', 'Outbound action boundary check')}
                  />
                </div>
              </div>

              <div className="v3a-li">
                <span className="v3a-li-ic" aria-hidden="true"><IconShieldCheck size={16} stroke={1.75} /></span>
                <div className="v3a-li-main">
                  <b>{t('v3Admin.rules.hookGuardAllTitle', 'Company-wide action backstop')}</b>
                  <span className="v3a-meta">{postureLabel(guardControls.allActions)}</span>
                </div>
                <div className="v3a-li-end">
                  <Switch
                    checked={guardControls.allActions !== 'inherit'}
                    disabled={true}
                    onChange={() => {}}
                    aria-label={t('v3Admin.rules.hookGuardAllTitle', 'Company-wide action backstop')}
                  />
                </div>
              </div>
            </>
          )}
        </div>

        <div className="v3a-callout-row">
          <span className="v3a-callout-icon"><IconAlertCircle size={17} stroke={1.75} /></span>
          <span className="v3a-callout-body">
            <b>{t('v3Admin.rules.hookUnavailableTitle', 'Creating custom automatic checks is not available yet')}</b>
            {' · '}
            {t('v3Admin.rules.hookUnavailableDesc', 'The backend currently enforces built-in security checks and company action guardrails, and does not yet expose a tenant API to create custom hooks or approve imported extension hooks.')}
          </span>
        </div>
      </section>

      {/* 3. What to remember & never remember */}
      <section className="v3a-sec">
        <div className="v3a-sec-head">
          <h3>{t('v3Admin.rules.sectionMemory', 'What to remember & never remember')}</h3>
          <p>{t('v3Admin.rules.sectionMemoryDesc', 'Control how digital employees summarize conversations, extract facts, and compress context.')}</p>
        </div>

        <div className="v3a-list">
          <div className="v3a-li">
            <div className="v3a-li-main">
              <b>{t('v3Admin.rules.memoryBuiltinTitle', 'Passwords, secrets, and highest-sensitivity items are never remembered')}</b>
              <span className="v3a-meta">{t('v3Admin.rules.memoryBuiltinSub', 'PL4 credentials are always rejected; PL3 and above are excluded from memory distillation')}</span>
            </div>
            <div className="v3a-li-end">
              <span className="v3a-lock">
                <IconLock size={13} stroke={1.75} />
                {t('v3Admin.rules.hookBuiltinLock', 'Built-in')}
              </span>
            </div>
          </div>
        </div>

        <div className="card">
          <WorkspaceMemorySection selectedTenantId={selectedTenantId} />
        </div>
      </section>

      <Modal
        open={showNewCheckModal}
        onClose={closeNewCheckModal}
        title={t('v3Admin.rules.hookModalTitle', 'New automatic check')}
        width={480}
        footer={(
          <button type="button" className="btn btn-primary btn-sm" onClick={closeNewCheckModal}>
            {t('v3Admin.rules.hookModalClose', 'Got it')}
          </button>
        )}
      >
        <div className="v3a-sec" style={{ gap: 12 }}>
          <div className="v3a-callout-row">
            <span className="v3a-callout-icon"><IconAlertCircle size={17} stroke={1.75} /></span>
            <span className="v3a-callout-body">
              <b>{t('v3Admin.rules.hookUnavailableTitle', 'Creating custom automatic checks is not available yet')}</b>
            </span>
          </div>
          <p style={{ margin: 0, fontSize: 'var(--fs-ui)', lineHeight: 1.7, color: 'var(--ink-2)' }}>
            {t('v3Admin.rules.hookUnavailableDesc', 'The backend currently enforces built-in security checks and company action guardrails, and does not yet expose a tenant API to create custom hooks or approve imported extension hooks.')}
          </p>
        </div>
      </Modal>
    </div>
  );
}
