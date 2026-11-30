import React, { useEffect, useId, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { IconCheck } from '@tabler/icons-react';

import { hrCreationApi, type HrCreationDraft } from '../../api/domains/hrCreation';
import { agentApi } from '../../api/domains/agents';
import { ApiError } from '../../api/core';
import { parsePreviewAgentBlueprintResult, type HrPreviewToolResult } from './toolResultEnvelope';
import { useAuthStore } from '../../stores';
import Avatar, { avatarToneIndex } from '../../components/ui/Avatar';
import './HrBlueprintPreviewCard.css';
import { blueprintStatusLabel } from './hrCreationStatus';
import { buildNewSessionDraftNavigation } from './newSessionNavigation';
import { agentDuty } from '../../utils/agentDuty';

interface HrBlueprintPreviewCardProps {
  agentId?: string;
  preview: HrPreviewToolResult;
  onSendMessage?: (text: string) => void | Promise<unknown>;
}

function displayItem(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return String(value ?? '');
  const record = value as Record<string, unknown>;
  return String(record.value_summary || record.reason || record.field || JSON.stringify(record));
}

export type HrCreationAction = 'confirm' | 'retry' | 'none';

export function hrCreationActionForStatus(status: string): HrCreationAction {
  if (status === 'awaiting_confirmation') return 'confirm';
  if (status === 'failed' || status === 'provisioning') return 'retry';
  return 'none';
}

function PreviewList({ label, items }: { label: string; items: unknown[] }) {
  const visible = items.map(displayItem).filter(Boolean);
  if (visible.length === 0) return null;
  return (
    <section className="hr-blueprint-list">
      <h4>{label}</h4>
      <ul>
        {visible.map((item) => <li key={`${label}-${item}`}>{item}</li>)}
      </ul>
    </section>
  );
}

type Translate = (key: string, fallback: string) => string;

/** The state pill (§6): waiting for the member is honey, the only colour; a colleague that joined reads in ink with a
 * small check, never a colour. */
function StatusPill({ tone, children }: { tone?: 'joined' | 'waiting'; children: React.ReactNode }) {
  return (
    <span className={`hr-blueprint-status${tone ? ` is-${tone}` : ''}`}>
      {tone === 'joined' && <IconCheck size={13} stroke={2.2} aria-hidden="true" />}
      {children}
    </span>
  );
}

function creationActionError(error: unknown, t: Translate): string {
  const detail = error instanceof ApiError ? error.data : error;
  const data = detail && typeof detail === 'object' ? detail as Record<string, unknown> : {};
  switch (data.reason_code || data.error || data.code) {
    case 'expired':
      return t('agent.chat.toolResults.creationExpired', 'The proposal expired. Please make a new creation request.');
    case 'missing_gates':
      return t('agent.chat.toolResults.creationIncomplete', 'The proposal is incomplete. Please add the missing information before confirming.');
    case 'capability_denied':
      return t('agent.chat.toolResults.creationDenied', 'Company policy does not allow employee creation. Please contact your administrator.');
    case 'approval_required':
      return t('agent.chat.toolResults.creationNeedsApproval', 'Employee creation needs company approval. Please contact your administrator.');
    default:
      return t('agent.chat.toolResults.creationActionFailed', 'Could not update creation. Please reload the card and retry.');
  }
}

function permissionScopeLabel(scope: string | null, t: Translate): string | null {
  if (!scope) return null;
  if (scope === 'company') return t('agent.chat.toolResults.scopeCompany', 'Company');
  if (scope === 'self') return t('agent.chat.toolResults.scopeSelf', 'Only me');
  return t('agent.chat.toolResults.scopeUnavailable', 'Access needs review');
}

type ProvisioningStep = NonNullable<HrCreationDraft['provisioning_steps']>[number];

function provisioningStepLabel(step: ProvisioningStep, t: Translate): string {
  switch (step.step_kind) {
    case 'workspace':
      return t('agent.chat.toolResults.stepWorkspace', 'Workspace');
    case 'core':
      return t('agent.chat.toolResults.stepCoreSetup', 'Core setup');
    case 'finalize':
      return t('agent.chat.toolResults.stepFinalize', 'Final checks');
    case 'mcp_server':
      return t('agent.chat.toolResults.stepMcpConnection', 'MCP connection');
    case 'skill':
      return t('agent.chat.toolResults.stepSkill', 'Skill setup');
    case 'external_skill':
      return t('agent.chat.toolResults.stepExternalSkill', 'External skill review');
    case 'clawhub':
      return t('agent.chat.toolResults.stepClawhub', 'ClawHub skill');
    default:
      return t('agent.chat.toolResults.stepSetup', 'Setup step');
  }
}

function provisioningStatusLabel(status: string, t: Translate): string {
  switch (status) {
    case 'pending':
      return t('agent.chat.toolResults.stepPending', 'Pending');
    case 'running':
      return t('agent.chat.toolResults.stepRunning', 'In progress');
    case 'completed':
      return t('agent.chat.toolResults.stepCompleted', 'Completed');
    case 'failed':
      return t('agent.chat.toolResults.stepFailed', 'Failed');
    case 'skipped':
      return t('agent.chat.toolResults.stepSkipped', 'Skipped');
    default:
      return t('agent.chat.toolResults.statusUnavailable', 'Status unavailable');
  }
}

function findScrollContainer(element: HTMLElement | null): HTMLElement | null {
  let node = element?.parentElement ?? null;
  while (node) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === 'auto' || overflowY === 'scroll') return node;
    node = node.parentElement;
  }
  return null;
}

