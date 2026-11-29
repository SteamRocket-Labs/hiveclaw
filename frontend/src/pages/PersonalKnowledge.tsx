import { type FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  IconBook2,
  IconBooks,
  IconChevronLeft,
  IconClock,
  IconDatabase,
  IconFileText,
  IconRefresh,
  IconSearch,
  IconShieldCheck,
  IconSitemap,
  IconTrash,
  IconUpload,
  IconWorld,
  IconX,
} from '@tabler/icons-react';

import { agentApi } from '../api/domains/agents';
import { companyKnowledgeApi } from '../api/domains/companyKnowledge';
import {
  knowledgeApi,
  type PersonalKnowledgeDocumentDetail,
  type PersonalKnowledgeDocumentSummary,
  type PersonalKnowledgeGrantRequest,
  type PersonalKnowledgeGrantSummary,
  type PersonalKnowledgeGraphSummary,
  type PersonalKnowledgeJobSummary,
  type PersonalKnowledgeProposalSummary,
  type PersonalKnowledgeRevision,
} from '../api/domains/knowledge';
import PersonalKnowledgeQueryState from '../components/PersonalKnowledgeQueryState';
import CountBadge from '../components/ui/CountBadge';
import LibraryCompanyTab from './personal-knowledge/LibraryCompanyTab';
import LibraryMineTab from './personal-knowledge/LibraryMineTab';
import LibraryPendingTab from './personal-knowledge/LibraryPendingTab';
import LibraryResultsTab, { collectColleagueDeliverables } from './personal-knowledge/LibraryResultsTab';
import LibraryUploadModal from './personal-knowledge/LibraryUploadModal';
import PersonalKnowledgePromotionCard, {
  PersonalKnowledgePromotionModal,
} from './personal-knowledge/PersonalKnowledgePromotionCard';
import { parseLibraryTab, type LibraryTab } from './personal-knowledge/libraryHelpers';
import './PersonalKnowledge.css';

// Advertised formats are exactly the ones proven by the RC-01 vertical
// evidence (real conversion → segments → search in real PostgreSQL):
// PDF, DOCX, Markdown, and plain text. Nothing else is advertised.
const importFormats = [
  { labelKey: 'personalKnowledge.formatPdf', fallback: 'PDF', helper: 'pdf' },
  { labelKey: 'personalKnowledge.formatDocx', fallback: 'Word / DOCX', helper: 'docx' },
  { labelKey: 'personalKnowledge.formatMarkdown', fallback: 'Markdown', helper: 'md · txt' },
] as const;

function jobLifecycleLabel(lifecycleStatus: string, t: TFunction): string {
  switch (lifecycleStatus) {
    case 'queued':
      return t('personalKnowledge.jobStatus.queued', 'Queued');
    case 'running':
      return t('personalKnowledge.jobStatus.running', 'Running');
    case 'completed':
      return t('personalKnowledge.jobStatus.completed', 'Completed');
    case 'failed':
      return t('personalKnowledge.jobStatus.failed', 'Failed');
    case 'cancelled':
      return t('personalKnowledge.jobStatus.cancelled', 'Cancelled');
    default:
      return t('personalKnowledge.jobStatus.unknown', 'Status unavailable');
  }
}

function jobResultLabel(resultStatus: string | null, t: TFunction): string | null {
  switch (resultStatus) {
    case null:
    case '':
      return null;
    case 'ready':
      return t('personalKnowledge.jobResult.ready', 'Ready');
    case 'degraded':
      return t('personalKnowledge.jobResult.degraded', 'Partially indexed');
    case 'failed':
      return t('personalKnowledge.jobResult.failed', 'Failed');
    case 'cancelled':
      return t('personalKnowledge.jobResult.cancelled', 'Cancelled');
    default:
      return t('personalKnowledge.jobResult.unknown', 'Status unavailable');
  }
}

function jobErrorLabel(errorCode: string | null, t: TFunction): string | null {
  if (!errorCode) return null;
  switch (errorCode) {
    case 'conversion_failed':
      return t('personalKnowledge.jobError.conversionFailed', 'The file could not be converted.');
    case 'conversion_timeout':
      return t('personalKnowledge.jobError.conversionTimeout', 'Conversion timed out; you can retry.');
    case 'source_missing':
      return t('personalKnowledge.jobError.sourceMissing', 'The uploaded source is no longer available.');
    case 'unsupported_file_type':
      return t('personalKnowledge.jobError.unsupportedFileType', 'This file type is not supported. Use PDF, Word, Markdown, or plain text.');
    case 'unsupported_or_unconfigured':
      return t('personalKnowledge.jobError.unsupportedOrUnconfigured', 'This media file could not be processed. An administrator may need to enable media processing first, or you can import a PDF, Word, Markdown, or plain-text version instead.');
    case 'media_transcription_empty':
      return t('personalKnowledge.jobError.mediaTranscriptionEmpty', 'No readable content was produced.');
    case 'document_missing':
      return t('personalKnowledge.jobError.documentMissing', 'The document is no longer available.');
    case 'canonical_markdown_missing':
      return t('personalKnowledge.jobError.canonicalMissing', 'The stored content is no longer available.');
    case 'import_payload_invalid':
      return t('personalKnowledge.jobError.importPayloadInvalid', 'The import request was invalid.');
    case 'worker_error':
    case 'import_failed':
      return t('personalKnowledge.jobError.importFailed', 'Import failed with an unspecified error.');
    case 'personal_kb_import_attempt_limit_exceeded':
      return t('personalKnowledge.jobError.attemptLimit', 'Retry limit reached.');
    default:
      return t('personalKnowledge.jobError.unknown', 'Import failed with an unspecified error.');
  }
}

function documentStatusLabel(status: string, t: TFunction): string {
  switch (status) {
    case 'queued':
      return t('personalKnowledge.documentStatus.queued', 'Queued');
    case 'ready':
      return t('personalKnowledge.documentStatus.ready', 'Ready');
    case 'degraded':
      return t('personalKnowledge.documentStatus.degraded', 'Partially indexed');
    case 'failed':
      return t('personalKnowledge.documentStatus.failed', 'Failed');
    case 'archived':
      return t('personalKnowledge.documentStatus.archived', 'Archived');
    default:
      return t('personalKnowledge.documentStatus.unknown', 'Status unavailable');
  }
}

function granteeTypeLabel(value: string, t: TFunction): string {
  switch (value) {
    case 'agent':
      return t('personalKnowledge.granteeType.agent', 'Agent');
    case 'user':
      return t('personalKnowledge.granteeType.user', 'Person');
    default:
      return value;
  }
}

function grantPermissionLabel(value: string, t: TFunction): string {
  switch (value) {
    case 'search':
      return t('personalKnowledge.grantPermission.search', 'Search');
    case 'read':
      return t('personalKnowledge.grantPermission.read', 'Read');
    case 'manage':
      return t('personalKnowledge.grantPermission.manage', 'Manage');
    default:
      return value;
  }
}

function grantPurposeLabel(value: string, t: TFunction): string {
  switch (value) {
    case 'autonomous_agent':
      return t('personalKnowledge.grantPurposeLabel.autonomous_agent', 'Runs on its own');
    case 'interactive_session':
      return t('personalKnowledge.grantPurposeLabel.interactive_session', 'In a session with you');
    case 'a2a_delegation':
      return t('personalKnowledge.grantPurposeLabel.a2a_delegation', 'Delegated to another Agent');
    case 'subagent_delegation':
      return t('personalKnowledge.grantPurposeLabel.subagent_delegation', 'Delegated to a sub-Agent');
    default:
      return value;
  }
}

function sensitivityLabel(value: string, t: TFunction): string {
  switch (value) {
    case 'public':
      return t('personalKnowledge.sensitivityLabel.public', 'Public');
    case 'internal':
      return t('personalKnowledge.sensitivityLabel.internal', 'Internal');
    case 'private':
      return t('personalKnowledge.sensitivityLabel.private', 'Private');
    case 'confidential':
      return t('personalKnowledge.sensitivityLabel.confidential', 'Confidential');
    case 'PL1_public':
      return t('personalKnowledge.sensitivityLabel.PL1_public', 'Public');
    case 'PL2_pii':
      return t('personalKnowledge.sensitivityLabel.PL2_pii', 'Personal details');
    case 'PL3_sensitive':
      return t('personalKnowledge.sensitivityLabel.PL3_sensitive', 'Sensitive');
    case 'PL4_credential':
      return t('personalKnowledge.sensitivityLabel.PL4_credential', 'Credentials (reference only)');
    default:
      return value;
  }
}

