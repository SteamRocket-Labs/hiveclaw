import { lazy, Suspense, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { agentApi, type AgentPermissions } from '../../api/domains/agents';
import { autonomyApi, type OwnerActionId, type OwnerActionZone } from '../../api/domains/autonomy';
import { memoryApi } from '../../api/domains/memory';
import Modal from '../../components/ui/Modal';
import { useAuthStore } from '../../stores';
import type { Agent } from '../../types';
import { useAssistantTenant, useSharedAssistantName } from '../assistant/assistantScope';
import { SettingsIcon } from '../my-settings/settingsIcons';

const AgentActionPolicyCard = lazy(() => import('../agent-detail/AgentActionPolicyCard'));
const AgentApprovalsSection = lazy(() => import('../agent-detail/AgentApprovalsSection'));
const AgentKnowledgeSection = lazy(() => import('../agent-detail/AgentKnowledgeSection'));

interface RulesSectionProps {
  agent: Agent;
  permissions?: AgentPermissions;
  permissionsStatus?: 'loading' | 'error' | 'ready';
  canManage: boolean;
  canManagePermissions: boolean;
}

export default function RulesSection({
  agent,
  permissions,
  permissionsStatus,
  canManage,
  canManagePermissions,
}: RulesSectionProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const user = useAuthStore((state) => state.user);
  const tenant = useAssistantTenant(user?.tenant_id || null);
  const assistantName = useSharedAssistantName(tenant);

  const [deletingMemoryId, setDeletingMemoryId] = useState<string | null>(null);
  const [confirmDeleteMemory, setConfirmDeleteMemory] = useState<{ id: string; content: string } | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [expandedPanel, setExpandedPanel] = useState<'action-policy' | 'approvals' | 'memory-files' | null>(null);

  const currentAccess: 'private' | 'users' | 'company' | 'unknown' = useMemo(() => {
    if (!permissions || permissions.scope_type === 'effective') return 'unknown';
    if (permissions.scope_type === 'company') return 'company';
    if (permissions.scope_type === 'user') {
      return (permissions.scope_ids?.length ?? 0) > 0 ? 'users' : 'private';
    }
    return 'unknown';
  }, [permissions]);

  const [showAccessModal, setShowAccessModal] = useState(false);
  const [accessDraft, setAccessDraft] = useState<'private' | 'users' | 'company'>('private');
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
    retry: false,
  });

  const companyRulesQuery = useQuery({
    queryKey: ['colleague-company-rules', agent.id],
    queryFn: () => agentApi.getCompanyRules(agent.id),
    enabled: Boolean(agent.id),
    retry: false,
  });

  const approvalsQuery = useQuery({
    queryKey: ['agent-approvals', user?.id, agent.id],
    queryFn: () => agentApi.getApprovals(agent.id),
    enabled: Boolean(agent.id && user?.id) && canManage,
  });

  const memories = memoriesQuery.data ?? [];
  // v3 w4: what this person can still decide, the rule the company console's number and page use: a pending row the server flags
  // `expired` (past its age cap or its deadline) stays in the list as history and is not counted, nor is one the server says only
  // someone else can decide (`can_decide: false`, a delegated manager).
  const pendingApprovalCount = useMemo(
    () => (Array.isArray(approvalsQuery.data)
      ? approvalsQuery.data.filter((item: any) => item?.status === 'pending' && !item?.expired && item?.can_decide !== false).length : 0),
    [approvalsQuery.data],
  );

  const companyRules = companyRulesQuery.data ?? [];

  const zoneLabel = (zone?: OwnerActionZone) => {
    if (zone === 'full_authority') return t('v3Settings.colleague.rules.zoneDirect', 'Do directly');
    if (zone === 'never_do') return t('v3Settings.colleague.rules.zoneNever', 'Never do');
    return t('v3Settings.colleague.rules.zoneAsk', 'Ask every time');
  };

  const handleDeleteMemory = async (memoryId: string) => {
    setDeletingMemoryId(memoryId);
    setFeedback(null);
    try {
      await memoryApi.deleteOwn(agent.id, memoryId);
      setConfirmDeleteMemory(null);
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

  const handleSaveAccess = async () => {
    if (!canManagePermissions || savingAccess || currentAccess === 'unknown') return;
    if (accessDraft === currentAccess || accessDraft === 'users') {
      setShowAccessModal(false);
      return;
    }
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

  const separator = i18n.language.startsWith('zh') ? '、' : ', ';
  const sharedNames = (permissions?.scope_names ?? []).map((item) => item.name).filter(Boolean);
  const scopeTitle = useMemo(() => {
    if (currentAccess === 'company') {
      return t('v3Settings.colleague.visibilityCompany', 'Whole company');
    }
    if (currentAccess === 'private') {
      return t('v3Settings.colleague.visibilityOnlyYou', 'Only you');
    }
    if (currentAccess === 'users') {
      return sharedNames.length > 0
        ? t('v3Settings.colleague.rules.visibilityUsersNamed', {
            defaultValue: 'Shared with {{names}}',
            names: sharedNames.join(separator),
          })
        : t('v3Settings.colleague.visibilitySpecificUsers', {
            defaultValue: 'Shared with {{count}} people',
            count: permissions?.scope_ids?.length ?? 0,
          });
    }
    return null;
  }, [currentAccess, permissions?.scope_ids?.length, separator, sharedNames, t]);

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
          <p>{t('v3Settings.colleague.rules.memoryDesc', 'Things you asked it to remember. Once deleted, it stops using them.')}</p>
        </div>

        <div className="v3-list">
          {memoriesQuery.isLoading ? (
            <p className="v3-li-empty">{t('common.loading', 'Loading...')}</p>
          ) : memories.length === 0 ? (
            <p className="v3-li-empty">
              {t('v3Settings.colleague.rules.memoryEmpty', 'Nothing you asked it to remember yet.')}
            </p>
          ) : (
            memories.map((entry) => (
              <div className="v3-li" key={entry.id}>
                <span className="v3-li-main">
                  <q>{entry.content}</q>
                </span>
                <span className="v3-li-end">
                  <button
                    type="button"
                    className="ui-icon-btn"
                    aria-label={t('v3Settings.colleague.rules.deleteMemory', 'Delete')}
                    title={t('v3Settings.colleague.rules.deleteMemory', 'Delete')}
                    disabled={deletingMemoryId === entry.id}
                    onClick={() => setConfirmDeleteMemory(entry)}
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
          {actionPolicyQuery.isError ? (
            <p className="v3-li-empty" role="alert">
              {t('v3Settings.colleague.rules.actionPolicyLoadFailed', 'Could not read these settings. Try again later.')}
            </p>
          ) : actionPolicyQuery.isLoading || !actionPolicyQuery.data ? (
            <p className="v3-li-empty" role="status">
              {t('common.loading', 'Loading...')}
            </p>
          ) : (
            actionRows.map((row) => (
              <div className="v3-li" key={row.id}>
                <span className="v3-li-main">
                  <b>{row.title}</b>
                </span>
                <span className="v3-li-end">
                  <span className="v3-pill line">{zoneLabel(actionPolicyQuery.data.actions?.[row.id])}</span>
                </span>
              </div>
            ))
          )}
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

      {/* 公司规定（只读）：每位能用这位同事的人都看得到 */}
      <section className="v3-sec" data-testid="colleague-company-rules">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.rules.companyRulesTitle', 'Company rules')}</h3>
          <p>{t('v3Settings.colleague.rules.companyRulesDesc', 'Set by admins in Company Console › Rules. Cannot be bypassed in chat.')}</p>
        </div>
        <div className="v3-list">
          {companyRulesQuery.isLoading ? (
            <p className="v3-li-empty">{t('common.loading', 'Loading...')}</p>
          ) : companyRulesQuery.isError ? (
            <p className="v3-li-empty" role="alert">
              {t('v3Settings.colleague.rules.companyRulesLoadFailed', 'Could not load company rules. Try again later.')}
            </p>
          ) : companyRules.length === 0 ? (
            <p className="v3-li-empty">
              {t('v3Settings.colleague.rules.companyRulesEmpty', 'No company rules apply to this colleague.')}
            </p>
          ) : (
            companyRules.map((rule, idx) => (
              <div className="v3-li" key={`${idx}-${rule.name}`}>
                <span className="v3-li-ic" aria-hidden="true">
                  <SettingsIcon name="shield" />
                </span>
                <span className="v3-li-main">
                  <b>{rule.name}</b>
                  <span>{rule.description}</span>
                </span>
                <span className="v3-li-end">
                  <span className="v3-lock">
                    <SettingsIcon name="lock" />
                    <span>{t('v3Settings.colleague.rules.companyLock', 'Company')}</span>
                  </span>
                </span>
              </div>
            ))
          )}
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
              {scopeTitle && <b>{scopeTitle}</b>}
              <span>
                {canManagePermissions
                  ? t('v3Settings.colleague.rules.whoCanUseDesc', 'Colleagues you create are private by default. Sharing with more people requires admin permission; each person uses their own identity.')
                  : t('v3Settings.colleague.rules.accessAdminHint', 'Ask an admin to share this colleague with a wider group.')}
              </span>
            </span>
            {canManagePermissions && (
              <span className="v3-li-end">
                {currentAccess === 'unknown' && permissionsStatus === 'error' && (
                  <span className="v3-meta" role="alert">
                    {t('v3Settings.colleague.rules.accessLoadFailed', 'Could not load. Try again later.')}
                  </span>
                )}
                {currentAccess === 'unknown' && (permissionsStatus === 'loading' || (!permissionsStatus && !permissions)) && (
                  <span className="v3-meta" role="status">
                    {t('v3Settings.colleague.rules.accessLoading', 'Loading…')}
                  </span>
                )}
                <button
                  type="button"
                  className="btn btn-sm btn-secondary"
                  disabled={currentAccess === 'unknown'}
                  onClick={() => {
                    if (currentAccess === 'unknown') return;
                    setAccessDraft(currentAccess);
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

      {/* Delete memory confirmation modal */}
      <Modal
        open={Boolean(confirmDeleteMemory)}
        onClose={() => !deletingMemoryId && setConfirmDeleteMemory(null)}
        title={t('v3Settings.colleague.rules.deleteMemoryConfirmTitle', 'Delete this memory?')}
        ariaLabel={t('v3Settings.colleague.rules.deleteMemoryConfirmTitle', 'Delete this memory?')}
      >
        {confirmDeleteMemory && (
          <div className="v3-modal-stack">
            <p>{t('v3Settings.colleague.rules.deleteMemoryConfirmDesc', 'Once deleted, this colleague will no longer use it.')}</p>
            <div className="v3-list">
              <div className="v3-li">
                <span className="v3-li-main">
                  <q>{confirmDeleteMemory.content}</q>
                </span>
              </div>
            </div>
            <div className="v3-modal-actions">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={Boolean(deletingMemoryId)}
                onClick={() => setConfirmDeleteMemory(null)}
              >
                {t('common.cancel', 'Cancel')}
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={Boolean(deletingMemoryId)}
                onClick={() => void handleDeleteMemory(confirmDeleteMemory.id)}
              >
                {deletingMemoryId
                  ? t('v3Settings.colleague.rules.deletingMemory', 'Deleting…')
                  : t('v3Settings.colleague.rules.deleteMemory', 'Delete')}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Access scope modal (real agentApi.updatePermissions) */}
      <Modal
        open={showAccessModal && currentAccess !== 'unknown'}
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
              name: assistantName(agent.name, agent.id, agent.creator_username ?? null),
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
            {currentAccess === 'users' && (
              <button
                type="button"
                role="radio"
                aria-checked={accessDraft === 'users'}
                className="v3-opt"
                disabled={savingAccess}
                onClick={() => setAccessDraft('users')}
              >
                <span className="v3-radio" aria-hidden="true" />
                <span>
                  <b>{t('v3Settings.colleague.rules.accessUsersTitle', 'Specific members')}</b>
                  {sharedNames.length > 0
                    ? sharedNames.join(separator)
                    : t('v3Settings.colleague.rules.accessUsersDesc', {
                        defaultValue: 'Currently shared with {{count}} members.',
                        count: permissions?.scope_ids?.length ?? 0,
                      })}
                </span>
              </button>
            )}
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
