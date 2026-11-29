import { lazy, Suspense, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { agentApi } from '../../api/domains/agents';
import { enterpriseApi } from '../../api/domains/enterprise';
import { extensionsApi, type AgentMcpServer } from '../../api/domains/extensions';
import { fileApi } from '../../api/domains/files';
import { subagentApi } from '../../api/domains/subagents';
import Avatar from '../../components/ui/Avatar';
import Modal from '../../components/ui/Modal';
import Switch from '../../components/ui/Switch';
import { useAuthStore } from '../../stores';
import type { Agent } from '../../types';
import { SettingsIcon } from '../my-settings/settingsIcons';

const AgentSkillsSection = lazy(() => import('../agent-detail/AgentSkillsSection'));
const ToolsManager = lazy(() => import('../agent-detail/ToolsManager'));
const ChannelConfig = lazy(() => import('../../components/ChannelConfig'));
const AgentSubagentsSection = lazy(() => import('../agent-detail/AgentSubagentsSection'));
const AgentWorkspaceSection = lazy(() => import('../agent-detail/AgentWorkspaceSection'));

function serviceMark(name: string): string {
  const trimmed = name.trim();
  return trimmed ? trimmed.slice(0, 1).toUpperCase() : '?';
}

interface AbilitiesSectionProps {
  agent: Agent;
  canManage: boolean;
}

export default function AbilitiesSection({ agent, canManage }: AbilitiesSectionProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const user = useAuthStore((state) => state.user);
  const isAdmin = user?.role === 'org_admin' || user?.role === 'platform_admin';

  const [showIdentityModal, setShowIdentityModal] = useState(false);
  const [nameDraft, setNameDraft] = useState(agent.name);
  const [roleDraft, setRoleDraft] = useState(agent.role_description || '');
  const [welcomeDraft, setWelcomeDraft] = useState((agent as any).welcome_message || '');
  const [savingIdentity, setSavingIdentity] = useState(false);
  const [identityFeedback, setIdentityFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const [showModelModal, setShowModelModal] = useState(false);
  const [modelDraft, setModelDraft] = useState(agent.primary_model_id || '');
  const [savingModel, setSavingModel] = useState(false);

  const [togglingServerId, setTogglingServerId] = useState<string | null>(null);
  const [expandedPanel, setExpandedPanel] = useState<'skills' | 'connections' | 'subagents' | 'workspace' | null>(null);

  const modelsQuery = useQuery({
    queryKey: ['enterprise-llm-models'],
    queryFn: () => enterpriseApi.getLlmModels(),
    staleTime: 60_000,
  });

  const extensionsQuery = useQuery({
    queryKey: ['agent-extensions', agent.id],
    queryFn: () => extensionsApi.getAgentExtensions(agent.id),
    enabled: Boolean(agent.id),
  });

  const subagentsQuery = useQuery({
    queryKey: ['agent-subagents', agent.id],
    queryFn: () => subagentApi.list(agent.id),
    enabled: Boolean(agent.id),
  });

  const workspaceQuery = useQuery({
    queryKey: ['agent-workspace-summary', agent.id],
    queryFn: () => fileApi.list(agent.id, 'workspace'),
    enabled: Boolean(agent.id),
  });

  const llmModels = modelsQuery.data ?? [];
  const currentModel = llmModels.find((m: any) => m.id === agent.primary_model_id);
  const modelLabel = currentModel?.label || currentModel?.model || t('v3Settings.colleague.abilities.modelUnset', '使用公司默认模型');
  const skills = extensionsQuery.data?.skills ?? [];
  const mcpServers = extensionsQuery.data?.mcp_servers ?? [];
  const subagents = subagentsQuery.data?.subagents ?? [];
  const workspaceItems = Array.isArray(workspaceQuery.data) ? workspaceQuery.data : [];

  const openIdentityModal = () => {
    setNameDraft(agent.name);
    setRoleDraft(agent.role_description || '');
    setWelcomeDraft((agent as any).welcome_message || '');
    setIdentityFeedback(null);
    setShowIdentityModal(true);
  };

  const handleSaveIdentity = async () => {
    if (!canManage || savingIdentity) return;
    setSavingIdentity(true);
    setIdentityFeedback(null);
    try {
      const payload: Record<string, unknown> = {
        name: nameDraft.trim() || agent.name,
        welcome_message: welcomeDraft,
      };
      if (roleDraft !== (agent.role_description || '')) {
        payload.role_description = roleDraft;
        if (agent.role_revision) {
          payload.expected_role_revision = agent.role_revision;
        }
      }
      await agentApi.update(agent.id, payload as any);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['agent', agent.id] }),
        queryClient.invalidateQueries({ queryKey: ['agents'] }),
      ]);
      setShowIdentityModal(false);
      setIdentityFeedback({ kind: 'ok', text: t('v3Settings.colleague.abilities.identitySaved', '已保存身份信息。') });
    } catch (err: any) {
      setIdentityFeedback({
        kind: 'error',
        text: err?.message || t('v3Settings.colleague.abilities.identitySaveFailed', '保存失败，请重试。'),
      });
    } finally {
      setSavingIdentity(false);
    }
  };

  const handleSaveModel = async () => {
    if (!isAdmin || !canManage || savingModel) return;
    setSavingModel(true);
    try {
      await agentApi.update(agent.id, { primary_model_id: modelDraft || undefined });
      await queryClient.invalidateQueries({ queryKey: ['agent', agent.id] });
      setShowModelModal(false);
    } finally {
      setSavingModel(false);
    }
  };

  const handleToggleServer = async (server: AgentMcpServer, nextEnabled: boolean) => {
    if (!canManage || togglingServerId) return;
    setTogglingServerId(server.id);
    try {
      await extensionsApi.setAgentMcpAssignment(agent.id, server.id, {
        enabled: nextEnabled,
        default_tool_mode: server.default_tool_mode,
        always_load: server.always_load,
      });
      await queryClient.invalidateQueries({ queryKey: ['agent-extensions', agent.id] });
    } finally {
      setTogglingServerId(null);
    }
  };

  const skillSourceLabel = (source?: string | null) => {
    const normalized = String(source || '').toLowerCase();
    if (normalized === 'internal' || normalized === 'system' || normalized === 'platform') {
      return t('agent.skills.sourceInternal', '公司技能');
    }
    if (normalized === 'workspace') {
      return t('agent.skills.sourceAgent', '工作区技能');
    }
    return source || t('agent.skills.sourceInternal', '公司技能');
  };

  const togglePanel = (panel: 'skills' | 'connections' | 'subagents' | 'workspace') => {
    setExpandedPanel((current) => (current === panel ? null : panel));
  };

  const welcomeMessage = (agent as any).welcome_message as string | undefined;

  return (
    <>
      <div className="v3-pg-title">
        <h2>{t('v3Settings.colleague.abilities.title', '它能用什么')}</h2>
        <p>{t('v3Settings.colleague.abilities.intro', '它的身份、模型、技能、连接，以及遇到不归它管的事交给谁。')}</p>
      </div>

      {identityFeedback && (
        <div
          className={`v3-banner ${identityFeedback.kind === 'error' ? 'error' : 'ok'}`}
          role={identityFeedback.kind === 'error' ? 'alert' : 'status'}
        >
          {identityFeedback.text}
        </div>
      )}

      {/* 身份 */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.abilities.identity', '身份')}</h3>
          {canManage && (
            <span className="v3-sec-actions">
              <button type="button" className="btn btn-sm btn-secondary" onClick={openIdentityModal}>
                {t('v3Settings.colleague.abilities.edit', '改')}
              </button>
            </span>
          )}
        </div>
        <dl className="v3-list">
          <div className="v3-kv">
            <dt>{t('v3Settings.colleague.abilities.name', '名字')}</dt>
            <dd>{agent.name}</dd>
          </div>
          <div className="v3-kv">
            <dt>{t('v3Settings.colleague.abilities.role', '职责')}</dt>
            <dd>{agent.role_description || '—'}</dd>
          </div>
          <div className="v3-kv">
            <dt>{t('v3Settings.colleague.abilities.welcome', '开场白')}</dt>
            <dd>{welcomeMessage || t('v3Settings.colleague.abilities.noWelcome', '未设置')}</dd>
          </div>
        </dl>
      </section>

      {/* 模型 */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.abilities.model', '模型')}</h3>
        </div>
        <div className="v3-list">
          <div className="v3-li">
            <span className="v3-li-ic" aria-hidden="true">
              <SettingsIcon name="chip" />
            </span>
            <span className="v3-li-main">
              <b>{modelLabel}</b>
              <span>{t('v3Settings.colleague.abilities.modelDesc', '公司管理员给它选的。想换，跟管理员说一声。')}</span>
            </span>
            <span className="v3-li-end">
              {isAdmin && canManage ? (
                <button
                  type="button"
                  className="btn btn-sm btn-secondary"
                  onClick={() => {
                    setModelDraft(agent.primary_model_id || '');
                    setShowModelModal(true);
                  }}
                >
                  {t('v3Settings.colleague.abilities.changeModel', '更换模型')}
                </button>
              ) : (
                <span className="v3-lock">
                  <SettingsIcon name="lock" />
                  <span>{t('v3Settings.colleague.abilities.adminSet', '管理员设')}</span>
                </span>
              )}
            </span>
          </div>
        </div>
      </section>

      {/* 技能 */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.abilities.skills', '技能')}</h3>
          {canManage && (
            <span className="v3-sec-actions">
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => togglePanel('skills')}>
                <SettingsIcon name="plus" />
                <span>
                  {expandedPanel === 'skills'
                    ? t('v3Settings.colleague.abilities.closePanel', '收起')
                    : t('v3Settings.colleague.abilities.addSkill', '添加技能')}
                </span>
              </button>
            </span>
          )}
          <p>{t('v3Settings.colleague.abilities.skillsDesc', '它会的做法。在对话里打 / 也能直接叫出来。')}</p>
        </div>
        <div className="v3-list">
          {extensionsQuery.isLoading ? (
            <p className="v3-li-empty">{t('common.loading', '加载中…')}</p>
          ) : skills.length === 0 ? (
            <p className="v3-li-empty">{t('v3Settings.colleague.abilities.noSkills', '还没有额外安装的技能。')}</p>
          ) : (
            skills.map((skill) => (
              <div className="v3-li" key={skill.id || skill.name}>
                <span className="v3-li-ic" aria-hidden="true">
                  <SettingsIcon name="zap" />
                </span>
                <span className="v3-li-main">
                  <b>{skill.name}</b>
                  <span>{skillSourceLabel(skill.source)}</span>
                </span>
              </div>
            ))
          )}
        </div>
        {expandedPanel === 'skills' && canManage && (
          <div className="v3-embedded-panel">
            <Suspense fallback={<p className="v3-meta">{t('common.loading', '加载中…')}</p>}>
              <AgentSkillsSection agentId={agent.id} />
            </Suspense>
          </div>
        )}
      </section>

      {/* 连接 */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.abilities.connections', '连接')}</h3>
          {canManage && (
            <span className="v3-sec-actions">
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => togglePanel('connections')}>
                {expandedPanel === 'connections'
                  ? t('v3Settings.colleague.abilities.closePanel', '收起')
                  : t('v3Settings.colleague.abilities.manageConnections', '管理连接与渠道')}
              </button>
            </span>
          )}
          <p>{t('v3Settings.colleague.abilities.connectionsDesc', '公司接好的默认都能用；用你账号的，只在你让它做事时用。')}</p>
        </div>
        <div className="v3-list">
          {extensionsQuery.isLoading ? (
            <p className="v3-li-empty">{t('common.loading', '加载中…')}</p>
          ) : mcpServers.length === 0 ? (
            <p className="v3-li-empty">{t('v3Settings.colleague.abilities.noConnections', '还没有配置外部连接。')}</p>
          ) : (
            mcpServers.map((server) => (
              <div className={`v3-li${server.enabled ? '' : ' muted-row'}`} key={server.id}>
                <span className="v3-svc" aria-hidden="true">
                  {serviceMark(server.name)}
                </span>
                <span className="v3-li-main">
                  <b>{server.name}</b>
                  <span>
                    {t('v3Settings.colleague.abilities.toolsCount', {
                      defaultValue: '{{count}} 项能力',
                      count: server.tool_count ?? 0,
                    })}
                  </span>
                </span>
                <span className="v3-li-end">
                  {canManage ? (
                    <Switch
                      checked={Boolean(server.enabled)}
                      disabled={togglingServerId === server.id}
                      aria-label={server.name}
                      onChange={(checked) => void handleToggleServer(server, checked)}
                    />
                  ) : (
                    <span className="v3-lock">
                      <SettingsIcon name="lock" />
                      <span>{server.enabled ? t('v3Settings.connections.configured', '已连接') : t('v3Settings.scheduled.paused', '已暂停')}</span>
                    </span>
                  )}
                </span>
              </div>
            ))
          )}
        </div>
        {expandedPanel === 'connections' && canManage && (
          <div className="v3-embedded-panel">
            <Suspense fallback={<p className="v3-meta">{t('common.loading', '加载中…')}</p>}>
              <ToolsManager agentId={agent.id} canManage={canManage} />
              <ChannelConfig mode="edit" agentId={agent.id} />
            </Suspense>
          </div>
        )}
      </section>

      {/* 能交给谁 */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.abilities.handoff', '能交给谁')}</h3>
          {canManage && (
            <span className="v3-sec-actions">
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => togglePanel('subagents')}>
                {expandedPanel === 'subagents'
                  ? t('v3Settings.colleague.abilities.closePanel', '收起')
                  : t('v3Settings.colleague.abilities.manageSubagents', '管理子代理')}
              </button>
            </span>
          )}
          <p>{t('v3Settings.colleague.abilities.handoffDesc', '遇到不归它管的事，它会交给这些同事；结果回到你们的对话里。')}</p>
        </div>
        <div className="v3-list">
          {subagentsQuery.isLoading ? (
            <p className="v3-li-empty">{t('common.loading', '加载中…')}</p>
          ) : subagents.length === 0 ? (
            <p className="v3-li-empty">{t('v3Settings.colleague.abilities.noHandoff', '还没有配置可交接的子代理。')}</p>
          ) : (
            subagents.map((row) => (
              <div className="v3-li" key={`${row.scope}:${row.name}`}>
                <Avatar id={`${agent.id}:${row.name}`} name={row.name} size="sm" />
                <span className="v3-li-main">
                  <b>{row.name}</b>
                  {row.description && <span>{row.description}</span>}
                </span>
              </div>
            ))
          )}
        </div>
        {expandedPanel === 'subagents' && canManage && (
          <div className="v3-embedded-panel">
            <Suspense fallback={<p className="v3-meta">{t('common.loading', '加载中…')}</p>}>
              <AgentSubagentsSection agentId={agent.id} canManage={canManage} />
            </Suspense>
          </div>
        )}
      </section>

      {/* 工作区 */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.abilities.workspace', '工作区')}</h3>
        </div>
        <div className="v3-list">
          <div className="v3-li">
            <span className="v3-li-ic" aria-hidden="true">
              <SettingsIcon name="folder" />
            </span>
            <span className="v3-li-main">
              <b>{t('v3Settings.colleague.abilities.workspaceFiles', '它的文件')}</b>
              <span>
                {workspaceItems.length > 0
                  ? t('v3Settings.colleague.abilities.workspaceCount', {
                      defaultValue: '{{count}} 个文件或目录',
                      count: workspaceItems.length,
                    })
                  : t('v3Settings.colleague.abilities.workspaceFallback', '查看与管理这位同事的工作区文件')}
              </span>
            </span>
            <span className="v3-li-end">
              <button type="button" className="btn btn-sm btn-secondary" onClick={() => togglePanel('workspace')}>
                {expandedPanel === 'workspace'
                  ? t('v3Settings.colleague.abilities.closePanel', '收起')
                  : t('v3Settings.colleague.abilities.open', '打开')}
              </button>
            </span>
          </div>
        </div>
        {expandedPanel === 'workspace' && (
          <div className="v3-embedded-panel">
            <Suspense fallback={<p className="v3-meta">{t('common.loading', '加载中…')}</p>}>
              <AgentWorkspaceSection agentId={agent.id} />
            </Suspense>
          </div>
        )}
      </section>

      {/* Edit identity modal */}
      <Modal
        open={showIdentityModal}
        onClose={() => !savingIdentity && setShowIdentityModal(false)}
        title={t('v3Settings.colleague.abilities.editIdentityTitle', '修改身份')}
        ariaLabel={t('v3Settings.colleague.abilities.editIdentityTitle', '修改身份')}
      >
        <form
          className="v3-modal-stack"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSaveIdentity();
          }}
        >
          <label className="v3-field">
            <span>{t('v3Settings.colleague.abilities.name', '名字')}</span>
            <input
              className="v3-field-input"
              value={nameDraft}
              disabled={savingIdentity}
              onChange={(event) => setNameDraft(event.target.value)}
            />
          </label>
          <label className="v3-field">
            <span>{t('v3Settings.colleague.abilities.role', '职责')}</span>
            <textarea
              className="v3-field-input"
              rows={3}
              value={roleDraft}
              disabled={savingIdentity}
              onChange={(event) => setRoleDraft(event.target.value)}
            />
          </label>
          <label className="v3-field">
            <span>{t('v3Settings.colleague.abilities.welcome', '开场白')}</span>
            <textarea
              className="v3-field-input"
              rows={2}
              value={welcomeDraft}
              disabled={savingIdentity}
              onChange={(event) => setWelcomeDraft(event.target.value)}
            />
          </label>
          <div className="v3-modal-actions">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={savingIdentity}
              onClick={() => setShowIdentityModal(false)}
            >
              {t('common.cancel', '取消')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={savingIdentity}>
              {savingIdentity
                ? t('v3Settings.colleague.abilities.saving', '保存中…')
                : t('v3Settings.colleague.abilities.save', '保存')}
            </button>
          </div>
        </form>
      </Modal>

      {/* Admin model modal */}
      <Modal
        open={showModelModal}
        onClose={() => !savingModel && setShowModelModal(false)}
        title={t('v3Settings.colleague.abilities.changeModel', '更换模型')}
        ariaLabel={t('v3Settings.colleague.abilities.changeModel', '更换模型')}
      >
        <form
          className="v3-modal-stack"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSaveModel();
          }}
        >
          <label className="v3-field">
            <span>{t('v3Settings.colleague.abilities.model', '模型')}</span>
            <select
              className="v3-field-input"
              value={modelDraft}
              disabled={savingModel}
              onChange={(event) => setModelDraft(event.target.value)}
            >
              <option value="">{t('v3Settings.colleague.abilities.modelUnset', '使用公司默认模型')}</option>
              {llmModels
                .filter((m: any) => m.enabled || m.id === modelDraft)
                .map((m: any) => (
                  <option key={m.id} value={m.id}>
                    {m.label} ({m.provider}/{m.model})
                  </option>
                ))}
            </select>
          </label>
          <div className="v3-modal-actions">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={savingModel}
              onClick={() => setShowModelModal(false)}
            >
              {t('common.cancel', '取消')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={savingModel}>
              {savingModel
                ? t('v3Settings.colleague.abilities.saving', '保存中…')
                : t('v3Settings.colleague.abilities.save', '保存')}
            </button>
          </div>
        </form>
      </Modal>
    </>
  );
}
