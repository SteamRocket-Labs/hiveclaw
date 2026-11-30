import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { subagentApi, type SubagentRow, type SubagentScope } from '../../api/domains/subagents';
import { requestAppConfirm } from '../../components/AppDialogs';
import { localizeBuiltinSubagent } from '../../utils/builtinCatalogDisplay';
import './AgentSubagentsSection.css';

type AgentSubagentsSectionProps = {
  agentId: string;
  canManage: boolean;
};

const SCOPE_COLORS: Record<SubagentScope, string> = {
  agent: 'var(--accent-primary, #6366f1)',
  tenant: 'var(--accent-secondary, #0ea5e9)',
  builtin: 'var(--text-tertiary, #9ca3af)',
};

export function scopeBadgeStyle(scope: SubagentScope): React.CSSProperties {
  return {
    display: 'inline-block',
    padding: '1px 8px',
    borderRadius: '10px',
    fontSize: '11px',
    fontWeight: 600,
    color: SCOPE_COLORS[scope],
    border: `1px solid ${SCOPE_COLORS[scope]}`,
    textTransform: 'uppercase',
    letterSpacing: '0.04em',
  };
}

/** Summarize the tool face for the list row: explicit allow-list count or type preset. */
export function toolFaceSummary(row: SubagentRow): string {
  if (row.allowed_tools.length > 0) {
    const head = row.allowed_tools.slice(0, 3).join(', ');
    return row.allowed_tools.length > 3 ? `${head} +${row.allowed_tools.length - 3}` : head;
  }
  return '';
}

