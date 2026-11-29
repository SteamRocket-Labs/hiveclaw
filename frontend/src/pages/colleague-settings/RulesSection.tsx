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
    if (zone === 'full_authority') return t('v3Settings.colleague.rules.zoneDirect', '直接做');
    if (zone === 'never_do') return t('v3Settings.colleague.rules.zoneNever', '从不执行');
    return t('v3Settings.colleague.rules.zoneAsk', '每次问你');
  };

  const guardDecisionLabel = (decision?: string) => {
    if (decision === 'deny') return t('v3Settings.colleague.rules.guardDecisionDeny', '自动检查 · 查到就拦下并说明');
    if (decision === 'require_approval') return t('v3Settings.colleague.rules.guardDecisionApproval', '自动检查 · 改成先问人');
    return t('v3Settings.colleague.rules.guardDecisionAllow', '自动检查 · 允许执行');
  };

  const handleDeleteMemory = async (memoryId: string) => {
    setDeletingMemoryId(memoryId);
    setFeedback(null);
    try {
      await memoryApi.deleteOwn(agent.id, memoryId);
      setFeedback({ kind: 'ok', text: t('v3Settings.colleague.rules.memoryDeleted', '已忘掉这一条，以后不再用。') });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: memoryQueryKey }),
        queryClient.invalidateQueries({ queryKey: ['knowledge-overview', agent.id] }),
      ]);
    } catch {
      setFeedback({ kind: 'error', text: t('v3Settings.colleague.rules.memoryDeleteFailed', '删除失败，请重试。') });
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
        text: err?.message || t('v3Settings.colleague.abilities.identitySaveFailed', '保存失败，请重试。'),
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
      setFeedback({ kind: 'ok', text: t('v3Settings.colleague.rules.accessSaved', '使用范围已更新。') });
    } catch (err: any) {
      setFeedback({
        kind: 'error',
        text: err?.message || t('v3Settings.colleague.rules.accessSaveFailed', '更新使用范围失败，请重试。'),
      });
    } finally {
      setSavingAccess(false);
    }
  };

  const actionRows: Array<{ id: OwnerActionId; title: string }> = [
    { id: 'tool.external_effect', title: t('v3Settings.colleague.rules.actionExternal', '对外发送与外部操作') },
    { id: 'tool.local_write', title: t('v3Settings.colleague.rules.actionLocalWrite', '改动工作区文件与内部状态') },
    { id: 'tool.local_read', title: t('v3Settings.colleague.rules.actionLocalRead', '读你给它的文件和内部资料') },
  ];

  const isCompanyShared = permissions?.scope_type === 'company';

  return (
    <>
      <div className="v3-pg-title">
        <h2>{t('v3Settings.colleague.rules.title', '规则')}</h2>
        <p>{t('v3Settings.colleague.rules.intro', '只有公司规定一定拦得住；记忆只是参考。')}</p>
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
          <h3>{t('v3Settings.colleague.rules.memoryTitle', '它记得什么')}</h3>
          {canManage && (
            <span className="v3-sec-actions">
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setExpandedPanel((cur) => (cur === 'memory-files' ? null : 'memory-files'))}
              >
                {expandedPanel === 'memory-files'
                  ? t('v3Settings.colleague.abilities.closePanel', '收起')
                  : t('v3Settings.colleague.rules.fullMemoryLink', '查看完整记忆文件')}
              </button>
            </span>
          )}
          <p>{t('v3Settings.colleague.rules.memoryDesc', '它自己记下来的，用来更好地跟你合作。不对就删掉，删掉后它不再用。')}</p>
        </div>

        <div className="v3-list">
          {memoriesQuery.isLoading ? (
            <p className="v3-li-empty">{t('common.loading', '加载中…')}</p>
          ) : memories.length === 0 ? (
            <p className="v3-li-empty">
              {t('v3Settings.colleague.rules.memoryEmpty', '还没有记下偏好或事实。在对话里说“记住…”就会出现在这里。')}
            </p>
          ) : (
            memories.map((entry) => (
              <div className="v3-li" key={entry.id}>
                <span className="v3-li-main">
                  <q>{entry.content}</q>
                  <span className="v3-meta">{t('v3Settings.colleague.rules.onlyYouCanSee', '只有你看得到')}</span>
                </span>
                <span className="v3-li-end">
                  <button
                    type="button"
                    className="ui-icon-btn"
                    aria-label={t('v3Settings.colleague.rules.deleteMemory', '删除')}
                    title={t('v3Settings.colleague.rules.deleteMemory', '删除')}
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
            <Suspense fallback={<p className="v3-meta">{t('common.loading', '加载中…')}</p>}>
              <AgentKnowledgeSection agentId={agent.id} canEdit={canManage} />
            </Suspense>
          </div>
        )}
      </section>

      {/* 你交代的规矩 */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.rules.yourRulesTitle', '你交代的规矩')}</h3>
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
                <span>{t('v3Settings.colleague.rules.editRules', '编辑规矩')}</span>
              </button>
            </span>
          )}
          <p>{t('v3Settings.colleague.rules.yourRulesDesc', '你明确写下的做法，它每次都照做。和“它记得什么”不同，这里只有负责人能写。')}</p>
        </div>
        <div className="v3-list">
          {ruleLines.length === 0 ? (
            <p className="v3-li-empty">{t('v3Settings.colleague.rules.noRules', '还没有写下专门的规矩。')}</p>
          ) : (
            ruleLines.map((line, index) => (
              <div className="v3-li" key={`${index}-${line.slice(0, 16)}`}>
                <span className="v3-li-main">
                  <q>{line}</q>
                  <span className="v3-meta">{t('v3Settings.colleague.rules.writtenByOwner', '负责人设定')}</span>
                </span>
              </div>
            ))
          )}
        </div>
      </section>

      {/* 什么时候问你 */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.rules.whenToAskTitle', '什么时候问你')}</h3>
          {canManage && (
            <span className="v3-sec-actions">
              {pendingApprovalCount > 0 && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setExpandedPanel((cur) => (cur === 'approvals' ? null : 'approvals'))}
                >
                  {t('v3Settings.colleague.rules.pendingApprovals', '待处理审批')} ({pendingApprovalCount})
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setExpandedPanel((cur) => (cur === 'action-policy' ? null : 'action-policy'))}
              >
                {expandedPanel === 'action-policy'
                  ? t('v3Settings.colleague.abilities.closePanel', '收起')
                  : t('v3Settings.colleague.rules.editAskPolicy', '调整边界')}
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
            <Suspense fallback={<p className="v3-meta">{t('common.loading', '加载中…')}</p>}>
              <AgentActionPolicyCard agentId={agent.id} canManage={canManage} />
            </Suspense>
          </div>
        )}

        {expandedPanel === 'approvals' && canManage && (
          <div className="v3-embedded-panel">
            <Suspense fallback={<p className="v3-meta">{t('common.loading', '加载中…')}</p>}>
              <AgentApprovalsSection agentId={agent.id} />
            </Suspense>
          </div>
        )}
      </section>

      {/* 公司规定（只读） */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.rules.companyRulesTitle', '公司规定')}</h3>
          <p>{t('v3Settings.colleague.rules.companyRulesDesc', '管理员在公司后台“规则”里设的，任何人在对话里都绕不过。')}</p>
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
                  <span>{t('v3Settings.colleague.rules.companyLock', '公司')}</span>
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
                <b>{t('v3Settings.colleague.rules.companyGuardActive', '公司自动检查与安全规则')}</b>
                <span>{t('v3Settings.colleague.rules.companyGuardActiveDesc', '由管理员在公司后台统一维护，对话中自动生效。')}</span>
              </span>
              <span className="v3-li-end">
                <span className="v3-lock">
                  <SettingsIcon name="lock" />
                  <span>{t('v3Settings.colleague.rules.companyLock', '公司')}</span>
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
                    defaultValue: '每月用量上限 {{cap}}',
                    cap: formatTokens(agent.max_tokens_per_month),
                  })}
                </b>
                <span>{t('v3Settings.colleague.rules.monthlyCapDesc', '到上限就停下，并告诉你')}</span>
              </span>
              <span className="v3-li-end">
                <span className="v3-lock">
                  <SettingsIcon name="lock" />
                  <span>{t('v3Settings.colleague.rules.companyLock', '公司')}</span>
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
                    defaultValue: '每日用量上限 {{cap}}',
                    cap: formatTokens(agent.max_tokens_per_day),
                  })}
                </b>
                <span>{t('v3Settings.colleague.rules.dailyCapDesc', '到上限就停下，并告诉你')}</span>
              </span>
              <span className="v3-li-end">
                <span className="v3-lock">
                  <SettingsIcon name="lock" />
                  <span>{t('v3Settings.colleague.rules.companyLock', '公司')}</span>
                </span>
              </span>
            </div>
          ) : null}
        </div>
      </section>

      {/* 谁能用 */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.rules.whoCanUseTitle', '谁能用')}</h3>
        </div>
        <div className="v3-list">
          <div className="v3-li">
            <span className="v3-li-ic" aria-hidden="true">
              <SettingsIcon name="users" />
            </span>
            <span className="v3-li-main">
              <b>
                {isCompanyShared
                  ? t('v3Settings.colleague.visibilityCompany', '全公司都能用')
                  : t('v3Settings.colleague.visibilityOnlyYou', '只有你能用')}
              </b>
              <span>
                {canManagePermissions
                  ? t(
                      'v3Settings.colleague.rules.whoCanUseDesc',
                      '你建的同事默认只给你用。给团队或全公司用需要管理员权限或批准；别人用的时候用的是他自己的身份。',
                    )
                  : t('v3Settings.colleague.rules.accessAdminHint', '如需开放给更多人使用，请联系管理员在公司后台调整。')}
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
                  {t('v3Settings.colleague.rules.manageAccess', '更改使用范围')}
                </button>
              </span>
            )}
          </div>
        </div>
      </section>

      <p className="v3-meta">
        {t('v3Settings.colleague.rules.footerNoDelete', '同事不能删除，只能由管理员停用和恢复；它做过的事和文件都留着。')}
      </p>

      {/* Edit rules modal */}
      <Modal
        open={showRulesModal}
        onClose={() => !savingRules && setShowRulesModal(false)}
        title={t('v3Settings.colleague.rules.yourRulesTitle', '你交代的规矩')}
        ariaLabel={t('v3Settings.colleague.rules.yourRulesTitle', '你交代的规矩')}
      >
        <form
          className="v3-modal-stack"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSaveRules();
          }}
        >
          <p>{t('v3Settings.colleague.rules.yourRulesDesc', '你明确写下的做法，它每次都照做。和“它记得什么”不同，这里只有负责人能写。')}</p>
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
              {t('common.cancel', '取消')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={savingRules}>
              {savingRules
                ? t('v3Settings.colleague.abilities.saving', '保存中…')
                : t('v3Settings.colleague.abilities.save', '保存')}
            </button>
          </div>
        </form>
      </Modal>

      {/* Access scope modal (real agentApi.updatePermissions) */}
      <Modal
        open={showAccessModal}
        onClose={() => !savingAccess && setShowAccessModal(false)}
        title={t('v3Settings.colleague.rules.accessModalTitle', '谁能用这位同事')}
        ariaLabel={t('v3Settings.colleague.rules.accessModalTitle', '谁能用这位同事')}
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
              defaultValue: '更改范围后，允许范围内的人能在“新同事”里找到{{name}}。每个人用的都是自己的身份和账号，你的账号不会被别人用。',
              name: agent.name,
            })}
          </p>
          <div className="v3-opts" role="radiogroup" aria-label={t('v3Settings.colleague.rules.whoCanUseTitle', '谁能用')}>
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
                <b>{t('v3Settings.colleague.rules.accessPrivateTitle', '只有你能用')}</b>
                {t('v3Settings.colleague.rules.accessPrivateDesc', '只有你和管理员能管理这位同事。')}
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
                <b>{t('v3Settings.colleague.rules.accessCompanyTitle', '全公司都能用')}</b>
                {t('v3Settings.colleague.rules.accessCompanyDesc', '全公司成员都能使用；只有负责人和管理员能改设置。')}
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
              {t('common.cancel', '取消')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={savingAccess}>
              {savingAccess
                ? t('v3Settings.colleague.abilities.saving', '保存中…')
                : t('v3Settings.colleague.abilities.save', '保存')}
            </button>
          </div>
        </form>
      </Modal>
    </>
  );
}
