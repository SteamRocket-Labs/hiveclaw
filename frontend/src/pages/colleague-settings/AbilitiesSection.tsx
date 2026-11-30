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
import type { Agent } from '../../types';
import { localizeBuiltinSkill, localizeBuiltinSubagent, localizeSkillSource } from '../../utils/builtinCatalogDisplay';
import { SettingsIcon } from '../my-settings/settingsIcons';
import { agentDuty } from '../../utils/agentDuty';
import { assistantNameForDisplay, PLATFORM_ASSISTANT_ROLE } from '../assistant/assistantScope';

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
  canChangeModel?: boolean;
}

export default function AbilitiesSection({ agent, canManage, canChangeModel = false }: AbilitiesSectionProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const displayName = assistantNameForDisplay(agent.name, t('assistant.title', 'My Assistant'));
  const storedRole = (agent.role_description || '').trim();
  const isDefaultAssistant = storedRole === PLATFORM_ASSISTANT_ROLE;
  const displayRole = isDefaultAssistant ? t('assistant.role', "The user's assistant") : (agent.role_description || '');

  const [showIdentityModal, setShowIdentityModal] = useState(false);
  const [nameDraft, setNameDraft] = useState(displayName);
  const [roleDraft, setRoleDraft] = useState(displayRole);
  const [welcomeDraft, setWelcomeDraft] = useState((agent as any).welcome_message || '');
  const [savingIdentity, setSavingIdentity] = useState(false);
  const [identityFeedback, setIdentityFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const [showModelModal, setShowModelModal] = useState(false);
  const [modelDraft, setModelDraft] = useState(agent.primary_model_id || '');
  const [savingModel, setSavingModel] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);

  const [togglingServerId, setTogglingServerId] = useState<string | null>(null);
  const [mcpToggleError, setMcpToggleError] = useState<string | null>(null);
  const [expandedPanel, setExpandedPanel] = useState<'skills' | 'connections' | 'subagents' | 'workspace' | null>(null);

  const modelsQuery = useQuery({
    queryKey: ['enterprise-llm-models'],
    queryFn: () => enterpriseApi.llmModels(),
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
  const modelLabel = currentModel?.label || currentModel?.model || t('v3Settings.colleague.abilities.modelUnset', 'Company default model');
  const skills = extensionsQuery.data?.skills ?? [];
  const mcpServers = extensionsQuery.data?.mcp_servers ?? [];
  const subagents = subagentsQuery.data?.subagents ?? [];
  const workspaceItems = Array.isArray(workspaceQuery.data) ? workspaceQuery.data : [];

  const openIdentityModal = () => {
    setNameDraft(displayName);
    setRoleDraft(displayRole);
    setWelcomeDraft((agent as any).welcome_message || '');
    setIdentityFeedback(null);
    setShowIdentityModal(true);
  };

  const handleSaveIdentity = async () => {
    if (!canManage || savingIdentity) return;
    setSavingIdentity(true);
    setIdentityFeedback(null);
    try {
      const trimmedName = nameDraft.trim();
      const nextName = !trimmedName || trimmedName === displayName ? agent.name : trimmedName;
      const payload: Record<string, unknown> = {
        name: nextName,
        welcome_message: welcomeDraft,
      };
      if (roleDraft !== displayRole) {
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
      setIdentityFeedback({ kind: 'ok', text: t('v3Settings.colleague.abilities.identitySaved', 'Identity saved.') });
    } catch (err: any) {
      setIdentityFeedback({
        kind: 'error',
        text: err?.message || t('v3Settings.colleague.abilities.identitySaveFailed', 'Could not save identity. Please try again.'),
      });
    } finally {
      setSavingIdentity(false);
    }
  };

  const handleSaveModel = async () => {
    if (!canChangeModel || savingModel) return;
    setSavingModel(true);
    setModelError(null);
    try {
      await agentApi.update(agent.id, { primary_model_id: modelDraft || null } as any);
      await queryClient.invalidateQueries({ queryKey: ['agent', agent.id] });
      setShowModelModal(false);
    } catch (err: any) {
      setModelError(err?.message || t('v3Settings.colleague.abilities.modelSaveFailed', 'Could not save model. Please try again.'));
    } finally {
      setSavingModel(false);
    }
  };

  const handleToggleServer = async (server: AgentMcpServer, nextEnabled: boolean) => {
    if (!canManage || togglingServerId) return;
    setTogglingServerId(server.id);
    setMcpToggleError(null);
    try {
      await extensionsApi.setAgentMcpAssignment(agent.id, server.id, {
        enabled: nextEnabled,
        default_tool_mode: server.default_tool_mode,
        always_load: server.always_load,
      });
      await queryClient.invalidateQueries({ queryKey: ['agent-extensions', agent.id] });
    } catch (err: any) {
      setMcpToggleError(err?.message || t('v3Settings.colleague.abilities.mcpToggleFailed', 'Could not update connection. Please try again.'));
    } finally {
      setTogglingServerId(null);
    }
  };

  const togglePanel = (panel: 'skills' | 'connections' | 'subagents' | 'workspace') => {
    setExpandedPanel((current) => (current === panel ? null : panel));
  };

  const welcomeMessage = (agent as any).welcome_message as string | undefined;
  // One line of duty, the same text the header shows; the stored text behind it stays one tap away unless it is the
  // same sentence with its full stop.
  const duty = isDefaultAssistant ? t('assistant.role', "The user's assistant") : agentDuty(agent);

  return (
    <>
      <div className="v3-pg-title">
        <h2>{t('v3Settings.colleague.abilities.title', 'What it can use')}</h2>
        <p>{t('v3Settings.colleague.abilities.intro', 'Its identity, model, skills, connections, and who it can hand work to.')}</p>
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
          <h3>{t('v3Settings.colleague.abilities.identity', 'Identity')}</h3>
          {canManage && (
            <span className="v3-sec-actions">
              <button type="button" className="btn btn-sm btn-secondary" onClick={openIdentityModal}>
                {t('v3Settings.colleague.abilities.edit', 'Edit')}
              </button>
            </span>
          )}
        </div>
        <dl className="v3-list">
          <div className="v3-kv">
            <dt>{t('v3Settings.colleague.abilities.name', 'Name')}</dt>
            <dd>{displayName}</dd>
          </div>
          <div className="v3-kv">
            <dt>{t('v3Settings.colleague.abilities.role', 'Role')}</dt>
            <dd>
              {duty || '—'}
              {storedRole && !isDefaultAssistant && storedRole.replace(/[。.]+$/, '') !== duty && (
                <details className="v3-duty-full">
                  <summary>{t('v3Settings.colleague.abilities.roleFull', 'Full description')}</summary>
                  <p>{storedRole}</p>
                </details>
              )}
            </dd>
          </div>
          <div className="v3-kv">
            <dt>{t('v3Settings.colleague.abilities.welcome', 'Greeting')}</dt>
            <dd>{welcomeMessage || t('v3Settings.colleague.abilities.noWelcome', 'Not set')}</dd>
          </div>
        </dl>
      </section>

      {/* 模型 */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.abilities.model', 'Model')}</h3>
        </div>
        <div className="v3-list">
          <div className="v3-li">
            <span className="v3-li-ic" aria-hidden="true">
              <SettingsIcon name="chip" />
            </span>
            <span className="v3-li-main">
              <b>{modelLabel}</b>
              <span>
                {canChangeModel
                  ? t('v3Settings.colleague.abilities.modelManageDesc', 'Choose from enabled company models, or follow the company default.')
                  : t('v3Settings.colleague.abilities.modelReadonlyDesc', 'Chosen by your company admin. Ask an admin if you want to switch.')}
              </span>
            </span>
            <span className="v3-li-end">
              {canChangeModel ? (
                <button
                  type="button"
                  className="btn btn-sm btn-secondary"
                  onClick={() => {
                    setModelDraft(agent.primary_model_id || '');
                    setModelError(null);
                    setShowModelModal(true);
                  }}
                >
                  {t('v3Settings.colleague.abilities.changeModel', 'Change model')}
                </button>
              ) : (
                <span className="v3-lock">
                  <SettingsIcon name="lock" />
                  <span>{t('v3Settings.colleague.abilities.adminSet', 'Admin set')}</span>
                </span>
              )}
            </span>
          </div>
        </div>
      </section>

      {/* 技能 */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.abilities.skills', 'Skills')}</h3>
          {canManage && (
            <span className="v3-sec-actions">
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => togglePanel('skills')}>
                <SettingsIcon name="plus" />
                <span>
                  {expandedPanel === 'skills'
                    ? t('v3Settings.colleague.abilities.closePanel', 'Close')
                    : t('v3Settings.colleague.abilities.addSkill', 'Add skill')}
                </span>
              </button>
            </span>
          )}
          <p>{t('v3Settings.colleague.abilities.skillsDesc', 'Procedures it knows. Type / in chat to invoke them directly.')}</p>
        </div>
        <div className="v3-list">
          {extensionsQuery.isLoading ? (
            <p className="v3-li-empty">{t('common.loading', 'Loading...')}</p>
          ) : extensionsQuery.isError ? (
            <p className="v3-li-empty" role="alert">{t('v3Settings.colleague.abilities.loadError', 'Could not load. Try again later.')}</p>
          ) : skills.length === 0 ? (
            <p className="v3-li-empty">{t('v3Settings.colleague.abilities.noSkills', 'No additional skills installed yet.')}</p>
          ) : (
            skills.map((skill) => {
              const display = localizeBuiltinSkill(skill, t);
              return (
              <div className="v3-li" key={skill.id || skill.name}>
                <span className="v3-li-ic" aria-hidden="true">
                  <SettingsIcon name="zap" />
                </span>
                <span className="v3-li-main">
                  <b>{display.name}</b>
                  <span>{display.description || localizeSkillSource(skill.source, t)}</span>
                </span>
              </div>
              );
            })
          )}
        </div>
        {expandedPanel === 'skills' && canManage && (
          <div className="v3-embedded-panel">
            <Suspense fallback={<p className="v3-meta">{t('common.loading', 'Loading...')}</p>}>
              <AgentSkillsSection agentId={agent.id} />
            </Suspense>
          </div>
        )}
      </section>

      {/* 连接 */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.abilities.connections', 'Connections')}</h3>
          {canManage && (
            <span className="v3-sec-actions">
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => togglePanel('connections')}>
                {expandedPanel === 'connections'
                  ? t('v3Settings.colleague.abilities.closePanel', 'Close')
                  : t('v3Settings.colleague.abilities.manageConnections', 'Manage connections & channels')}
              </button>
            </span>
          )}
          <p>{t('v3Settings.colleague.abilities.connectionsDesc', 'Company connections work by default; your own accounts are used only when you ask.')}</p>
        </div>
        {mcpToggleError && (
          <div className="v3-banner error" role="alert">
            {mcpToggleError}
          </div>
        )}
        <div className="v3-list">
          {extensionsQuery.isLoading ? (
            <p className="v3-li-empty">{t('common.loading', 'Loading...')}</p>
          ) : extensionsQuery.isError ? (
            <p className="v3-li-empty" role="alert">{t('v3Settings.colleague.abilities.loadError', 'Could not load. Try again later.')}</p>
          ) : mcpServers.length === 0 ? (
            <p className="v3-li-empty">{t('v3Settings.colleague.abilities.noConnections', 'No external connections configured.')}</p>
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
                      defaultValue: '{{count}} tools',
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
                      <span>{server.enabled ? t('v3Settings.connections.configured', 'Connected') : t('v3Settings.scheduled.paused', 'Paused')}</span>
                    </span>
                  )}
                </span>
              </div>
            ))
          )}
        </div>
        {expandedPanel === 'connections' && canManage && (
          <div className="v3-embedded-panel">
            <Suspense fallback={<p className="v3-meta">{t('common.loading', 'Loading...')}</p>}>
              <ToolsManager agentId={agent.id} canManage={canManage} />
              <ChannelConfig mode="edit" agentId={agent.id} />
            </Suspense>
          </div>
        )}
      </section>

      {/* 能交给谁 */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.abilities.handoff', 'Who it can hand work to')}</h3>
          {canManage && (
            <span className="v3-sec-actions">
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => togglePanel('subagents')}>
                {expandedPanel === 'subagents'
                  ? t('v3Settings.colleague.abilities.closePanel', 'Close')
                  : t('v3Settings.colleague.abilities.adjustHandoff', 'Adjust')}
              </button>
            </span>
          )}
          <p>{t('v3Settings.colleague.abilities.handoffDesc', 'When work belongs elsewhere, it delegates here and returns results to your chat.')}</p>
        </div>
        <div className="v3-list">
          {subagentsQuery.isLoading ? (
            <p className="v3-li-empty">{t('common.loading', 'Loading...')}</p>
          ) : subagentsQuery.isError ? (
            <p className="v3-li-empty" role="alert">{t('v3Settings.colleague.abilities.loadError', 'Could not load. Try again later.')}</p>
          ) : subagents.length === 0 ? (
            <p className="v3-li-empty">{t('v3Settings.colleague.abilities.noHandoff', 'No colleagues configured to hand work to yet.')}</p>
          ) : (
            subagents.map((row) => {
              const display = localizeBuiltinSubagent(row, t);
              return (
              <div className="v3-li" key={`${row.scope}:${row.name}`}>
                <Avatar id={`${agent.id}:${row.name}`} name={display.name} size="sm" />
                <span className="v3-li-main">
                  <b>{display.name}</b>
                  {display.description && <span>{display.description}</span>}
                </span>
              </div>
              );
            })
          )}
        </div>
        {expandedPanel === 'subagents' && canManage && (
          <div className="v3-embedded-panel">
            <Suspense fallback={<p className="v3-meta">{t('common.loading', 'Loading...')}</p>}>
              <AgentSubagentsSection agentId={agent.id} canManage={canManage} />
            </Suspense>
          </div>
        )}
      </section>

      {/* 工作区 */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.abilities.workspace', 'Workspace')}</h3>
        </div>
        <div className="v3-list">
          <div className="v3-li">
            <span className="v3-li-ic" aria-hidden="true">
              <SettingsIcon name="folder" />
            </span>
            <span className="v3-li-main">
              <b>{t('v3Settings.colleague.abilities.workspaceFiles', 'Its files')}</b>
              <span>
                {workspaceItems.length > 0
                  ? t('v3Settings.colleague.abilities.workspaceCount', {
                      defaultValue: '{{count}} files or folders',
                      count: workspaceItems.length,
                    })
                  : t('v3Settings.colleague.abilities.workspaceFallback', 'Browse and manage this colleague\'s workspace files')}
              </span>
            </span>
            <span className="v3-li-end">
              <button type="button" className="btn btn-sm btn-secondary" onClick={() => togglePanel('workspace')}>
                {expandedPanel === 'workspace'
                  ? t('v3Settings.colleague.abilities.closePanel', 'Close')
                  : t('v3Settings.colleague.abilities.open', 'Open')}
              </button>
            </span>
          </div>
        </div>
        {expandedPanel === 'workspace' && (
          <div className="v3-embedded-panel">
            <Suspense fallback={<p className="v3-meta">{t('common.loading', 'Loading...')}</p>}>
              <AgentWorkspaceSection agentId={agent.id} />
            </Suspense>
          </div>
        )}
      </section>

      {/* Edit identity modal */}
      <Modal
        open={showIdentityModal}
        onClose={() => !savingIdentity && setShowIdentityModal(false)}
        title={t('v3Settings.colleague.abilities.editIdentityTitle', 'Edit identity')}
        ariaLabel={t('v3Settings.colleague.abilities.editIdentityTitle', 'Edit identity')}
      >
        <form
          className="v3-modal-stack"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSaveIdentity();
          }}
        >
          <label className="v3-field">
            <span>{t('v3Settings.colleague.abilities.name', 'Name')}</span>
            <input
              className="v3-field-input"
              value={nameDraft}
              disabled={savingIdentity}
              onChange={(event) => setNameDraft(event.target.value)}
            />
          </label>
          <label className="v3-field">
            <span>{t('v3Settings.colleague.abilities.role', 'Role')}</span>
            <textarea
              className="v3-field-input"
              rows={3}
              value={roleDraft}
              disabled={savingIdentity}
              onChange={(event) => setRoleDraft(event.target.value)}
            />
          </label>
          <label className="v3-field">
            <span>{t('v3Settings.colleague.abilities.welcome', 'Greeting')}</span>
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
              {t('common.cancel', 'Cancel')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={savingIdentity}>
              {savingIdentity
                ? t('v3Settings.colleague.abilities.saving', 'Saving…')
                : t('v3Settings.colleague.abilities.save', 'Save')}
            </button>
          </div>
        </form>
      </Modal>

      {/* Admin model modal */}
      <Modal
        open={canChangeModel && showModelModal}
        onClose={() => !savingModel && setShowModelModal(false)}
        title={t('v3Settings.colleague.abilities.changeModel', 'Change model')}
        ariaLabel={t('v3Settings.colleague.abilities.changeModel', 'Change model')}
      >
        <form
          className="v3-modal-stack"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSaveModel();
          }}
        >
          <label className="v3-field">
            <span>{t('v3Settings.colleague.abilities.model', 'Model')}</span>
            <select
              className="v3-field-input"
              value={modelDraft}
              disabled={savingModel}
              onChange={(event) => {
                setModelDraft(event.target.value);
                setModelError(null);
              }}
            >
              <option value="">{t('v3Settings.colleague.abilities.modelUnset', 'Company default model')}</option>
              {llmModels
                .filter((m: any) => m.enabled || m.id === modelDraft)
                .map((m: any) => (
                  <option key={m.id} value={m.id}>
                    {m.label} ({m.provider}/{m.model})
                  </option>
                ))}
            </select>
          </label>
          {modelError && (
            <div className="v3-banner error" role="alert">
              {modelError}
            </div>
          )}
          <div className="v3-modal-actions">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={savingModel}
              onClick={() => setShowModelModal(false)}
            >
              {t('common.cancel', 'Cancel')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={savingModel}>
              {savingModel
                ? t('v3Settings.colleague.abilities.saving', 'Saving…')
                : t('v3Settings.colleague.abilities.save', 'Save')}
            </button>
          </div>
        </form>
      </Modal>
    </>
  );
}