export function HrBlueprintPreviewCard({ agentId, preview, onSendMessage }: HrBlueprintPreviewCardProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);
  const [revisionOpen, setRevisionOpen] = useState(false);
  const [revisionText, setRevisionText] = useState('');
  const [revisionSubmitting, setRevisionSubmitting] = useState(false);
  const revisionInputId = useId();
  const viewerId = useAuthStore((state) => state.user?.id);
  const queryKey = ['hr-creation-draft', agentId, preview.blueprintId, viewerId] as const;
  const canLoad = Boolean(agentId && preview.blueprintId);
  const { data: draft, isError } = useQuery({
    queryKey,
    queryFn: () => hrCreationApi.get(agentId!, preview.blueprintId!),
    enabled: canLoad,
    staleTime: 0,
    refetchOnWindowFocus: false,
    refetchInterval: (query) => {
      const current = query.state.data as HrCreationDraft | undefined;
      return (current?.draft_status && ['confirmed', 'creating', 'provisioning'].includes(current.draft_status))
        || (current?.recovery?.task_status && ['pending', 'running', 'resumable'].includes(current.recovery.task_status))
        ? 1_500 : false;
    },
  });
  const status = draft?.draft_status
    || (['completed', 'rejected', 'superseded', 'expired'].includes(preview.status) ? preview.status : '');
  const createdAgentId = draft?.created_agent_id;
  const draftId = draft?.blueprint_id;
  const cardRef = useRef<HTMLElement>(null);
  const footerRef = useRef<HTMLElement>(null);
  const scrollKey = preview.blueprintId || draftId || '';
  const scrolledKeyRef = useRef<string | null>(null);
  const userScrolledUpRef = useRef(false);
  const hasFooter = Boolean(draft);
  const observedCreation = useRef<{ draftId: string; hasCreatedAgent: boolean } | null>(null);
  useEffect(() => {
    if (!draftId) return;
    if (observedCreation.current?.draftId !== draftId) {
      observedCreation.current = { draftId, hasCreatedAgent: Boolean(createdAgentId) };
    } else if (createdAgentId && !observedCreation.current.hasCreatedAgent) {
      observedCreation.current.hasCreatedAgent = true;
      void queryClient.invalidateQueries({ queryKey: ['agents'] });
    }
  }, [createdAgentId, draftId, queryClient]);
  useEffect(() => {
    userScrolledUpRef.current = false;
    if (!scrollKey || scrolledKeyRef.current === scrollKey) return undefined;
    const container = findScrollContainer(cardRef.current);
    if (!container) return undefined;
    let lastTop = container.scrollTop;
    const onScroll = () => {
      if (container.scrollTop < lastTop - 4) userScrolledUpRef.current = true;
      lastTop = container.scrollTop;
    };
    container.addEventListener('scroll', onScroll, { passive: true });
    return () => container.removeEventListener('scroll', onScroll);
  }, [scrollKey]);
  // Once the card's action footer arrives, bring it into view once unless the member scrolled up.
  useEffect(() => {
    if (!hasFooter || !scrollKey || scrolledKeyRef.current === scrollKey) return undefined;
    const frame = window.requestAnimationFrame(() => {
      scrolledKeyRef.current = scrollKey;
      if (userScrolledUpRef.current) return;
      const card = cardRef.current;
      const footer = footerRef.current;
      const container = findScrollContainer(card);
      if (!card || !footer || !container) return;
      const containerRect = container.getBoundingClientRect();
      const cardRect = card.getBoundingClientRect();
      const footerRect = footer.getBoundingClientRect();
      if (cardRect.top > containerRect.bottom + 120) return;
      const desiredBottom = Math.max(footerRect.bottom + 12, cardRect.bottom + 8);
      const overflowBottom = desiredBottom - containerRect.bottom;
      if (overflowBottom > 0) {
        container.scrollTop += overflowBottom;
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [hasFooter, scrollKey]);
  const canonicalPreview = draft && Object.keys(draft.blueprint || {}).length > 0
    ? parsePreviewAgentBlueprintResult({ status: 'preview', ...draft }) || preview
    : preview;
  // v3: a created colleague "joined"; the member never hears about creating or provisioning an employee.
  const statusLabel = status === 'completed' ? t('v3Cards.hire.joined', 'Joined')
    : status ? blueprintStatusLabel(status, t)
      : !canLoad || isError ? t('agent.chat.toolResults.statusUnavailable', 'Status unavailable')
        : t('common.loading');
  const scopeLabel = permissionScopeLabel(canonicalPreview.permissionScope, t);
  const provisioningSteps = draft?.provisioning_steps || [];
  const hasConfigurationDetails = canonicalPreview.readyNow.length > 0
    || canonicalPreview.willInstall.length > 0
    || canonicalPreview.deferredCapabilities.length > 0
    || canonicalPreview.knowledgeDebt.length > 0;
  // The first-task chip is hidden when the member gave an explicit first task, so it only counts as content otherwise.
  const showAutostart = canonicalPreview.firstTaskAutostart !== null && !canonicalPreview.explicitFirstTask;
  const showFacts = Boolean(scopeLabel) || showAutostart;
  const foldHasContent = showFacts
    || canonicalPreview.primaryUsers.length > 0 || canonicalPreview.coreOutputs.length > 0
    || Boolean(canonicalPreview.boundaries) || hasConfigurationDetails;
  const firstTask = draft?.provisioning?.first_task as { status?: string; session_id?: string; error?: string; message?: string } | undefined;
  const statusAction = draft ? hrCreationActionForStatus(status) : 'none';
  const durableAction = draft?.recovery?.can_retry ? 'retry'
    : firstTask && statusAction === 'retry' ? 'none' : statusAction;
  const companyFailure = ['capability_denied', 'approval_required'].includes(String(draft?.failure?.code))
    ? (typeof draft?.failure?.message === 'string' && draft.failure.message) || creationActionError(draft?.failure, t)
    : null;

  const confirmMutation = useMutation({
    mutationFn: () => hrCreationApi.confirm(agentId!, preview.blueprintId!, {
      blueprint_version: draft?.blueprint_version || preview.blueprintVersion,
    }),
    onSuccess: (nextDraft) => queryClient.setQueryData(queryKey, nextDraft),
    onError: () => queryClient.invalidateQueries({ queryKey }),
  });
  const rejectMutation = useMutation({
    mutationFn: () => hrCreationApi.reject(agentId!, preview.blueprintId!),
    onSuccess: (nextDraft) => queryClient.setQueryData(queryKey, nextDraft),
  });
  const retryMutation = useMutation({
    mutationFn: () => hrCreationApi.retry(agentId!, preview.blueprintId!),
    onSuccess: (nextDraft) => queryClient.setQueryData(queryKey, nextDraft),
  });
  const cancelMutation = useMutation({
    mutationFn: () => hrCreationApi.cancel(agentId!, preview.blueprintId!),
    onSuccess: (nextDraft) => queryClient.setQueryData(queryKey, nextDraft),
  });
  const undoMutation = useMutation({
    mutationFn: () => agentApi.deactivate(createdAgentId!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['agents'] });
      queryClient.invalidateQueries({ queryKey });
    },
  });
  const stopped = draft?.creation_state === 'stopped' || undoMutation.isSuccess;

  const runDurableAction = async () => {
    setActionError(null);
    try {
      if (durableAction === 'confirm') {
        await confirmMutation.mutateAsync();
      } else if (durableAction === 'retry') {
        await retryMutation.mutateAsync();
      }
    } catch (error) {
      setActionError(creationActionError(error, t));
    }
  };
  const submitRevision = async () => {
    const changes = revisionText.trim();
    if (!changes || !onSendMessage) return;
    setActionError(null);
    setRevisionSubmitting(true);
    try {
      await onSendMessage(t('agent.chat.toolResults.revisionMessage', {
        changes,
        defaultValue: 'Please revise this Agent blueprint: {{changes}}\nKeep the existing draft and return an updated preview. Do not create the employee yet.',
      }));
      setRevisionText('');
      setRevisionOpen(false);
    } catch (error) {
      setActionError(creationActionError(error, t));
    } finally {
      setRevisionSubmitting(false);
    }
  };
  const reject = async () => {
    setActionError(null);
    try {
      await rejectMutation.mutateAsync();
    } catch (error) {
      setActionError(creationActionError(error, t));
    }
  };
  const cancel = async () => {
    setActionError(null);
    try {
      await cancelMutation.mutateAsync();
    } catch (error) {
      setActionError(creationActionError(error, t));
    }
  };
  const busy = confirmMutation.isPending
    || rejectMutation.isPending
    || retryMutation.isPending
    || cancelMutation.isPending
    || revisionSubmitting;
  const canStartCreation = canLoad
    && canonicalPreview.missingGates.length === 0
    && durableAction !== 'none';
  const canReviseOrReject = canLoad && Boolean(draft) && status === 'awaiting_confirmation';
  const canRevise = canReviseOrReject && canonicalPreview.authorizationMode !== 'policy_direct';
  const canCancel = canLoad && ['confirmed', 'creating', 'provisioning'].includes(status);
  const openEmployee = createdAgentId && durableAction !== 'retry';
  const joined = status === 'completed' && !stopped;
  const pillTone = joined ? 'joined' : status === 'awaiting_confirmation' && !stopped ? 'waiting' : undefined;
  // The created colleague's own id keeps the tone it will wear in the sidebar; before that the draft id does.
  const identityId = createdAgentId || preview.blueprintId || canonicalPreview.name || 'new';
  // The preview's mission is the whole generated role description; the card shows its one-line duty.
  const duty = agentDuty({ name: canonicalPreview.name, role_description: canonicalPreview.mission });

  if (canonicalPreview.authorizationMode === 'policy_direct' && status && status !== 'awaiting_confirmation') {
    const conversation = createdAgentId ? buildNewSessionDraftNavigation(createdAgentId) : null;
    return <article ref={cardRef} className={`hr-blueprint-card v3c-idc tone-${avatarToneIndex(identityId)}${joined ? ' is-joined' : ''}`}>
      <div className="v3c-idc-band" aria-hidden="true" />
      <header><Avatar id={identityId} name={canonicalPreview.name || '?'} size="lg" className="v3c-idc-av" /><div><h3>{canonicalPreview.name}</h3></div>
        <StatusPill tone={pillTone}>{stopped ? t('agent.chat.toolResults.createdBotStopped', 'Stopped') : statusLabel}</StatusPill>
      </header>
      {duty && <p className="hr-blueprint-mission">{duty}</p>}
      {status === 'rejected' && <p>{t('agent.chat.toolResults.creationRejected', 'No digital employee was created. What would you like to change?')}</p>}
      {actionError && <p role="alert">{actionError}</p>}
      {status === 'failed' && <p role="alert">{companyFailure || t('agent.chat.toolResults.creationFailed', 'Creation failed. Please retry.')}</p>}
      {firstTask?.status === 'blocked' && <p role="alert">{firstTask.message || t('agent.chat.toolResults.firstTaskDenied', 'Company policy blocks this task. Restore the required permission before retrying.')}</p>}
      {undoMutation.isError && <p role="alert">{t('agent.chat.toolResults.undoCreationFailed', 'Could not undo creation. Please retry.')}</p>}
      {draft && <footer ref={footerRef}>
        {conversation && !stopped && <Link className="btn btn-primary" to={conversation.to} state={conversation.state}>{t('agent.chat.toolResults.talkToCreatedBot', 'Talk to it')}</Link>}
        {createdAgentId && !stopped && <button type="button" className="btn btn-ghost"
          disabled={undoMutation.isPending || undoMutation.isSuccess}
          onClick={() => undoMutation.mutate()}>{t('agent.chat.toolResults.undoCreation', 'Undo')}</button>}
        {durableAction === 'retry' && !stopped && <button type="button" className="btn btn-secondary"
          disabled={busy} onClick={runDurableAction}>{firstTask
            ? t('agent.chat.toolResults.retryFirstTask', 'Retry first task') : t('common.retry', 'Retry')}</button>}
      </footer>}
    </article>;
  }

  return (
    <article ref={cardRef} className={`hr-blueprint-card v3c-idc tone-${avatarToneIndex(identityId)}${joined ? ' is-joined' : ''}`}>
      <div className="v3c-idc-band" aria-hidden="true" />
      <header>
        <Avatar id={identityId} name={canonicalPreview.name || '?'} size="lg" className="v3c-idc-av" />
        <div>
          <span>{canonicalPreview.authorizationMode === 'policy_direct'
            ? t('agent.chat.toolResults.directCreationTitle', 'Employee creation')
            : t('agent.chat.toolResults.blueprintPreviewTitle', 'Agent Blueprint Preview')}</span>
          <h3>{canonicalPreview.name || t('agent.chat.toolResults.unnamedAgent', 'Unnamed digital employee')}</h3>
        </div>
        <StatusPill tone={pillTone}>{statusLabel}</StatusPill>
      </header>

      {duty && <p className="hr-blueprint-mission">{duty}</p>}
      {canonicalPreview.explicitFirstTask && (
        <section className="hr-blueprint-boundaries">
          <h4>{t('agent.chat.toolResults.explicitFirstTask', 'Your first task')}</h4>
          <p>{canonicalPreview.explicitFirstTask}</p>
        </section>
      )}
      {canonicalPreview.firstMission && !canonicalPreview.explicitFirstTask && canonicalPreview.authorizationMode !== 'policy_direct' && (
        <section className="hr-blueprint-boundaries">
          <h4>{t('v3Cards.hire.fieldFirst', 'First thing')}</h4>
          <p>{canonicalPreview.firstMission}</p>
        </section>
      )}
      {/* The long sections wait behind one fold so the name, the duty and the buttons fit a phone screen together. */}
      {foldHasContent && (
        <details className="hr-blueprint-more">
          <summary>{t('v3Cards.hire.fullSetup', 'Full setup')}</summary>
          <div>
            {showFacts && <div className="hr-blueprint-facts">
              {/* v3: the permission scope is who may use the colleague, so the label says that. The risk class is
                  only the label the drafting model declared (its one effect is that boundaries become required),
                  so there is nothing true to tell the member about it and the row is gone. */}
              {/* "First thing" is the first mission (above the fold, as in the design); this chip is only whether work starts on its own. */}
              {scopeLabel && <span>{t('v3Cards.hire.fieldWho', 'Who can use it')}: {scopeLabel}</span>}
              {showAutostart && (
                <span>
                  {t('v3Cards.hire.fieldAfter', 'Once it joins')}:{' '}
                  {canonicalPreview.firstTaskAutostart
                    ? t('v3Cards.hire.firstStarts', 'starts as soon as it joins')
                    : t('v3Cards.hire.firstWaits', 'nothing yet, it waits for you')}
                </span>
              )}
            </div>}
            <PreviewList label={t('v3Cards.hire.fieldFor', 'Helps')} items={canonicalPreview.primaryUsers} />
            <PreviewList label={t('v3Cards.hire.fieldDelivers', 'Hands in')} items={canonicalPreview.coreOutputs} />
            {canonicalPreview.boundaries && (
              <section className="hr-blueprint-boundaries">
                <h4>{t('agent.chat.toolResults.boundaries', 'Boundaries')}</h4>
                <p>{canonicalPreview.boundaries}</p>
              </section>
            )}
            {hasConfigurationDetails && (
              <details className="hr-blueprint-technical-details">
                <summary>{t('agent.chat.toolResults.configurationDetails', 'Configuration')}</summary>
                <div>
                  <PreviewList label={t('agent.chat.toolResults.readyNow', 'Included capabilities')} items={canonicalPreview.readyNow} />
                  <PreviewList label={t('agent.chat.toolResults.willInstall', 'Added during setup')} items={canonicalPreview.willInstall} />
                  <PreviewList label={t('agent.chat.toolResults.deferredCapabilities', 'Not enabled')} items={canonicalPreview.deferredCapabilities} />
                  <PreviewList label={t('agent.chat.toolResults.knowledgeDebt', 'Information still missing')} items={canonicalPreview.knowledgeDebt} />
                </div>
              </details>
            )}
          </div>
        </details>
      )}
      <PreviewList label={t('agent.chat.toolResults.missingGates', 'Required before creation')} items={canonicalPreview.missingGates} />
      <PreviewList label={t('agent.chat.toolResults.warnings', 'Needs attention')} items={canonicalPreview.warnings} />
      <PreviewList label={t('agent.chat.toolResults.manualSteps', 'Needs your attention')} items={canonicalPreview.manualSteps} />

      {provisioningSteps.length > 0 && (
        <section className="hr-blueprint-provisioning" aria-label={t('agent.chat.toolResults.provisioningProgress', 'Provisioning progress')}>
          <h4>{t('agent.chat.toolResults.provisioningProgress', 'Provisioning progress')}</h4>
          <ol>
            {provisioningSteps.map((step) => (
              <li key={step.step_key}>
                <span>{provisioningStepLabel(step, t)}</span>
                <strong>{provisioningStatusLabel(step.status, t)}</strong>
                {step.required && <em>{t('common.required', 'Required')}</em>}
                {step.error_message && <small>{step.error_message}</small>}
              </li>
            ))}
          </ol>
        </section>
      )}

      {!canLoad && (
        <p className="hr-blueprint-error">
          {t('agent.chat.toolResults.legacyBlueprint', 'This legacy preview cannot be confirmed. Ask HR to generate a fresh preview.')}
        </p>
      )}
      {actionError && <p className="hr-blueprint-error" role="alert">{actionError}</p>}
      {revisionOpen && canRevise && (
        <form
          className="hr-blueprint-revision"
          onSubmit={(event) => {
            event.preventDefault();
            void submitRevision();
          }}
        >
          <label htmlFor={revisionInputId}>
            {t('agent.chat.toolResults.revisionPrompt', 'What would you like to change?')}
          </label>
          <textarea
            id={revisionInputId}
            value={revisionText}
            onChange={(event) => setRevisionText(event.target.value)}
            placeholder={t('agent.chat.toolResults.revisionPlaceholder', 'Describe the outcome you want changed. You do not need to know field names.')}
            rows={3}
            autoFocus
          />
          <div>
            <button type="submit" className="btn btn-primary" disabled={!revisionText.trim() || revisionSubmitting}>
              {revisionSubmitting
                ? t('agent.chat.toolResults.submittingRevision', 'Submitting…')
                : t('agent.chat.toolResults.previewChanges', 'Preview changes')}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={revisionSubmitting}
              onClick={() => {
                setRevisionText('');
                setRevisionOpen(false);
              }}
            >
              {t('agent.chat.toolResults.cancelChanges', 'Cancel changes')}
            </button>
          </div>
        </form>
      )}
      {draft && <footer ref={footerRef}>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!openEmployee && (!canStartCreation || busy || revisionOpen)}
          onClick={openEmployee ? () => location.assign(`/agents/${createdAgentId}`) : runDurableAction}
        >
          {openEmployee
            ? t('v3Cards.hire.greet', 'Say hello to it')
            : confirmMutation.isPending
              ? t('common.confirming')
              : retryMutation.isPending
                ? t('agent.chat.toolResults.retryingProvisioning')
                : durableAction === 'retry'
                  ? firstTask ? t('agent.chat.toolResults.retryFirstTask', 'Retry first task') : t('agent.chat.toolResults.retryProvisioning')
                  : durableAction === 'confirm'
                    ? t('v3Cards.hire.confirm', 'Looks good, create it')
                    : ['confirmed', 'creating'].includes(status)
                      ? t('agent.chat.toolResults.provisioning')
                      : statusLabel}
        </button>
        {createdAgentId && durableAction === 'retry' && (
          <button type="button" className="btn btn-secondary" onClick={() => location.assign(`/agents/${createdAgentId}`)}>
            {t('v3Cards.hire.greet', 'Say hello to it')}
          </button>
        )}
        {canReviseOrReject && canonicalPreview.authorizationMode !== 'policy_direct' && <button type="button" className="btn btn-secondary" disabled={!canRevise || busy || !onSendMessage || revisionOpen} onClick={() => setRevisionOpen(true)}>
          {t('v3Cards.hire.change', 'Change something')}
        </button>}
        {canReviseOrReject && <button type="button" className="btn btn-ghost" disabled={busy || revisionOpen} onClick={reject}>
          {t('common.reject', 'Reject')}
        </button>}
        {canCancel && (
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={cancel}>
            {cancelMutation.isPending
              ? t('common.cancelling', 'Cancelling…')
              : t('agent.chat.toolResults.cancelProvisioning', 'Cancel provisioning')}
          </button>
        )}
      </footer>}
    </article>
  );
}