function resourceTypeLabel(value: string, t: TFunction): string {
  switch (value) {
    case 'scope':
      return t('personalKnowledge.resourceType.scope', 'Whole library');
    case 'document':
      return t('personalKnowledge.resourceType.document', 'One document');
    default:
      return value;
  }
}

function proposalStatusLabel(value: string, t: TFunction): string {
  switch (value) {
    case 'pending':
      return t('personalKnowledge.proposalStatus.pending', 'Waiting for your review');
    case 'approved':
      return t('personalKnowledge.proposalStatus.approved', 'Approved');
    case 'rejected':
      return t('personalKnowledge.proposalStatus.rejected', 'Rejected');
    case 'committed':
      return t('personalKnowledge.proposalStatus.committed', 'Saved to your library');
    case 'failed':
      return t('personalKnowledge.proposalStatus.failed', 'Failed');
    default:
      return value;
  }
}

function policyOutcomeLabel(value: string, t: TFunction): string {
  switch (value) {
    case 'approve':
      return t('personalKnowledge.policyOutcome.approve', 'Approved');
    case 'ask':
      return t('personalKnowledge.policyOutcome.ask', 'Needs your review');
    case 'reject':
      return t('personalKnowledge.policyOutcome.reject', 'Rejected');
    default:
      return value;
  }
}

function actionErrorLabel(code: string | null, t: TFunction): string {
  switch (code) {
    case 'upload_too_large':
      return t('personalKnowledge.actionError.uploadTooLarge', 'The file is too large to import.');
    case 'not_retryable':
      return t('personalKnowledge.actionError.notRetryable', 'This import cannot be retried now.');
    case 'retry_attempt_limit':
      return t('personalKnowledge.actionError.retryAttemptLimit', 'Retry limit reached.');
    case 'not_cancellable_while_running':
      return t('personalKnowledge.actionError.notCancellableRunning', 'A running import cannot be cancelled.');
    case 'not_cancellable_terminal':
      return t('personalKnowledge.actionError.notCancellableTerminal', 'This import has already finished.');
    case 'restore_requires_archived':
      return t('personalKnowledge.actionError.restoreRequiresArchived', 'Only archived documents can be restored.');
    case 'restore_no_consumable_state':
      return t('personalKnowledge.actionError.restoreNoConsumableState', 'There is no consumable version to restore.');
    default:
      return t('personalKnowledge.actionError.unknown', 'The action could not be completed.');
  }
}

/** Extract the exact machine code from a typed API conflict; any other
 * failure (404/500/network) maps to the one bounded generic code so the
 * action error is always visible, never silently swallowed. */
export function actionErrorCode(error: unknown): string {
  const data = (error as { data?: unknown } | null)?.data;
  if (data && typeof data === 'object' && 'code' in data) {
    const code = (data as { code?: unknown }).code;
    if (typeof code === 'string' && code) return code;
  }
  return 'unknown';
}

function sourceImagePreview(document?: PersonalKnowledgeDocumentDetail): { filename: string; mimeType: string } | null {
  const metadata = document?.metadata ?? {};
  const mimeType = typeof metadata.source_mime_type === 'string' ? metadata.source_mime_type.trim().toLowerCase() : '';
  const mediaKind = typeof metadata.media_kind === 'string' ? metadata.media_kind.trim().toLowerCase() : '';
  if (!mimeType.startsWith('image/') && mediaKind !== 'image') return null;
  const filename = typeof metadata.source_filename === 'string' && metadata.source_filename.trim()
    ? metadata.source_filename.trim()
    : document?.title || 'source image';
  return { filename, mimeType: mimeType || 'image/*' };
}

function EmptyBlock({ children }: { children: string }) {
  return <div className="personal-kb-empty">{children}</div>;
}

export function ImportJobs({
  jobs,
  onRetry,
  onCancel,
  busyJobId,
  actionError,
}: {
  jobs: PersonalKnowledgeJobSummary[];
  onRetry: (jobId: string) => void;
  onCancel: (jobId: string) => void;
  busyJobId?: string | null;
  actionError?: string | null;
}) {
  const { t } = useTranslation();
  return (
    <div className="personal-kb-jobs">
      {actionError && (
        <div className="personal-kb-action-error" role="alert">
          {actionErrorLabel(actionError, t)}
        </div>
      )}
      {jobs.length === 0 ? (
        <EmptyBlock>{t('personalKnowledge.noJobs')}</EmptyBlock>
      ) : (
        jobs.map((job) => {
          const filename = String(job.metadata?.source_filename || t('personalKnowledge.untitledJob', 'Knowledge import'));
          const errorLabel = jobErrorLabel(job.error_code, t);
          const resultLabel = job.lifecycle_status === 'completed' ? jobResultLabel(job.result_status, t) : null;
          return (
            <div key={job.job_id} className="personal-kb-job-row">
              <div>
                <strong>{filename}</strong>
                <span>
                  {jobLifecycleLabel(job.lifecycle_status, t)}
                  {resultLabel ? ` · ${resultLabel}` : ''} · {t('personalKnowledge.attempts')} {job.attempt_count}/{job.max_attempts}
                </span>
                {errorLabel && <small>{errorLabel}</small>}
              </div>
              <span className="personal-kb-job-actions">
                {job.cancellable && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busyJobId === job.job_id}
                    onClick={() => onCancel(job.job_id)}
                  >
                    {t('personalKnowledge.cancel', 'Cancel')}
                  </button>
                )}
                {job.retryable && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busyJobId === job.job_id}
                    onClick={() => onRetry(job.job_id)}
                  >
                    <IconRefresh size={14} stroke={1.7} />
                    {t('personalKnowledge.retry')}
                  </button>
                )}
              </span>
            </div>
          );
        })
      )}
    </div>
  );
}