export default function AgentSubagentsSection({ agentId, canManage }: AgentSubagentsSectionProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [editorText, setEditorText] = useState('');
  const [editorName, setEditorName] = useState('');
  const [editorMode, setEditorMode] = useState<'closed' | 'view' | 'edit' | 'create'>('closed');
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [genPrompt, setGenPrompt] = useState('');
  const [generating, setGenerating] = useState(false);

  const { data: listData, isLoading } = useQuery({
    queryKey: ['agent-subagents', agentId],
    queryFn: () => subagentApi.list(agentId),
  });

  const { data: detail } = useQuery({
    queryKey: ['agent-subagent-detail', agentId, selectedName],
    queryFn: () => subagentApi.get(agentId, selectedName!),
    enabled: !!selectedName,
  });

  const rows = listData?.subagents ?? [];

  const openDetail = (row: SubagentRow) => {
    setActionError(null);
    setSelectedName(row.name);
    setEditorMode('view');
  };

  const startCreate = (template?: { name: string; definition: string }) => {
    setActionError(null);
    setSelectedName(null);
    setEditorName(template?.name ?? '');
    setEditorText(
      template?.definition ??
        `---\nname: \ndescription: \ntype: explorer\nallowed_tools: []\nexcluded_tools: []\nmodel: null\nmax_tool_rounds: null\nisolation: none\n---\n\n`,
    );
    setEditorMode('create');
  };

  const startEdit = () => {
    if (!detail) return;
    setActionError(null);
    setEditorName(detail.name);
    setEditorText(detail.definition);
    setEditorMode(detail.scope === 'builtin' ? 'create' : 'edit');
    if (detail.scope === 'builtin') {
      // Builtins are read-only templates (§12.4): editing one forks it into
      // an agent-level definition under a name the user picks.
      setEditorName('');
    }
  };

  const closePanel = () => {
    setSelectedName(null);
    setEditorMode('closed');
    setActionError(null);
  };

  // AI generation (vendor-neutral): one-line description → complete 定义.md
  // prefilled into the editor. The human stays the final confirmation gate.
  const generateWithAI = async () => {
    const description = genPrompt.trim();
    if (!description) return;
    setGenerating(true);
    setActionError(null);
    try {
      const { definition } = await subagentApi.generate(agentId, description);
      setEditorText(definition);
      const nameMatch = definition.match(/^name:\s*(\S+)\s*$/m);
      if (nameMatch) setEditorName(nameMatch[1]);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setGenerating(false);
    }
  };

  const save = async () => {
    const name = (editorMode === 'edit' ? detail?.name : editorName)?.trim();
    if (!name) {
      setActionError(t('agent.subagents.nameRequired'));
      return;
    }
    setSaving(true);
    setActionError(null);
    try {
      // The definition's frontmatter name must match — patch it in when the
      // user renamed via the name field on create/fork.
      let text = editorText;
      if (editorMode === 'create') {
        text = text.replace(/^(\s*---[\s\S]*?\bname:)[^\n]*/, `$1 ${name}`);
      }
      await subagentApi.save(agentId, name, text);
      await queryClient.invalidateQueries({ queryKey: ['agent-subagents', agentId] });
      await queryClient.invalidateQueries({ queryKey: ['agent-subagent-detail', agentId, name] });
      setSelectedName(name);
      setEditorMode('view');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const removeAgentDefinition = async () => {
    if (!detail || detail.scope !== 'agent') return;
    const confirmed = await requestAppConfirm({
      title: t('agent.subagents.deleteButton', 'Delete'),
      message: t('agent.subagents.deleteConfirm', { name: detail.name }),
      confirmLabel: t('common.delete', 'Delete'),
      danger: true,
    });
    if (!confirmed) return;
    setSaving(true);
    setActionError(null);
    try {
      await subagentApi.remove(agentId, detail.name);
      await queryClient.invalidateQueries({ queryKey: ['agent-subagents', agentId] });
      closePanel();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <div className="agent-subagents-header">
        <div>
          <h3 className="agent-subagents-title">{t('agent.subagents.title')}</h3>
          <p className="agent-subagents-subtitle">{t('agent.subagents.description')}</p>
        </div>
        <span className="agent-subagents-head-actions">
          {canManage && (
            <label title={t('agent.subagents.autoApproveHint')} className="agent-subagents-auto-approve">
              <input
                type="checkbox"
                checked={listData?.evolution_auto_approve ?? false}
                onChange={async (e) => {
                  try {
                    await subagentApi.setEvolutionMode(agentId, e.target.checked);
                    await queryClient.invalidateQueries({ queryKey: ['agent-subagents', agentId] });
                  } catch (err) {
                    setActionError(err instanceof Error ? err.message : String(err));
                  }
                }}
              />
              {t('agent.subagents.autoApprove')}
            </label>
          )}
          {canManage && (
            <button className="btn btn-primary agent-subagents-new-btn" onClick={() => startCreate()}>
              {t('agent.subagents.newButton')}
            </button>
          )}
        </span>
      </div>

      {isLoading && <p className="agent-subagents-hint">{t('common.loading')}</p>}

      {!isLoading && rows.length === 0 && (
        <p className="agent-subagents-hint">{t('agent.subagents.empty')}</p>
      )}

      {rows.length > 0 && (
        <div className="agent-subagents-list">
          {rows.map((row) => {
            const display = localizeBuiltinSubagent(row, t);
            return (
            <div
              key={`${row.scope}:${row.name}`}
              onClick={() => openDetail(row)}
              className={`agent-subagents-row${selectedName === row.name ? ' is-selected' : ''}`}
            >
              <span className="agent-subagents-row-name">{display.name}</span>
              <span style={scopeBadgeStyle(row.scope)}>{t(`agent.subagents.scope.${row.scope}`)}</span>
              {row.pending_proposal && (
                <span className="agent-subagents-proposal-badge">
                  {t('agent.subagents.proposalBadge')}
                </span>
              )}
              <span className="agent-subagents-row-type">{row.type}</span>
              {row.model && (
                <span className="agent-subagents-row-model">{row.model}</span>
              )}
              <span title={display.description} className="agent-subagents-row-desc">
                {display.description}
              </span>
              <span className="agent-subagents-row-tools">
                {toolFaceSummary(row)}
              </span>
            </div>
            );
          })}
        </div>
      )}

      {editorMode !== 'closed' && (
        <div className="agent-subagents-editor">
          {editorMode === 'view' && detail && (
            <>
              <div className="agent-subagents-panel-head">
                <h4 className="agent-subagents-panel-title">{localizeBuiltinSubagent(detail, t).name}</h4>
                <span style={scopeBadgeStyle(detail.scope)}>{t(`agent.subagents.scope.${detail.scope}`)}</span>
                {detail.memory.exists && (
                  <span className="agent-subagents-meta">
                    {t('agent.subagents.memoryEntries', { count: detail.memory.entries })}
                  </span>
                )}
                <span className="agent-subagents-panel-actions">
                  {canManage && (
                    <button className="btn btn-secondary" onClick={startEdit}>
                      {detail.scope === 'builtin'
                        ? t('agent.subagents.forkButton')
                        : t('agent.subagents.editButton')}
                    </button>
                  )}
                  {canManage && detail.scope === 'agent' && (
                    <button
                      className="btn btn-secondary agent-subagents-delete-btn"
                      onClick={removeAgentDefinition}
                      disabled={saving}
                    >
                      {t('agent.subagents.deleteButton')}
                    </button>
                  )}
                  <button className="btn btn-secondary" onClick={closePanel}>
                    {t('common.close')}
                  </button>
                </span>
              </div>
              {detail.scope === 'tenant' && (
                <p className="agent-subagents-tenant-hint">
                  {t('agent.subagents.tenantHint')}
                </p>
              )}
              {detail.proposal && (
                <div className="agent-subagents-proposal">
                  <div className="agent-subagents-proposal-head">
                    <strong className="agent-subagents-proposal-title">{t('agent.subagents.proposalTitle')}</strong>
                    <span className="agent-subagents-meta">
                      {t('agent.subagents.proposalAbsorbs', { count: detail.proposal.absorbed_entry_ids.length })}
                    </span>
                    {canManage && (
                      <span className="agent-subagents-panel-actions">
                        <button
                          className="btn btn-primary"
                          disabled={saving}
                          onClick={async () => {
                            setSaving(true);
                            setActionError(null);
                            try {
                              await subagentApi.approveProposal(agentId, detail.name);
                              await queryClient.invalidateQueries({ queryKey: ['agent-subagents', agentId] });
                              await queryClient.invalidateQueries({
                                queryKey: ['agent-subagent-detail', agentId, detail.name],
                              });
                            } catch (err) {
                              setActionError(err instanceof Error ? err.message : String(err));
                            } finally {
                              setSaving(false);
                            }
                          }}
                        >
                          {t('agent.subagents.approveButton')}
                        </button>
                        <button
                          className="btn btn-secondary"
                          disabled={saving}
                          onClick={async () => {
                            setSaving(true);
                            setActionError(null);
                            try {
                              await subagentApi.rejectProposal(agentId, detail.name);
                              await queryClient.invalidateQueries({ queryKey: ['agent-subagents', agentId] });
                              await queryClient.invalidateQueries({
                                queryKey: ['agent-subagent-detail', agentId, detail.name],
                              });
                            } catch (err) {
                              setActionError(err instanceof Error ? err.message : String(err));
                            } finally {
                              setSaving(false);
                            }
                          }}
                        >
                          {t('agent.subagents.rejectButton')}
                        </button>
                      </span>
                    )}
                  </div>
                  <p className="agent-subagents-proposal-rationale">
                    {detail.proposal.rationale}
                  </p>
                  <pre className="agent-subagents-code agent-subagents-code--proposal">
                    {detail.proposal.body}
                  </pre>
                </div>
              )}
              <pre className="agent-subagents-code agent-subagents-code--definition">
                {detail.definition}
              </pre>
            </>
          )}

          {(editorMode === 'edit' || editorMode === 'create') && (
            <>
              <div className="agent-subagents-panel-head">
                <h4 className="agent-subagents-panel-title">
                  {editorMode === 'create' ? t('agent.subagents.createTitle') : t('agent.subagents.editTitle')}
                </h4>
                <span className="agent-subagents-panel-actions">
                  <button className="btn btn-primary" onClick={save} disabled={saving}>
                    {t('common.save')}
                  </button>
                  <button className="btn btn-secondary" onClick={closePanel}>
                    {t('common.cancel')}
                  </button>
                </span>
              </div>
              {editorMode === 'create' && (
                <>
                  <div className="agent-subagents-gen-row">
                    <input
                      type="text"
                      value={genPrompt}
                      onChange={(e) => setGenPrompt(e.target.value)}
                      placeholder={t('agent.subagents.generatePlaceholder')}
                      disabled={generating}
                      className="agent-subagents-gen-input"
                    />
                    <button
                      className="btn btn-secondary agent-subagents-gen-btn"
                      onClick={generateWithAI}
                      disabled={generating || !genPrompt.trim()}
                    >
                      {generating ? t('agent.subagents.generating') : t('agent.subagents.generateButton')}
                    </button>
                  </div>
                  <input
                    type="text"
                    value={editorName}
                    onChange={(e) => setEditorName(e.target.value)}
                    placeholder={t('agent.subagents.namePlaceholder')}
                    className="agent-subagents-name-input"
                  />
                </>
              )}
              <textarea
                value={editorText}
                onChange={(e) => setEditorText(e.target.value)}
                spellCheck={false}
                className="agent-subagents-editor-textarea"
              />
            </>
          )}

          {actionError && (
            <p className="agent-subagents-error">{actionError}</p>
          )}
        </div>
      )}
    </div>
  );
}
