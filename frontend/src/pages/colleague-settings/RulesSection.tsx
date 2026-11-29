import { lazy, Suspense, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { agentApi, type AgentPermissions } from '../../api/domains/agents';
import { autonomyApi, type OwnerActionId, type OwnerActionZone } from '../../api/domains/autonomy';
import { governanceApi } from '../../api/domains/governance';
import { memoryApi } from '../../api/domains/memory';
import Modal from '../../components/ui/Modal';
import { useAuthStore } from '../../stores';
import type { Agent } from '../../types';
import { useAssistantTenant } from '../assistant/assistantScope';
import { SettingsIcon } from '../my-settings/settingsIcons';

const AgentActionPolicyCard = lazy(() => import('../agent-detail/AgentActionPolicyCard'));
const AgentApprovalsSection = lazy(() => import('../agent-detail/AgentApprovalsSection'));
const AgentKnowledgeSection = lazy(() => import('../agent-detail/AgentKnowledgeSection'));

function formatTokens(n: number): string {
  if (!n) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

interface RulesSectionProps {
  agent: Agent;
  permissions?: AgentPermissions;
  canManage: boolean;
  canManagePermissions: boolean;
}

export default function RulesSection({
  agent,
  permissions,
  canManage,
  canManagePermissions,
}: RulesSectionProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const user = useAuthStore((state) => state.user);
  const tenant = useAssistantTenant(user?.tenant_id || null);
  const isAdmin = user?.role === 'org_admin' || user?.role === 'platform_admin';

  const [deletingMemoryId, setDeletingMemoryId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [expandedPanel, setExpandedPanel] = useState<'action-policy' | 'approvals' | 'memory-files' | null>(null);

  const [showRulesModal, setShowRulesModal] = useState(false);
  const [rulesDraft, setRulesDraft] = useState(agent.role_description || '');
  const [savingRules, setSavingRules] = useState(false);

  const [showAccessModal, setShowAccessModal] = useState(false);
  const [accessDraft, setAccessDraft] = useState<'private' | 'company'>(
    permissions?.scope_type === 'company' ? 'company' : 'private',
  );
  const [savingAccess, setSavingAccess] = useState(false);

  const memoryQueryKey = ['my-bot-memory', user?.id, tenant, agent.id];
  const memoriesQuery = useQuery({
    queryKey: memoryQueryKey,
    queryFn: () => memoryApi.listOwn(agent.id),
    enabled: Boolean(user?.id && tenant && agent.id),
  });

  const actionPolicyQuery = useQuery({
    queryKey: ['owner-action-policy', agent.id],
    queryFn: () => autonomyApi.getActionPolicy(agent.id),
    enabled: Boolean(agent.id),
  });

  const guardPolicyQuery = useQuery({
    queryKey: ['guard-policy-readonly', tenant],
    queryFn: () => governanceApi.getGuardPolicy(),
    enabled: isAdmin && Boolean(tenant),
    retry: false,
  });

  const approvalsQuery = useQuery({
    queryKey: ['agent-approvals', agent.id],
    queryFn: () => agentApi.getApprovals(agent.id),
    enabled: Boolean(agent.id) && canManage,
  });

  const memories = memoriesQuery.data ?? [];
  const pendingApprovalCount = useMemo(
    () => (Array.isArray(approvalsQuery.data) ? approvalsQuery.data.filter((item: any) => item?.status === 'pending').length : 0),
    [approvalsQuery.data],
  );

  const ruleLines = useMemo(() => {
    const raw = (agent.role_description || '').trim();
    if (!raw) return [];
    return raw
      .split(/\n+/)
      .map((line) => line.replace(/^[-*•\d.\s]+/, '').trim())
      .filter(Boolean);
  }, [agent.role_description]);

  const guardRules = useMemo(() => {
    if (!guardPolicyQuery.data) return [];
    const zoneRules = guardPolicyQuery.data.zone_guard?.tool_rules ?? [];
    const egressRules = guardPolicyQuery.data.egress_guard?.tool_rules ?? [];
    return [...egressRules, ...zoneRules].filter((rule) => rule && (rule.reason || rule.rule_id || rule.tools?.length));
  }, [guardPolicyQuery.data]);

  const zoneLabel = (zone?: OwnerActionZone) => {
    if (zone === 'full_authority') return t('v3Settings.colleague.rules.zoneDirect', 'Do directly');
    if (zone === 'never_do') return t('v3Settings.colleague.rules.zoneNever', 'Never do');
    return t('v3Settings.colleague.rules.zoneAsk', 'Ask every time');
  };

  const guardDecisionLabel = (decision?: string) => {
    if (decision === 'deny') return t('v3Settings.colleague.rules.guardDecisionDeny', 'Automatic check · Blocks and explains');
    if (decision === 'require_approval') return t('v3Settings.colleague.rules.guardDecisionApproval', 'Automatic check · Requires confirmation');
    return t('v3Settings.colleague.rules.guardDecisionAllow', 'Automatic check · Allowed');
  };

  const handleDeleteMemory = async (memoryId: string) => {
    setDeletingMemoryId(memoryId);
    setFeedback(null);
    try {
      await memoryApi.deleteOwn(agent.id, memoryId);
      setFeedback({ kind: 'ok', text: t('v3Settings.colleague.rules.memoryDeleted', 'Memory forgotten and no longer used.') });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: memoryQueryKey }),
        queryClient.invalidateQueries({ queryKey: ['knowledge-overview', agent.id] }),
      ]);
    } catch {
      setFeedback({ kind: 'error', text: t('v3Settings.colleague.rules.memoryDeleteFailed', 'Could not delete memory. Please try again.') });
    } finally {
      setDeletingMemoryId(null);
    }
  };

  const handleSaveRules = async () => {
    if (!canManage || savingRules) return;
    setSavingRules(true);
    setFeedback(null);
    try {
      await agentApi.update(agent.id, {
        role_description: rulesDraft,
        ...(agent.role_revision ? { expected_role_revision: agent.role_revision } : {}),
      });
      await queryClient.invalidateQueries({ queryKey: ['agent', agent.id] });
      setShowRulesModal(false);
    } catch (err: any) {
      setFeedback({
        kind: 'error',
        text: err?.message || t('v3Settings.colleague.abilities.identitySaveFailed', 'Could not save identity. Please try again.'),
      });
    } finally {
      setSavingRules(false);
    }
  };

  const handleSaveAccess = async () => {
    if (!canManagePermissions || savingAccess) return;
    setSavingAccess(true);
    setFeedback(null);
    try {
      await agentApi.updatePermissions(
        agent.id,
        accessDraft === 'company'
          ? { scope_type: 'company', scope_ids: [], access_level: 'use' }
          : { scope_type: 'user', scope_ids: [], access_level: 'manage' },
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['agent-permissions', agent.id] }),
        queryClient.invalidateQueries({ queryKey: ['agent', agent.id] }),
        queryClient.invalidateQueries({ queryKey: ['agents'] }),
      ]);
      setShowAccessModal(false);
      setFeedback({ kind: 'ok', text: t('v3Settings.colleague.rules.accessSaved', 'Access scope updated.') });
    } catch (err: any) {
      setFeedback({
        kind: 'error',
        text: err?.message || t('v3Settings.colleague.rules.accessSaveFailed', 'Could not update access scope. Please try again.'),
      });
    } finally {
      setSavingAccess(false);
    }
  };

  const actionRows: Array<{ id: OwnerActionId; title: string }> = [
    { id: 'tool.external_effect', title: t('v3Settings.colleague.rules.actionExternal', 'External messages and actions') },
    { id: 'tool.local_write', title: t('v3Settings.colleague.rules.actionLocalWrite', 'Editing workspace files and state') },
    { id: 'tool.local_read', title: t('v3Settings.colleague.rules.actionLocalRead', 'Reading files and internal info') },
  ];

  const isCompanyShared = permissions?.scope_type === 'company';

  return (
    <>
      <div className="v3-pg-title">
        <h2>{t('v3Settings.colleague.rules.title', 'Rules')}</h2>
        <p>{t('v3Settings.colleague.rules.intro', 'Only company rules are hard boundaries; memory is just reference.')}</p>
      </div>

      {feedback && (
        <div
          className={`v3-banner ${feedback.kind === 'error' ? 'error' : 'ok'}`}
          role={feedback.kind === 'error' ? 'alert' : 'status'}
        >
          {feedback.text}
        </div>
      )}

      {/* 它记得什么 */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.rules.memoryTitle', 'What it remembers')}</h3>
          {canManage && (
            <span className="v3-sec-actions">
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setExpandedPanel((cur) => (cur === 'memory-files' ? null : 'memory-files'))}
              >
                {expandedPanel === 'memory-files'
                  ? t('v3Settings.colleague.abilities.closePanel', 'Close')
                  : t('v3Settings.colleague.rules.fullMemoryLink', 'Browse full memory files')}
              </button>
            </span>
          )}
          <p>{t('v3Settings.colleague.rules.memoryDesc', 'Preferences and facts it noted for working with you. Delete any item you do not want kept.')}</p>
        </div>

        <div className="v3-list">
          {memoriesQuery.isLoading ? (
            <p className="v3-li-empty">{t('common.loading', 'Loading...')}</p>
          ) : memories.length === 0 ? (
            <p className="v3-li-empty">
              {t('v3Settings.colleague.rules.memoryEmpty', 'Nothing remembered yet. Tell it to remember something in chat.')}
            </p>
          ) : (
            memories.map((entry) => (
              <div className="v3-li" key={entry.id}>
                <span className="v3-li-main">
                  <q>{entry.content}</q>
                  <span className="v3-meta">{t('v3Settings.colleague.rules.onlyYouCanSee', 'Only you can see')}</span>
                </span>
                <span className="v3-li-end">
                  <button
                    type="button"
                    className="ui-icon-btn"
                    aria-label={t('v3Settings.colleague.rules.deleteMemory', 'Delete')}
                    title={t('v3Settings.colleague.rules.deleteMemory', 'Delete')}
                    disabled={deletingMemoryId === entry.id}
                    onClick={() => void handleDeleteMemory(entry.id)}
                  >
                    <SettingsIcon name="trash" />
                  </button>
                </span>
              </div>
            ))
          )}
        </div>

        {expandedPanel === 'memory-files' && canManage && (
          <div className="v3-embedded-panel">
            <Suspense fallback={<p className="v3-meta">{t('common.loading', 'Loading...')}</p>}>
              <AgentKnowledgeSection agentId={agent.id} canEdit={canManage} />
            </Suspense>
          </div>
        )}
      </section>

      {/* 你交代的规矩 */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.rules.yourRulesTitle', 'Rules you gave it')}</h3>
          {canManage && (
            <span className="v3-sec-actions">
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => {
                  setRulesDraft(agent.role_description || '');
                  setShowRulesModal(true);
                }}
              >
                <SettingsIcon name="plus" />
                <span>{t('v3Settings.colleague.rules.editRules', 'Edit rules')}</span>
              </button>
            </span>
          )}
          <p>{t('v3Settings.colleague.rules.yourRulesDesc', 'Standing instructions it follows every time. Only the owner can edit.')}</p>
        </div>
        <div className="v3-list">
          {ruleLines.length === 0 ? (
            <p className="v3-li-empty">{t('v3Settings.colleague.rules.noRules', 'No standing rules written yet.')}</p>
          ) : (
            ruleLines.map((line, index) => (
              <div className="v3-li" key={`${index}-${line.slice(0, 16)}`}>
                <span className="v3-li-main">
                  <q>{line}</q>
                  <span className="v3-meta">{t('v3Settings.colleague.rules.writtenByOwner', 'Set by owner')}</span>
                </span>
              </div>
            ))
          )}
        </div>
      </section>

      {/* 什么时候问你 */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.rules.whenToAskTitle', 'When it asks you')}</h3>
          {canManage && (
            <span className="v3-sec-actions">
              {pendingApprovalCount > 0 && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setExpandedPanel((cur) => (cur === 'approvals' ? null : 'approvals'))}
                >
                  {t('v3Settings.colleague.rules.pendingApprovals', 'Pending approvals')} ({pendingApprovalCount})
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setExpandedPanel((cur) => (cur === 'action-policy' ? null : 'action-policy'))}
              >
                {expandedPanel === 'action-policy'
                  ? t('v3Settings.colleague.abilities.closePanel', 'Close')
                  : t('v3Settings.colleague.rules.editAskPolicy', 'Adjust boundaries')}
              </button>
            </span>
          )}
        </div>
        <div className="v3-list">
          {actionRows.map((row) => (
            <div className="v3-li" key={row.id}>
              <span className="v3-li-main">
                <b>{row.title}</b>
              </span>
              <span className="v3-li-end">
                <span className="v3-pill line">{zoneLabel(actionPolicyQuery.data?.actions?.[row.id])}</span>
              </span>
            </div>
          ))}
        </div>

        {expandedPanel === 'action-policy' && canManage && (
          <div className="v3-embedded-panel">
            <Suspense fallback={<p className="v3-meta">{t('common.loading', 'Loading...')}</p>}>
              <AgentActionPolicyCard agentId={agent.id} canManage={canManage} />
            </Suspense>
          </div>
        )}

        {expandedPanel === 'approvals' && canManage && (
          <div className="v3-embedded-panel">
            <Suspense fallback={<p className="v3-meta">{t('common.loading', 'Loading...')}</p>}>
              <AgentApprovalsSection agentId={agent.id} />
            </Suspense>
          </div>
        )}
      </section>

      {/* 公司规定（只读） */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.rules.companyRulesTitle', 'Company rules')}</h3>
          <p>{t('v3Settings.colleague.rules.companyRulesDesc', 'Set by admins in Company Console › Rules. Cannot be bypassed in chat.')}</p>
        </div>
        <div className="v3-list">
          {guardRules.map((rule, idx) => (
            <div className="v3-li" key={rule.rule_id || `guard-${idx}`}>
              <span className="v3-li-ic" aria-hidden="true">
                <SettingsIcon name="shield" />
              </span>
              <span className="v3-li-main">
                <b>{rule.reason || rule.tools?.join(', ') || rule.rule_id}</b>
                <span>{guardDecisionLabel(rule.decision)}</span>
              </span>
              <span className="v3-li-end">
                <span className="v3-lock">
                  <SettingsIcon name="lock" />
                  <span>{t('v3Settings.colleague.rules.companyLock', 'Company')}</span>
                </span>
              </span>
            </div>
          ))}

          {guardRules.length === 0 && (
            <div className="v3-li">
              <span className="v3-li-ic" aria-hidden="true">
                <SettingsIcon name="shield" />
              </span>
              <span className="v3-li-main">
                <b>{t('v3Settings.colleague.rules.companyGuardActive', 'Company automatic checks & guard rules')}</b>
                <span>{t('v3Settings.colleague.rules.companyGuardActiveDesc', 'Maintained by admins in Company Console and enforced automatically.')}</span>
              </span>
              <span className="v3-li-end">
                <span className="v3-lock">
                  <SettingsIcon name="lock" />
                  <span>{t('v3Settings.colleague.rules.companyLock', 'Company')}</span>
                </span>
              </span>
            </div>
          )}

          {agent.max_tokens_per_month ? (
            <div className="v3-li">
              <span className="v3-li-ic" aria-hidden="true">
                <SettingsIcon name="chip" />
              </span>
              <span className="v3-li-main">
                <b>
                  {t('v3Settings.colleague.rules.monthlyCapTitle', {
                    defaultValue: 'Monthly usage cap {{cap}}',
                    cap: formatTokens(agent.max_tokens_per_month),
                  })}
                </b>
                <span>{t('v3Settings.colleague.rules.monthlyCapDesc', 'Stops when reached and notifies you')}</span>
              </span>
              <span className="v3-li-end">
                <span className="v3-lock">
                  <SettingsIcon name="lock" />
                  <span>{t('v3Settings.colleague.rules.companyLock', 'Company')}</span>
                </span>
              </span>
            </div>
          ) : null}

          {agent.max_tokens_per_day ? (
            <div className="v3-li">
              <span className="v3-li-ic" aria-hidden="true">
                <SettingsIcon name="chip" />
              </span>
              <span className="v3-li-main">
                <b>
                  {t('v3Settings.colleague.rules.dailyCapTitle', {
                    defaultValue: 'Daily usage cap {{cap}}',
                    cap: formatTokens(agent.max_tokens_per_day),
                  })}
                </b>
                <span>{t('v3Settings.colleague.rules.dailyCapDesc', 'Stops when reached and notifies you')}</span>
              </span>
              <span className="v3-li-end">
                <span className="v3-lock">
                  <SettingsIcon name="lock" />
                  <span>{t('v3Settings.colleague.rules.companyLock', 'Company')}</span>
                </span>
              </span>
            </div>
          ) : null}
        </div>
      </section>

      {/* 谁能用 */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.rules.whoCanUseTitle', 'Who can use it')}</h3>
        </div>
        <div className="v3-list">
          <div className="v3-li">
            <span className="v3-li-ic" aria-hidden="true">
              <SettingsIcon name="users" />
            </span>
            <span className="v3-li-main">
              <b>
                {isCompanyShared
                  ? t('v3Settings.colleague.visibilityCompany', 'Whole company')
                  : t('v3Settings.colleague.visibilityOnlyYou', 'Only you')}
              </b>
              <span>
                {canManagePermissions
                  ? t('v3Settings.colleague.rules.whoCanUseDesc', 'Colleagues you create are private by default. Sharing with more people requires admin permission; each person uses their own identity.')
                  : t('v3Settings.colleague.rules.accessAdminHint', 'Ask an admin to share this colleague with a wider group.')}
              </span>
            </span>
            {canManagePermissions && (
              <span className="v3-li-end">
                <button
                  type="button"
                  className="btn btn-sm btn-secondary"
                  onClick={() => {
                    setAccessDraft(isCompanyShared ? 'company' : 'private');
                    setShowAccessModal(true);
                  }}
                >
                  {t('v3Settings.colleague.rules.manageAccess', 'Change access')}
                </button>
              </span>
            )}
          </div>
        </div>
      </section>

      <p className="v3-meta">
        {t('v3Settings.colleague.rules.footerNoDelete', 'Colleagues cannot be deleted, only deactivated and restored by admins; their work and files remain.')}
      </p>

      {/* Edit rules modal */}
      <Modal
        open={showRulesModal}
        onClose={() => !savingRules && setShowRulesModal(false)}
        title={t('v3Settings.colleague.rules.yourRulesTitle', 'Rules you gave it')}
        ariaLabel={t('v3Settings.colleague.rules.yourRulesTitle', 'Rules you gave it')}
      >
        <form
          className="v3-modal-stack"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSaveRules();
          }}
        >
          <p>{t('v3Settings.colleague.rules.yourRulesDesc', 'Standing instructions it follows every time. Only the owner can edit.')}</p>
          <textarea
            className="v3-field-input"
            rows={5}
            value={rulesDraft}
            disabled={savingRules}
            onChange={(event) => setRulesDraft(event.target.value)}
          />
          <div className="v3-modal-actions">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={savingRules}
              onClick={() => setShowRulesModal(false)}
            >
              {t('common.cancel', 'Cancel')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={savingRules}>
              {savingRules
                ? t('v3Settings.colleague.abilities.saving', 'Saving…')
                : t('v3Settings.colleague.abilities.save', 'Save')}
            </button>
          </div>
        </form>
      </Modal>

      {/* Access scope modal (real agentApi.updatePermissions) */}
      <Modal
        open={showAccessModal}
        onClose={() => !savingAccess && setShowAccessModal(false)}
        title={t('v3Settings.colleague.rules.accessModalTitle', 'Who can use this colleague')}
        ariaLabel={t('v3Settings.colleague.rules.accessModalTitle', 'Who can use this colleague')}
      >
        <form
          className="v3-modal-stack"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSaveAccess();
          }}
        >
          <p>
            {t('v3Settings.colleague.rules.accessModalDesc', {
              defaultValue: 'People in the selected scope can find {{name}} in New Colleague. Everyone uses their own identity and accounts.',
              name: agent.name,
            })}
          </p>
          <div className="v3-opts" role="radiogroup" aria-label={t('v3Settings.colleague.rules.whoCanUseTitle', 'Who can use it')}>
            <button
              type="button"
              role="radio"
              aria-checked={accessDraft === 'private'}
              className="v3-opt"
              disabled={savingAccess}
              onClick={() => setAccessDraft('private')}
            >
              <span className="v3-radio" aria-hidden="true" />
              <span>
                <b>{t('v3Settings.colleague.rules.accessPrivateTitle', 'Only you')}</b>
                {t('v3Settings.colleague.rules.accessPrivateDesc', 'Only you and admins can manage this colleague.')}
              </span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={accessDraft === 'company'}
              className="v3-opt"
              disabled={savingAccess}
              onClick={() => setAccessDraft('company')}
            >
              <span className="v3-radio" aria-hidden="true" />
              <span>
                <b>{t('v3Settings.colleague.rules.accessCompanyTitle', 'Whole company')}</b>
                {t('v3Settings.colleague.rules.accessCompanyDesc', 'Everyone in the company can use it; only owners and admins can change settings.')}
              </span>
            </button>
          </div>
          <div className="v3-modal-actions">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={savingAccess}
              onClick={() => setShowAccessModal(false)}
            >
              {t('common.cancel', 'Cancel')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={savingAccess}>
              {savingAccess
                ? t('v3Settings.colleague.abilities.saving', 'Saving…')
                : t('v3Settings.colleague.abilities.save', 'Save')}
            </button>
          </div>
        </form>
      </Modal>
    </>
  );
}