export function InboxPanel({
  title,
  markdown,
  url,
  selectedFile,
  jobs,
  jobsLoading,
  jobsError,
  busyJobId,
  actionError,
  intakeError,
  onTitleChange,
  onMarkdownChange,
  onUrlChange,
  onFileChange,
  onPasteSubmit,
  onFileSubmit,
  onUrlSubmit,
  onRetryJob,
  onCancelJob,
  onRetryJobsQuery,
  pastePending,
  filePending,
  urlPending,
}: {
  title: string;
  markdown: string;
  url: string;
  selectedFile: File | null;
  jobs: PersonalKnowledgeJobSummary[];
  jobsLoading: boolean;
  jobsError?: unknown;
  busyJobId?: string | null;
  actionError?: string | null;
  intakeError?: string | null;
  onTitleChange: (value: string) => void;
  onMarkdownChange: (value: string) => void;
  onUrlChange: (value: string) => void;
  onFileChange: (file: File | null) => void;
  onPasteSubmit: (event: FormEvent) => void;
  onFileSubmit: (event: FormEvent) => void;
  onUrlSubmit: (event: FormEvent) => void;
  onRetryJob: (jobId: string) => void;
  onCancelJob: (jobId: string) => void;
  onRetryJobsQuery: () => void;
  pastePending: boolean;
  filePending: boolean;
  urlPending: boolean;
}) {
  const { t } = useTranslation();
  const formatLabels: Record<(typeof importFormats)[number]['labelKey'], string> = {
    'personalKnowledge.formatPdf': t('personalKnowledge.formatPdf', 'PDF'),
    'personalKnowledge.formatDocx': t('personalKnowledge.formatDocx', 'Word / DOCX'),
    'personalKnowledge.formatMarkdown': t('personalKnowledge.formatMarkdown', 'Markdown'),
  };
  return (
    <section className="personal-kb-panel personal-kb-intake">
      <div className="personal-kb-panel-heading">
        <div>
          <h2>{t('personalKnowledge.inboxTitle')}</h2>
          <p>{t('personalKnowledge.inboxDesc')}</p>
        </div>
        <IconDatabase size={18} stroke={1.7} />
      </div>

      {intakeError && (
        <div className="personal-kb-action-error" role="alert">
          {actionErrorLabel(intakeError, t)}
        </div>
      )}

      <form className="personal-kb-upload-zone" onSubmit={onFileSubmit}>
        <label
          className="personal-kb-drop-target"
          onDrop={(event) => {
            event.preventDefault();
            onFileChange(event.dataTransfer.files?.[0] ?? null);
          }}
          onDragOver={(event) => event.preventDefault()}
        >
          <IconUpload size={18} stroke={1.7} />
          <strong>{t('personalKnowledge.dropOrChoose')}</strong>
          <span>{selectedFile ? selectedFile.name : t('personalKnowledge.dropHelper')}</span>
          <input
            type="file"
            onChange={(event) => onFileChange(event.target.files?.[0] ?? null)}
          />
        </label>
        <div className="personal-kb-format-grid">
          {importFormats.map((format) => (
            <span key={format.labelKey}>
              <strong>{formatLabels[format.labelKey]}</strong>
              <small>{format.helper}</small>
            </span>
          ))}
        </div>
        <button type="submit" className="btn btn-primary" disabled={!selectedFile || filePending}>
          {filePending ? t('personalKnowledge.importing') : t('personalKnowledge.importFile')}
        </button>
      </form>

      <form className="personal-kb-url-form" onSubmit={onUrlSubmit}>
        <div>
          <strong>{t('personalKnowledge.urlImport')}</strong>
          <span>{t('personalKnowledge.urlImportDesc')}</span>
        </div>
        <input
          value={url}
          onChange={(event) => onUrlChange(event.target.value)}
          placeholder="https://example.com/research"
        />
        <button type="submit" className="btn btn-secondary" disabled={!url.trim() || urlPending}>
          <IconWorld size={14} stroke={1.7} />
          {t('personalKnowledge.importUrl')}
        </button>
      </form>

      <form id="personal-kb-intake-form" onSubmit={onPasteSubmit} className="personal-kb-intake-form">
        <input
          value={title}
          onChange={(event) => onTitleChange(event.target.value)}
          placeholder={t('personalKnowledge.titlePlaceholder')}
        />
        <textarea
          value={markdown}
          onChange={(event) => onMarkdownChange(event.target.value)}
          placeholder={t('personalKnowledge.markdownPlaceholder')}
        />
        <div className="personal-kb-panel-actions">
          <button type="submit" className="btn btn-primary" disabled={!markdown.trim() || pastePending}>
            {pastePending ? t('common.saving', 'Saving...') : t('personalKnowledge.feed')}
          </button>
        </div>
      </form>

      <div className="personal-kb-subsection">
        <h3>{t('personalKnowledge.importJobs')}</h3>
        {jobsError ? (
          <PersonalKnowledgeQueryState error={jobsError} onRetry={onRetryJobsQuery} />
        ) : jobsLoading ? (
          <EmptyBlock>{t('common.loading', 'Loading...')}</EmptyBlock>
        ) : (
          <ImportJobs jobs={jobs} onRetry={onRetryJob} onCancel={onCancelJob} busyJobId={busyJobId} actionError={actionError} />
        )}
      </div>
    </section>
  );
}

export function GraphPanel({ graph }: { graph?: PersonalKnowledgeGraphSummary }) {
  const { t } = useTranslation();
  const entities = graph?.entities ?? [];
  const links = graph?.links ?? [];
  const assertions = graph?.assertions ?? [];
  return (
    <section className="personal-kb-panel">
      <div className="personal-kb-panel-heading">
        <div>
          <h2>{t('personalKnowledge.graph')}</h2>
          <p>{t('personalKnowledge.graphDesc')}</p>
        </div>
        <IconSitemap size={18} stroke={1.7} />
      </div>
      <div className="personal-kb-mini-grid">
        <span>{entities.length} {t('personalKnowledge.graphEntityUnit', 'people & topics')}</span>
        <span>{links.length} {t('personalKnowledge.graphLinkUnit', 'connections')}</span>
        <span>{assertions.length} {t('personalKnowledge.graphAssertionUnit', 'statements')}</span>
      </div>
      {entities.length === 0 ? (
        <EmptyBlock>{t('personalKnowledge.graphEmpty')}</EmptyBlock>
      ) : (
        <div className="personal-kb-graph-list">
          {entities.map((entity) => (
            <div key={entity.entity_id} className="personal-kb-graph-entity">
              <strong>{entity.canonical_name}</strong>
              <span>{t('personalKnowledge.entityTypeLabel', 'Type')}: {entity.entity_type} · {t('personalKnowledge.entityConfidenceLabel', 'Confidence')}: {Math.round(entity.confidence * 100)}%</span>
              {entity.description && <p>{entity.description}</p>}
              {entity.aliases.length > 0 && <code>{entity.aliases.join(', ')}</code>}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

type PersonalKnowledgeGrantPurpose = 'interactive_session' | 'autonomous_agent' | 'a2a_delegation' | 'subagent_delegation';
type PersonalKnowledgeSensitivityCeiling = 'PL1_public' | 'PL2_pii' | 'PL3_sensitive' | 'PL4_credential';

function defaultGrantExpiryLocal(): string {
  const expires = new Date(Date.now() + 60 * 60 * 1000);
  const local = new Date(expires.getTime() - expires.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

export function GrantsPanel({
  grants,
  granteeType,
  granteeId,
  permission,
  requesterUserId,
  sessionId,
  purpose,
  delegationId,
  sensitivityCeiling,
  expiresAt,
  onGranteeTypeChange,
  onGranteeIdChange,
  onPermissionChange,
  onRequesterUserIdChange,
  onSessionIdChange,
  onPurposeChange,
  onDelegationIdChange,
  onSensitivityCeilingChange,
  onExpiresAtChange,
  onCreate,
  onDelete,
  createPending,
  deletingGrantId,
}: {
  grants: PersonalKnowledgeGrantSummary[];
  granteeType: 'user' | 'agent';
  granteeId: string;
  permission: 'read' | 'search' | 'manage';
  requesterUserId: string;
  sessionId: string;
  purpose: PersonalKnowledgeGrantPurpose;
  delegationId: string;
  sensitivityCeiling: PersonalKnowledgeSensitivityCeiling;
  expiresAt: string;
  onGranteeTypeChange: (value: 'user' | 'agent') => void;
  onGranteeIdChange: (value: string) => void;
  onPermissionChange: (value: 'read' | 'search' | 'manage') => void;
  onRequesterUserIdChange: (value: string) => void;
  onSessionIdChange: (value: string) => void;
  onPurposeChange: (value: PersonalKnowledgeGrantPurpose) => void;
  onDelegationIdChange: (value: string) => void;
  onSensitivityCeilingChange: (value: PersonalKnowledgeSensitivityCeiling) => void;
  onExpiresAtChange: (value: string) => void;
  onCreate: (event: FormEvent) => void;
  onDelete: (grantId: string) => void;
  createPending: boolean;
  deletingGrantId?: string | null;
}) {
  const { t } = useTranslation();
  const delegatedPurpose = purpose === 'a2a_delegation' || purpose === 'subagent_delegation';
  const requiresSession = granteeType === 'agent' && purpose !== 'autonomous_agent';
  const createDisabled = !granteeId.trim()
    || createPending
    || (granteeType === 'agent' && !expiresAt)
    || (requiresSession && (!requesterUserId.trim() || !sessionId.trim()))
    || (delegatedPurpose && !delegationId.trim());
  return (
    <section className="personal-kb-panel">
      <div className="personal-kb-panel-heading">
        <div>
          <h2>{t('personalKnowledge.grants')}</h2>
          <p>{t('personalKnowledge.grantsDesc')}</p>
        </div>
        <IconShieldCheck size={18} stroke={1.7} />
      </div>
      <form className="personal-kb-grant-form" onSubmit={onCreate}>
        <select value={granteeType} onChange={(event) => onGranteeTypeChange(event.target.value as 'user' | 'agent')}>
          <option value="agent">{granteeTypeLabel('agent', t)}</option>
          <option value="user">{granteeTypeLabel('user', t)}</option>
        </select>
        <input
          value={granteeId}
          onChange={(event) => onGranteeIdChange(event.target.value)}
          placeholder={t('personalKnowledge.granteeIdPlaceholder', 'Agent or user ID')}
        />
        <select value={permission} onChange={(event) => onPermissionChange(event.target.value as 'read' | 'search' | 'manage')}>
          <option value="search">{grantPermissionLabel('search', t)}</option>
          <option value="read">{grantPermissionLabel('read', t)}</option>
          <option value="manage">{grantPermissionLabel('manage', t)}</option>
        </select>
        <select
          value={sensitivityCeiling}
          aria-label={t('personalKnowledge.sensitivityCeiling')}
          onChange={(event) => onSensitivityCeilingChange(event.target.value as PersonalKnowledgeSensitivityCeiling)}
        >
          <option value="PL1_public">{sensitivityLabel('PL1_public', t)}</option>
          <option value="PL2_pii">{sensitivityLabel('PL2_pii', t)}</option>
          <option value="PL3_sensitive">{sensitivityLabel('PL3_sensitive', t)}</option>
          <option value="PL4_credential">{sensitivityLabel('PL4_credential', t)}</option>
        </select>
        {granteeType === 'agent' && (
          <>
            <select
              value={purpose}
              aria-label={t('personalKnowledge.grantPurpose')}
              onChange={(event) => onPurposeChange(event.target.value as PersonalKnowledgeGrantPurpose)}
            >
              <option value="autonomous_agent">{grantPurposeLabel('autonomous_agent', t)}</option>
              <option value="interactive_session">{grantPurposeLabel('interactive_session', t)}</option>
              <option value="a2a_delegation">{grantPurposeLabel('a2a_delegation', t)}</option>
              <option value="subagent_delegation">{grantPurposeLabel('subagent_delegation', t)}</option>
            </select>
            {requiresSession && (
              <>
                <input
                  value={requesterUserId}
                  onChange={(event) => onRequesterUserIdChange(event.target.value)}
                  placeholder={t('personalKnowledge.requesterUserIdPlaceholder', 'Requesting user ID')}
                />
                <input
                  value={sessionId}
                  onChange={(event) => onSessionIdChange(event.target.value)}
                  placeholder={t('personalKnowledge.sessionIdPlaceholder', 'Bound session ID')}
                />
              </>
            )}
            {delegatedPurpose && (
              <input
                value={delegationId}
                onChange={(event) => onDelegationIdChange(event.target.value)}
                placeholder={t('personalKnowledge.delegationIdPlaceholder', 'Delegation ID')}
              />
            )}
            <label>
              <span>{t('personalKnowledge.grantExpiresAt')}</span>
              <input
                type="datetime-local"
                value={expiresAt}
                onChange={(event) => onExpiresAtChange(event.target.value)}
                required
              />
            </label>
          </>
        )}
        <button type="submit" className="btn btn-primary" disabled={createDisabled}>
          {t('personalKnowledge.createGrant')}
        </button>
      </form>
      <div className="personal-kb-grant-list">
        {grants.map((grant) => (
          <div key={grant.grant_id} className="personal-kb-grant-row">
            <div>
              <strong>{granteeTypeLabel(grant.grantee_type, t)}: {grant.grantee_id}</strong>
              <span>
                {grantPermissionLabel(grant.permission, t)} · {resourceTypeLabel(grant.resource_type, t)} · {sensitivityLabel(grant.sensitivity_ceiling, t)}
                {grant.purpose ? ` · ${grantPurposeLabel(grant.purpose, t)}` : ''}
                {grant.active ? '' : ` · ${t('personalKnowledge.revokedOrExpired')}`}
              </span>
              {grant.requester_user_id && <code>{t('personalKnowledge.grantMeta.requester', 'Requested by user')}: {grant.requester_user_id}</code>}
              {grant.session_id && <code>{t('personalKnowledge.grantMeta.session', 'Session')}: {grant.session_id}</code>}
              {grant.delegation_id && <code>{t('personalKnowledge.grantMeta.delegation', 'Delegation')}: {grant.delegation_id}</code>}
              {grant.expires_at && <code>{grant.expires_at}</code>}
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={deletingGrantId === grant.grant_id}
              onClick={() => onDelete(grant.grant_id)}
            >
              <IconTrash size={14} stroke={1.7} />
              {t('personalKnowledge.revoke')}
            </button>
          </div>
        ))}
        {grants.length === 0 && <EmptyBlock>{t('personalKnowledge.noGrants')}</EmptyBlock>}
      </div>
    </section>
  );
}

export function ProposalReviewPanel({
  proposals,
  busyProposalId,
  onDecision,
}: {
  proposals: PersonalKnowledgeProposalSummary[];
  busyProposalId: string | null;
  onDecision: (proposalId: string, decision: 'approve' | 'reject') => void;
}) {
  const { t } = useTranslation();
  return (
    <section className="personal-kb-panel">
      <div className="personal-kb-panel-heading">
        <div>
          <h2>{t('personalKnowledge.proposals')}</h2>
          <p>{t('personalKnowledge.proposalsDesc')}</p>
        </div>
        <IconShieldCheck size={18} stroke={1.7} />
      </div>
      <div className="personal-kb-proposal-list">
        {proposals.map((proposal) => (
          <article key={proposal.proposal_id} className="personal-kb-proposal">
            <div className="personal-kb-proposal-head">
              <div>
                <strong>{proposal.title}</strong>
                <span>{t('personalKnowledge.proposalSaveTo', 'Save to')}: {proposal.target_collection} · {sensitivityLabel(proposal.sensitivity, t)} · {proposalStatusLabel(proposal.status, t)}</span>
              </div>
              <span className="ui-chip">{policyOutcomeLabel(proposal.policy_outcome, t)}</span>
            </div>
            <p>{proposal.purpose}</p>
            <div className="personal-kb-preview-title">{t('personalKnowledge.proposalDiff')}</div>
            <pre className="personal-kb-diff" aria-label={t('personalKnowledge.proposalDiff')}>
              {proposal.diff_unified || proposal.content}
            </pre>
            <div className="personal-kb-proposal-evidence">
              <small>Agent · {proposal.proposed_by_agent_id}</small>
              <small>SHA-256 · {proposal.content_hash}</small>
              {proposal.baseline_revision_id && <small>baseline · {proposal.baseline_revision_id}</small>}
              {proposal.source_refs.map((ref) => <code key={ref}>{ref}</code>)}
            </div>
            {proposal.policy_reason_codes.length > 0 && (
              <small>{proposal.policy_reason_codes.join(' · ')}</small>
            )}
            {proposal.status === 'pending' && (
              <div className="personal-kb-detail-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busyProposalId === proposal.proposal_id}
                  onClick={() => onDecision(proposal.proposal_id, 'approve')}
                >
                  {t('personalKnowledge.approveProposal')}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={busyProposalId === proposal.proposal_id}
                  onClick={() => onDecision(proposal.proposal_id, 'reject')}
                >
                  {t('personalKnowledge.rejectProposal')}
                </button>
              </div>
            )}
          </article>
        ))}
        {proposals.length === 0 && (
          <EmptyBlock>{t('personalKnowledge.noProposals')}</EmptyBlock>
        )}
      </div>
    </section>
  );
}

export function RevisionHistory({
  revisions,
  busyVersion,
  onRollback,
}: {
  revisions: PersonalKnowledgeRevision[];
  busyVersion: number | null;
  onRollback: (version: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="personal-kb-revisions">
      <div className="personal-kb-preview-title">{t('personalKnowledge.revisionHistory')}</div>
      {revisions.map((revision, index) => (
        <div key={revision.id} className="personal-kb-revision-row">
          <div>
            <strong>{t('personalKnowledge.version')} {revision.version}</strong>
            <span>{revision.change_source}</span>
            {revision.change_message && <small>{revision.change_message}</small>}
          </div>
          {index > 0 && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={busyVersion === revision.version}
              onClick={() => onRollback(revision.version)}
            >
              {t('personalKnowledge.rollbackVersion')}
            </button>
          )}
        </div>
      ))}
      {revisions.length === 0 && <small>{t('personalKnowledge.noRevisions')}</small>}
    </div>
  );
}

export function DocumentDetail({
  document,
  onRebuild,
  onToggleAgentSearchable,
  onArchive,
  onRestore,
  rebuildPending,
  patchPending,
  restorePending,
  actionError,
  revisions,
  revisionsLoading,
  revisionsError,
  rollbackPendingVersion,
  onRollback,
  onRetryRevisions,
  onPromotionSubmitted,
}: {
  document?: PersonalKnowledgeDocumentDetail;
  onRebuild: (documentId: string) => void;
  onToggleAgentSearchable: (document: PersonalKnowledgeDocumentDetail) => void;
  onArchive: (documentId: string) => void;
  onRestore: (documentId: string) => void;
  rebuildPending: boolean;
  patchPending: boolean;
  restorePending: boolean;
  actionError?: string | null;
  revisions: PersonalKnowledgeRevision[];
  revisionsLoading: boolean;
  revisionsError?: unknown;
  rollbackPendingVersion: number | null;
  onRollback: (version: number) => void;
  onRetryRevisions: () => void;
  onPromotionSubmitted?: (info: { documentKey: string; title: string; area: string }) => void;
}) {
  const { t } = useTranslation();
  const imagePreview = sourceImagePreview(document);
  const imagePreviewQuery = useQuery({
    queryKey: ['personal-knowledge-source-preview', document?.document_id],
    queryFn: () => knowledgeApi.myPersonalDocumentSourcePreview(document?.document_id ?? ''),
    enabled: !!document && !!imagePreview,
    staleTime: 5 * 60 * 1000,
    retry: 1,
  });
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!imagePreviewQuery.data || typeof URL === 'undefined') {
      setImagePreviewUrl(null);
      return undefined;
    }
    const objectUrl = URL.createObjectURL(imagePreviewQuery.data);
    setImagePreviewUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [imagePreviewQuery.data]);

  if (!document) {
    return (
      <aside className="personal-kb-detail">
        <EmptyBlock>{t('personalKnowledge.selectDocument')}</EmptyBlock>
      </aside>
    );
  }

  // A 200 detail body missing the required segments array is a backend
  // contract violation; degrade the preview instead of crashing the page.
  const segments = Array.isArray(document.segments) ? document.segments : [];

  return (
    <aside className="personal-kb-detail">
      <div className="personal-kb-detail-head">
        <div>
          <span className="personal-kb-eyebrow">{sensitivityLabel(document.sensitivity, t)}</span>
          <h2>{document.title}</h2>
        </div>
        <span className="ui-chip">{documentStatusLabel(document.status, t)}</span>
      </div>
      {imagePreview && (
        <div className="personal-kb-source-preview">
          <div className="personal-kb-preview-title">{t('personalKnowledge.sourceImagePreview')}</div>
          {imagePreviewUrl ? (
            <img src={imagePreviewUrl} alt={imagePreview.filename} />
          ) : imagePreviewQuery.isError ? (
            <PersonalKnowledgeQueryState
              error={imagePreviewQuery.error}
              onRetry={() => void imagePreviewQuery.refetch()}
            />
          ) : (
            <div className="personal-kb-source-preview-placeholder">
              {t('personalKnowledge.sourceImagePreviewLoading')}
            </div>
          )}
          <small>{imagePreview.filename}</small>
        </div>
      )}
      <div className="personal-kb-preview">
        <div className="personal-kb-preview-title">{t('personalKnowledge.mdPreview')}</div>
        {segments.slice(0, 6).map((segment) => (
          <div key={segment.segment_id} className="personal-kb-segment">
            <span>
              #{segment.position + 1} {segment.heading_path.join(' / ')} · {segment.token_count} tok
            </span>
            <p>{segment.content}</p>
          </div>
        ))}
      </div>
      {revisionsError ? (
        <PersonalKnowledgeQueryState error={revisionsError} onRetry={onRetryRevisions} />
      ) : revisionsLoading ? (
        <EmptyBlock>{t('common.loading', 'Loading...')}</EmptyBlock>
      ) : (
        <RevisionHistory
          revisions={revisions}
          busyVersion={rollbackPendingVersion}
          onRollback={onRollback}
        />
      )}
      <div className="personal-kb-detail-actions">
        {actionError && (
          <div className="personal-kb-action-error" role="alert">
            {actionErrorLabel(actionError, t)}
          </div>
        )}
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={rebuildPending}
          onClick={() => onRebuild(document.document_id)}
        >
          <IconRefresh size={14} stroke={1.7} />
          {t('personalKnowledge.rebuildIndex')}
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={patchPending}
          onClick={() => onToggleAgentSearchable(document)}
        >
          {document.agent_searchable
            ? t('personalKnowledge.blockAgentSearch')
            : t('personalKnowledge.allowAgentSearch')}
        </button>
        {document.status === 'archived' ? (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={restorePending}
            onClick={() => onRestore(document.document_id)}
          >
            {t('personalKnowledge.restore', 'Restore')}
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={patchPending}
            onClick={() => onArchive(document.document_id)}
          >
            {t('personalKnowledge.archive')}
          </button>
        )}
        {document.status === 'ready' && (
          <PersonalKnowledgePromotionCard
            documentKey={document.document_id}
            documentTitle={document.title}
            onSubmitted={onPromotionSubmitted}
          />
        )}
      </div>
    </aside>
  );
}

export default function PersonalKnowledge() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const activeTab: LibraryTab = parseLibraryTab(searchParams.get('tab'));

  const [openedDocumentId, setOpenedDocumentId] = useState<string | null>(null);
  const [promotingDoc, setPromotingDoc] = useState<PersonalKnowledgeDocumentSummary | null>(null);
  const [recentSubmissions, setRecentSubmissions] = useState<Record<string, { title: string; area: string }>>({});
  const [freshDocumentIds, setFreshDocumentIds] = useState<Set<string>>(() => new Set());
  const [submittedNotice, setSubmittedNotice] = useState(false);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [activeSearch, setActiveSearch] = useState('');

  const [uploadOpen, setUploadOpen] = useState(false);
  const [grantsOpen, setGrantsOpen] = useState(false);

  const [title, setTitle] = useState('');
  const [markdown, setMarkdown] = useState('');
  const [url, setUrl] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);

  const [granteeType, setGranteeType] = useState<'user' | 'agent'>('agent');
  const [granteeId, setGranteeId] = useState('');
  const [grantPermission, setGrantPermission] = useState<'read' | 'search' | 'manage'>('search');
  const [grantRequesterUserId, setGrantRequesterUserId] = useState('');
  const [grantSessionId, setGrantSessionId] = useState('');
  const [grantPurpose, setGrantPurpose] = useState<PersonalKnowledgeGrantPurpose>('autonomous_agent');
  const [grantDelegationId, setGrantDelegationId] = useState('');
  const [grantSensitivityCeiling, setGrantSensitivityCeiling] = useState<PersonalKnowledgeSensitivityCeiling>('PL3_sensitive');
  const [grantExpiresAt, setGrantExpiresAt] = useState(defaultGrantExpiryLocal);
  const [deletingGrantId, setDeletingGrantId] = useState<string | null>(null);

  const [busyProposalId, setBusyProposalId] = useState<string | null>(null);
  const [rollbackPendingVersion, setRollbackPendingVersion] = useState<number | null>(null);
  const [jobActionError, setJobActionError] = useState<string | null>(null);
  const [documentActionError, setDocumentActionError] = useState<string | null>(null);
  const [intakeActionError, setIntakeActionError] = useState<string | null>(null);

  // Core queries
  const agentsQuery = useQuery({
    queryKey: ['agents'],
    queryFn: () => agentApi.list(),
  });
  const agents = agentsQuery.data ?? [];
  const agentsKey = agents.map((agent) => agent.id).join(',');

  const deliverablesQuery = useQuery({
    queryKey: ['v3-library-deliverables', agentsKey],
    queryFn: () => collectColleagueDeliverables(agents, t('assistant.title', 'My Assistant')),
    enabled: activeTab === 'results' && agents.length > 0,
  });

  const documentsQuery = useQuery({
    queryKey: ['personal-knowledge-documents'],
    queryFn: () => knowledgeApi.myPersonalDocuments(),
  });
  const documents = documentsQuery.data?.documents ?? [];

  const proposalsQuery = useQuery({
    queryKey: ['personal-knowledge-proposals'],
    queryFn: () => knowledgeApi.myPersonalProposals(),
  });
  const proposals = proposalsQuery.data?.proposals ?? [];
  const pendingProposalCount = useMemo(
    () => proposals.filter((item) => item.status === 'pending').length,
    [proposals],
  );

  const jobsQuery = useQuery({
    queryKey: ['personal-knowledge-import-jobs'],
    queryFn: () => knowledgeApi.myPersonalImportJobs(),
    enabled: activeTab === 'mine' || uploadOpen,
    refetchInterval: (query) => {
      const rows = (query.state.data as { jobs?: PersonalKnowledgeJobSummary[] } | undefined)?.jobs ?? [];
      return rows.some((job) => job.lifecycle_status === 'queued' || job.lifecycle_status === 'running')
        ? 3000
        : false;
    },
  });
  const jobs = jobsQuery.data?.jobs ?? [];

  const intakesQuery = useQuery({
    queryKey: ['company-knowledge-promotion-intakes'],
    queryFn: () => companyKnowledgeApi.listIntakes(),
    enabled: activeTab === 'mine' || activeTab === 'company',
    retry: false,
  });
  const intakes = intakesQuery.data ?? [];

  const companyLibraryQuery = useQuery({
    queryKey: ['company-knowledge-library'],
    queryFn: () => companyKnowledgeApi.listLibrary(),
    enabled: activeTab === 'company' || activeTab === 'mine',
    retry: false,
  });

  const companySearchQuery = useQuery({
    queryKey: ['company-knowledge-search', activeSearch],
    queryFn: () => companyKnowledgeApi.searchLibrary(activeSearch),
    enabled: activeTab === 'company' && activeSearch.trim().length > 0,
  });

  const personalSearchQuery = useQuery({
    queryKey: ['personal-knowledge-search', activeSearch],
    queryFn: () => knowledgeApi.myPersonalSearch(activeSearch, 8),
    enabled: activeTab === 'mine' && activeSearch.trim().length > 0,
  });

  const grantsQuery = useQuery({
    queryKey: ['personal-knowledge-grants'],
    queryFn: () => knowledgeApi.myPersonalGrants(),
    enabled: grantsOpen,
  });

  const detailQuery = useQuery({
    queryKey: ['personal-knowledge-document', openedDocumentId],
    queryFn: () => knowledgeApi.myPersonalDocument(openedDocumentId as string),
    enabled: Boolean(openedDocumentId),
  });

  const revisionsQuery = useQuery({
    queryKey: ['personal-knowledge-revisions', openedDocumentId],
    queryFn: () => knowledgeApi.myPersonalDocumentRevisions(openedDocumentId as string),
    enabled: Boolean(openedDocumentId),
  });

  const invalidatePersonalKb = () => {
    void queryClient.invalidateQueries({ queryKey: ['personal-knowledge-documents'] });
    void queryClient.invalidateQueries({ queryKey: ['personal-knowledge-import-jobs'] });
    void queryClient.invalidateQueries({ queryKey: ['personal-knowledge-proposals'] });
    void queryClient.invalidateQueries({ queryKey: ['personal-knowledge-search'] });
    if (openedDocumentId) {
      void queryClient.invalidateQueries({ queryKey: ['personal-knowledge-document', openedDocumentId] });
      void queryClient.invalidateQueries({ queryKey: ['personal-knowledge-revisions', openedDocumentId] });
    }
  };

  // Refresh read models when an import job reaches a terminal state
  const terminalSignature = jobs
    .filter((job) => job.lifecycle_status !== 'queued' && job.lifecycle_status !== 'running')
    .map((job) => `${job.job_id}:${job.lifecycle_status}:${job.result_status ?? ''}`)
    .sort()
    .join('|');
  const previousTerminalSignatureRef = useRef<string | null>(null);
  useEffect(() => {
    const previous = previousTerminalSignatureRef.current;
    previousTerminalSignatureRef.current = terminalSignature;
    if (previous === null || previous === terminalSignature) return;
    invalidatePersonalKb();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [terminalSignature]);

  const markFresh = (documentId: string) => {
    setFreshDocumentIds((prev) => {
      const next = new Set(prev);
      next.add(documentId);
      return next;
    });
  };

  const ingestMutation = useMutation({
    mutationFn: () =>
      knowledgeApi.myPersonalIngest({
        title: title.trim() || t('personalKnowledge.untitled'),
        markdown,
        source_kind: 'paste',
        source_uri: 'browser://knowledge/personal',
        agent_searchable: true,
        sensitivity: 'internal',
      }),
    onMutate: () => setIntakeActionError(null),
    onSuccess: (result) => {
      setTitle('');
      setMarkdown('');
      setIntakeActionError(null);
      markFresh(result.document_id);
      setUploadOpen(false);
      invalidatePersonalKb();
    },
    onError: (error) => setIntakeActionError(actionErrorCode(error)),
  });

  const importFileMutation = useMutation({
    mutationFn: (file: File) =>
      knowledgeApi.myPersonalImportFile(file, {
        title: title.trim() || file.name,
        sensitivity: 'internal',
      }),
    onMutate: () => setIntakeActionError(null),
    onSuccess: (result) => {
      setSelectedFile(null);
      setIntakeActionError(null);
      markFresh(result.document_id);
      invalidatePersonalKb();
    },
    onError: (error) => setIntakeActionError(actionErrorCode(error)),
  });

  const importUrlMutation = useMutation({
    mutationFn: () =>
      knowledgeApi.myPersonalImportUrl({
        url: url.trim(),
        title: title.trim() || undefined,
        sensitivity: 'internal',
      }),
    onMutate: () => setIntakeActionError(null),
    onSuccess: (result) => {
      setUrl('');
      setIntakeActionError(null);
      markFresh(result.document_id);
      invalidatePersonalKb();
    },
    onError: (error) => setIntakeActionError(actionErrorCode(error)),
  });

  const retryMutation = useMutation({
    mutationFn: (jobId: string) => knowledgeApi.myPersonalRetryImportJob(jobId),
    onMutate: () => setJobActionError(null),
    onSuccess: () => {
      setBusyJobId(null);
      setJobActionError(null);
      invalidatePersonalKb();
    },
    onError: (error) => {
      setBusyJobId(null);
      setJobActionError(actionErrorCode(error));
    },
  });

  const cancelJobMutation = useMutation({
    mutationFn: (jobId: string) => knowledgeApi.myPersonalCancelImportJob(jobId),
    onMutate: () => setJobActionError(null),
    onSuccess: () => {
      setBusyJobId(null);
      setJobActionError(null);
      invalidatePersonalKb();
    },
    onError: (error) => {
      setBusyJobId(null);
      setJobActionError(actionErrorCode(error));
    },
  });

  const patchMutation = useMutation({
    mutationFn: ({ documentId, body }: { documentId: string; body: { agent_searchable?: boolean; status?: string } }) =>
      knowledgeApi.myPersonalPatchDocument(documentId, body),
    onMutate: () => setDocumentActionError(null),
    onSuccess: () => {
      setDocumentActionError(null);
      invalidatePersonalKb();
    },
    onError: (error) => setDocumentActionError(actionErrorCode(error)),
  });

  const restoreMutation = useMutation({
    mutationFn: (documentId: string) => knowledgeApi.myPersonalRestoreDocument(documentId),
    onMutate: () => setDocumentActionError(null),
    onSuccess: () => {
      setDocumentActionError(null);
      invalidatePersonalKb();
    },
    onError: (error) => setDocumentActionError(actionErrorCode(error)),
  });

  const rebuildMutation = useMutation({
    mutationFn: (documentId: string) => knowledgeApi.myPersonalRebuildDocument(documentId),
    onMutate: () => setDocumentActionError(null),
    onSuccess: () => {
      setDocumentActionError(null);
      invalidatePersonalKb();
    },
    onError: (error) => setDocumentActionError(actionErrorCode(error)),
  });

  const retryIntakeMutation = useMutation({
    mutationFn: (intakeKey: string) => companyKnowledgeApi.retryIntake(intakeKey),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['company-knowledge-promotion-intakes'] });
    },
  });

  const createGrantMutation = useMutation({
    mutationFn: () => {
      const request: PersonalKnowledgeGrantRequest = {
        resource_type: 'scope',
        grantee_type: granteeType,
        grantee_id: granteeId.trim(),
        permission: grantPermission,
        sensitivity_ceiling: grantSensitivityCeiling,
      };
      if (granteeType === 'agent') {
        request.purpose = grantPurpose;
        request.expires_at = new Date(grantExpiresAt).toISOString();
        if (grantPurpose !== 'autonomous_agent') {
          request.requester_user_id = grantRequesterUserId.trim();
          request.session_id = grantSessionId.trim();
        }
        if (grantPurpose === 'a2a_delegation' || grantPurpose === 'subagent_delegation') {
          request.delegation_id = grantDelegationId.trim();
        }
      }
      return knowledgeApi.myPersonalCreateGrant(request);
    },
    onSuccess: () => {
      setGranteeId('');
      setGrantRequesterUserId('');
      setGrantSessionId('');
      setGrantDelegationId('');
      setGrantExpiresAt(defaultGrantExpiryLocal());
      void queryClient.invalidateQueries({ queryKey: ['personal-knowledge-grants'] });
    },
  });

  const deleteGrantMutation = useMutation({
    mutationFn: (grantId: string) => knowledgeApi.myPersonalDeleteGrant(grantId),
    onSuccess: () => {
      setDeletingGrantId(null);
      void queryClient.invalidateQueries({ queryKey: ['personal-knowledge-grants'] });
    },
    onError: () => setDeletingGrantId(null),
  });

  const decideProposalMutation = useMutation({
    mutationFn: ({ proposalId, decision }: { proposalId: string; decision: 'approve' | 'reject' }) =>
      knowledgeApi.myPersonalDecideProposal(proposalId, {
        decision,
        reason: decision === 'approve' ? 'Owner approved in Library.' : 'Owner dismissed in Library.',
      }),
    onSuccess: (proposal) => {
      setBusyProposalId(null);
      if (proposal?.document_id) markFresh(proposal.document_id);
      invalidatePersonalKb();
    },
    onError: () => setBusyProposalId(null),
  });

  const rollbackMutation = useMutation({
    mutationFn: ({ documentId, version }: { documentId: string; version: number }) =>
      knowledgeApi.myPersonalRollbackDocument(documentId, version),
    onSuccess: () => {
      setRollbackPendingVersion(null);
      invalidatePersonalKb();
    },
    onError: () => setRollbackPendingVersion(null),
  });

  const handleSearchSubmit = (event: FormEvent) => {
    event.preventDefault();
    const normalized = searchInput.trim();
    if (!normalized) return;
    if (normalized === activeSearch) {
      if (activeTab === 'mine') void personalSearchQuery.refetch();
      if (activeTab === 'company') void companySearchQuery.refetch();
      return;
    }
    setActiveSearch(normalized);
  };

  const clearSearch = () => {
    setSearchInput('');
    setActiveSearch('');
  };

  const isSearching =
    (activeTab === 'mine' && personalSearchQuery.isFetching)
    || (activeTab === 'company' && companySearchQuery.isFetching);

  const handlePromotionSubmitted = (info: { documentKey: string; title: string; area: string }) => {
    setPromotingDoc(null);
    setSubmittedNotice(true);
    setRecentSubmissions((prev) => ({
      ...prev,
      [info.documentKey]: { title: info.title, area: info.area },
    }));
    void queryClient.invalidateQueries({ queryKey: ['company-knowledge-promotion-intakes'] });
  };

  const navItems: Array<{ key: LibraryTab; label: string; icon: ReactNode; count?: number }> = [
    { key: 'results', label: t('v3Library.tabs.results', 'Results'), icon: <IconFileText size={16} stroke={1.75} /> },
    { key: 'mine', label: t('v3Library.tabs.mine', 'My files'), icon: <IconBooks size={16} stroke={1.75} /> },
    {
      key: 'pending',
      label: t('v3Library.tabs.pending', 'Waiting for you'),
      icon: <IconClock size={16} stroke={1.75} />,
      count: pendingProposalCount,
    },
    { key: 'company', label: t('v3Library.tabs.company', 'Company knowledge'), icon: <IconBook2 size={16} stroke={1.75} /> },
  ];

  const companyDocsToRender =
    activeTab === 'company' && activeSearch
      ? companySearchQuery.data?.results ?? []
      : companyLibraryQuery.data?.documents ?? [];
  const companyActiveQuery = activeTab === 'company' && activeSearch ? companySearchQuery : companyLibraryQuery;

  return (
    <section className="v3-lib-place" aria-label={t('v3Library.title', 'Library')}>
      <header className="v3-lib-head">
        <Link
          to="/"
          className="ui-icon-btn"
          aria-label={t('v3Library.backToChat', 'Back to chat')}
        >
          <IconChevronLeft size={17} stroke={1.75} />
        </Link>
        <span className="v3-lib-title">
          <b>{t('v3Library.title', 'Library')}</b>
        </span>
        <span className="v3-lib-tools">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-expanded={searchOpen}
            onClick={() => setSearchOpen((value) => !value)}
          >
            <IconSearch size={15} stroke={1.75} />
            {t('v3Library.search', 'Search')}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setUploadOpen(true)}
          >
            <IconUpload size={15} stroke={1.75} />
            {t('v3Library.upload', 'Upload')}
          </button>
        </span>
      </header>

      <div className="v3-lib-body">
        <nav className="v3-lib-nav" aria-label={t('v3Library.navLabel', 'Library sections')}>
          {navItems.map((item) => (
            <Link
              key={item.key}
              to={`/knowledge?tab=${item.key}`}
              aria-current={activeTab === item.key ? 'page' : undefined}
              className="v3-lib-nav-link"
            >
              <span className="v3-lib-nav-ic" aria-hidden="true">{item.icon}</span>
              <span>{item.label}</span>
              {item.count !== undefined && (
                <CountBadge count={item.count} className="v3-lib-nav-count" />
              )}
            </Link>
          ))}
        </nav>

        <div className="v3-lib-main">
          {searchOpen && (
            <form
              className="v3-lib-search-bar"
              role="search"
              aria-label={t('personalKnowledge.searchLabel', 'Search Personal Knowledge')}
              onSubmit={handleSearchSubmit}
            >
              <IconSearch size={15} stroke={1.75} className="v3-lib-muted-ic" aria-hidden="true" />
              <input
                className="v3-lib-search-input"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder={
                  activeTab === 'company'
                    ? t('v3Library.company.searchPlaceholder', 'Search company policies, playbooks, and guides…')
                    : t('personalKnowledge.searchPlaceholder', 'Search your documents and notes...')
                }
              />
              {(searchInput || activeSearch) && (
                <button
                  type="button"
                  className="ui-icon-btn ui-icon-btn-sm"
                  aria-label={t('v3Library.clearSearch', 'Clear search')}
                  onClick={clearSearch}
                >
                  <IconX size={14} stroke={1.75} />
                </button>
              )}
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={!searchInput.trim() || isSearching}
              >
                {isSearching
                  ? t('personalKnowledge.searching', 'Searching...')
                  : t('personalKnowledge.searchAction', 'Search')}
              </button>
            </form>
          )}

          {activeTab === 'results' && (
            <LibraryResultsTab
              agents={agents}
              deliverables={deliverablesQuery.data ?? []}
              isLoading={agentsQuery.isLoading || deliverablesQuery.isLoading}
              personalDocuments={documents}
              filterQuery={searchInput}
              onSavedToMine={(documentId) => {
                markFresh(documentId);
                invalidatePersonalKb();
              }}
            />
          )}

          {activeTab === 'mine' && (
            documentsQuery.isError ? (
              <div className="v3-lib-col">
                <PersonalKnowledgeQueryState
                  error={documentsQuery.error}
                  onRetry={() => void documentsQuery.refetch()}
                />
              </div>
            ) : documentsQuery.isLoading ? (
              <div className="v3-lib-col" data-testid="personal-knowledge-loading">
                <div className="v3-lib-list">
                  <div className="v3-lib-empty-row">{t('common.loading', 'Loading...')}</div>
                </div>
              </div>
            ) : (
              <LibraryMineTab
                documents={documents}
                intakes={intakes}
                companyDocuments={companyLibraryQuery.data?.documents ?? []}
                recentSubmissions={recentSubmissions}
                freshDocumentIds={freshDocumentIds}
                submittedNotice={submittedNotice}
                jobs={jobs}
                activeSearch={activeSearch}
                searchResults={personalSearchQuery.data?.results ?? []}
                searchLoading={personalSearchQuery.isLoading}
                searchError={personalSearchQuery.isError ? personalSearchQuery.error : null}
                onRetrySearch={() => void personalSearchQuery.refetch()}
                onOpenDocument={(id) => setOpenedDocumentId(id)}
                onPromoteDocument={(doc) => setPromotingDoc(doc)}
                onRetryIntake={(intakeKey) => retryIntakeMutation.mutate(intakeKey)}
                onArchiveDocument={(documentId) =>
                  patchMutation.mutate({ documentId, body: { status: 'archived' } })
                }
                onRestoreDocument={(documentId) => restoreMutation.mutate(documentId)}
                onOpenUpload={() => setUploadOpen(true)}
                onOpenGrants={() => setGrantsOpen(true)}
              />
            )
          )}

          {activeTab === 'pending' && (
            <LibraryPendingTab
              agents={agents}
              proposals={proposals}
              isLoading={proposalsQuery.isLoading}
              error={proposalsQuery.isError ? proposalsQuery.error : null}
              busyProposalId={busyProposalId}
              filterQuery={searchInput}
              onDecision={(proposalId, decision) => {
                setBusyProposalId(proposalId);
                decideProposalMutation.mutate({ proposalId, decision });
              }}
              onRetry={() => void proposalsQuery.refetch()}
            />
          )}

          {activeTab === 'company' && (
            <LibraryCompanyTab
              documents={companyDocsToRender}
              isLoading={companyActiveQuery.isLoading}
              error={companyActiveQuery.isError ? companyActiveQuery.error : null}
              onRetry={() => void companyActiveQuery.refetch()}
              intakes={intakes}
              personalDocuments={documents}
            />
          )}
        </div>
      </div>

      {openedDocumentId && (
        <div
          className="v3-lib-drawer-overlay"
          role="presentation"
          onClick={() => setOpenedDocumentId(null)}
        >
          <div
            className="v3-lib-drawer v3-lib-detail-drawer"
            role="dialog"
            aria-modal="true"
            aria-label={detailQuery.data?.title || t('v3Library.tabs.mine', 'My files')}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="v3-lib-drawer-head">
              <IconFileText size={16} stroke={1.75} className="v3-lib-muted-ic" aria-hidden="true" />
              <b>{detailQuery.data?.title || t('v3Library.tabs.mine', 'My files')}</b>
              <button
                type="button"
                className="ui-icon-btn"
                aria-label={t('v3Library.close', 'Close')}
                onClick={() => setOpenedDocumentId(null)}
              >
                <IconX size={16} stroke={1.75} />
              </button>
            </div>
            <div className="v3-lib-drawer-body">
              {detailQuery.isError ? (
                <PersonalKnowledgeQueryState
                  error={detailQuery.error}
                  onRetry={() => void detailQuery.refetch()}
                />
              ) : detailQuery.isLoading ? (
                <EmptyBlock>{t('common.loading', 'Loading...')}</EmptyBlock>
              ) : (
                <DocumentDetail
                  document={detailQuery.data}
                  onRebuild={(documentId) => rebuildMutation.mutate(documentId)}
                  onToggleAgentSearchable={(doc) =>
                    patchMutation.mutate({
                      documentId: doc.document_id,
                      body: { agent_searchable: !doc.agent_searchable },
                    })
                  }
                  onArchive={(documentId) =>
                    patchMutation.mutate({ documentId, body: { status: 'archived' } })
                  }
                  onRestore={(documentId) => restoreMutation.mutate(documentId)}
                  rebuildPending={rebuildMutation.isPending}
                  patchPending={patchMutation.isPending}
                  restorePending={restoreMutation.isPending}
                  actionError={documentActionError}
                  revisions={revisionsQuery.data?.revisions ?? []}
                  revisionsLoading={revisionsQuery.isLoading}
                  revisionsError={revisionsQuery.isError ? revisionsQuery.error : undefined}
                  rollbackPendingVersion={rollbackPendingVersion}
                  onRetryRevisions={() => void revisionsQuery.refetch()}
                  onRollback={(version) => {
                    setRollbackPendingVersion(version);
                    rollbackMutation.mutate({ documentId: openedDocumentId, version });
                  }}
                  onPromotionSubmitted={(info) => {
                    setOpenedDocumentId(null);
                    handlePromotionSubmitted(info);
                  }}
                />
              )}
            </div>
          </div>
        </div>
      )}

      {promotingDoc && (
        <PersonalKnowledgePromotionModal
          documentKey={promotingDoc.document_id}
          documentTitle={promotingDoc.title}
          onClose={() => setPromotingDoc(null)}
          onSubmitted={handlePromotionSubmitted}
        />
      )}

      {uploadOpen && (
        <LibraryUploadModal
          title={title}
          markdown={markdown}
          url={url}
          selectedFile={selectedFile}
          jobs={jobs}
          jobsLoading={jobsQuery.isLoading}
          jobsError={jobsQuery.isError ? jobsQuery.error : undefined}
          busyJobId={busyJobId}
          jobActionError={jobActionError}
          intakeError={intakeActionError}
          pastePending={ingestMutation.isPending}
          filePending={importFileMutation.isPending}
          urlPending={importUrlMutation.isPending}
          onTitleChange={setTitle}
          onMarkdownChange={setMarkdown}
          onUrlChange={setUrl}
          onFileChange={setSelectedFile}
          onPasteSubmit={(event) => {
            event.preventDefault();
            if (markdown.trim()) ingestMutation.mutate();
          }}
          onFileSubmit={(event) => {
            event.preventDefault();
            if (selectedFile) importFileMutation.mutate(selectedFile);
          }}
          onUrlSubmit={(event) => {
            event.preventDefault();
            if (url.trim()) importUrlMutation.mutate();
          }}
          onRetryJob={(jobId) => {
            setBusyJobId(jobId);
            retryMutation.mutate(jobId);
          }}
          onCancelJob={(jobId) => {
            setBusyJobId(jobId);
            cancelJobMutation.mutate(jobId);
          }}
          onRetryJobsQuery={() => void jobsQuery.refetch()}
          onClose={() => setUploadOpen(false)}
          renderImportJobs={(props) => <ImportJobs {...props} />}
          errorLabel={(code) => actionErrorLabel(code, t)}
        />
      )}

      {grantsOpen && (
        <div
          className="v3-promo-overlay"
          role="presentation"
          onClick={() => setGrantsOpen(false)}
        >
          <div
            className="v3-promo-modal v3-grants-modal"
            role="dialog"
            aria-modal="true"
            aria-label={t('v3Library.mine.grantsTitle', 'Access for scheduled tasks & colleagues')}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="v3-promo-head">
              <IconShieldCheck size={17} stroke={1.75} className="v3-promo-head-ic" aria-hidden="true" />
              <b>{t('v3Library.mine.grantsTitle', 'Access for scheduled tasks & colleagues')}</b>
              <button
                type="button"
                className="ui-icon-btn"
                aria-label={t('v3Library.close', 'Close')}
                onClick={() => setGrantsOpen(false)}
              >
                <IconX size={17} stroke={1.75} />
              </button>
            </div>
            {grantsQuery.isError ? (
              <PersonalKnowledgeQueryState
                error={grantsQuery.error}
                onRetry={() => void grantsQuery.refetch()}
              />
            ) : grantsQuery.isLoading ? (
              <EmptyBlock>{t('common.loading', 'Loading...')}</EmptyBlock>
            ) : (
              <GrantsPanel
                grants={grantsQuery.data?.grants ?? []}
                granteeType={granteeType}
                granteeId={granteeId}
                permission={grantPermission}
                requesterUserId={grantRequesterUserId}
                sessionId={grantSessionId}
                purpose={grantPurpose}
                delegationId={grantDelegationId}
                sensitivityCeiling={grantSensitivityCeiling}
                expiresAt={grantExpiresAt}
                onGranteeTypeChange={setGranteeType}
                onGranteeIdChange={setGranteeId}
                onPermissionChange={setGrantPermission}
                onRequesterUserIdChange={setGrantRequesterUserId}
                onSessionIdChange={setGrantSessionId}
                onPurposeChange={setGrantPurpose}
                onDelegationIdChange={setGrantDelegationId}
                onSensitivityCeilingChange={setGrantSensitivityCeiling}
                onExpiresAtChange={setGrantExpiresAt}
                onCreate={(event) => {
                  event.preventDefault();
                  if (granteeId.trim()) createGrantMutation.mutate();
                }}
                onDelete={(grantId) => {
                  setDeletingGrantId(grantId);
                  deleteGrantMutation.mutate(grantId);
                }}
                createPending={createGrantMutation.isPending}
                deletingGrantId={deletingGrantId}
              />
            )}
          </div>
        </div>
      )}
    </section>
  );
}
