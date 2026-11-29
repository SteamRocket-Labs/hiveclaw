import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  IconBookmark,
  IconCheck,
  IconDots,
  IconFileText,
  IconRefresh,
  IconSend,
  IconShieldCheck,
  IconUpload,
  IconWorld,
} from '@tabler/icons-react';

import type { CompanyKnowledgeIntake } from '../../api/domains/companyKnowledge';
import type {
  PersonalKnowledgeDocumentSummary,
  PersonalKnowledgeJobSummary,
  PersonalKnowledgeSearchResult,
} from '../../api/domains/knowledge';
import PersonalKnowledgeQueryState from '../../components/PersonalKnowledgeQueryState';
import {
  companyAreaLabel,
  formatLibraryDate,
  groupPersonalDocuments,
  matchDocumentPromotion,
} from './libraryHelpers';

function docIcon(sourceKind: string) {
  if (sourceKind === 'paste') return <IconBookmark size={16} stroke={1.75} />;
  if (sourceKind === 'link' || sourceKind === 'url') return <IconWorld size={16} stroke={1.75} />;
  return <IconFileText size={16} stroke={1.75} />;
}

function sourceText(sourceKind: string, t: ReturnType<typeof useTranslation>['t']): string {
  switch (sourceKind) {
    case 'paste':
      return t('v3Library.mine.sources.paste', 'Your note');
    case 'link':
    case 'url':
      return t('v3Library.mine.sources.link', 'Saved link');
    case 'upload':
      return t('v3Library.mine.sources.upload', 'Uploaded file');
    case 'chat_attachment':
      return t('v3Library.mine.sources.chat_attachment', 'Shared in chat');
    case 'agent':
      return t('v3Library.mine.sources.agent', 'Saved with a colleague');
    default:
      return t('v3Library.mine.sources.other', 'Saved item');
  }
}

function statusCue(status: string, t: ReturnType<typeof useTranslation>['t']): string | null {
  if (status === 'ready') return null;
  if (status === 'queued') return t('personalKnowledge.documentStatus.queued', 'Queued');
  if (status === 'degraded') return t('personalKnowledge.documentStatus.degraded', 'Partially indexed');
  if (status === 'failed') return t('personalKnowledge.documentStatus.failed', 'Failed');
  if (status === 'archived') return t('personalKnowledge.documentStatus.archived', 'Archived');
  return t('personalKnowledge.documentStatus.unknown', 'Status unavailable');
}

function RowMenu({
  doc,
  canPromote,
  busy,
  onOpen,
  onPromote,
  onRemove,
  onRestore,
}: {
  doc: PersonalKnowledgeDocumentSummary;
  canPromote: boolean;
  busy: boolean;
  onOpen: () => void;
  onPromote: () => void;
  onRemove: () => void;
  onRestore: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: MouseEvent) => {
      if (hostRef.current && !hostRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={hostRef} className="v3-lib-menu-host">
      <button
        type="button"
        className="ui-icon-btn"
        aria-label={t('v3Library.more', 'More')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <IconDots size={17} stroke={1.75} />
      </button>
      {open && (
        <div className="v3-lib-menu" role="menu">
          <button
            type="button"
            role="menuitem"
            className="v3-lib-menu-item"
            onClick={() => {
              setOpen(false);
              onOpen();
            }}
          >
            {t('v3Library.mine.open', 'Open')}
          </button>
          {canPromote && (
            <button
              type="button"
              role="menuitem"
              className="v3-lib-menu-item"
              onClick={() => {
                setOpen(false);
                onPromote();
              }}
            >
              {t('v3Library.mine.submitToCompany', 'Submit to company knowledge')}
            </button>
          )}
          {doc.status === 'archived' ? (
            <button
              type="button"
              role="menuitem"
              className="v3-lib-menu-item"
              disabled={busy}
              onClick={() => {
                if (busy) return;
                setOpen(false);
                onRestore();
              }}
            >
              {t('v3Library.mine.restore', 'Restore')}
            </button>
          ) : (
            <button
              type="button"
              role="menuitem"
              className="v3-lib-menu-item is-danger"
              disabled={busy}
              onClick={() => {
                if (busy) return;
                setOpen(false);
                onRemove();
              }}
            >
              {t('v3Library.mine.remove', 'Remove')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default function LibraryMineTab({
  documents,
  intakes,
  recentSubmissions,
  freshDocumentIds,
  submittedNotice,
  jobs,
  activeSearch,
  searchResults,
  searchLoading,
  searchError,
  busyDocumentId,
  rowErrors,
  errorLabel,
  onRetrySearch,
  onOpenDocument,
  onPromoteDocument,
  onRetryIntake,
  onArchiveDocument,
  onRestoreDocument,
  onOpenUpload,
  onOpenGrants,
}: {
  documents: PersonalKnowledgeDocumentSummary[];
  intakes: CompanyKnowledgeIntake[];
  recentSubmissions: Record<string, { title: string; area: string }>;
  freshDocumentIds: Set<string>;
  submittedNotice: boolean;
  jobs: PersonalKnowledgeJobSummary[];
  activeSearch: string;
  searchResults: PersonalKnowledgeSearchResult[];
  searchLoading: boolean;
  searchError: unknown;
  busyDocumentId?: string | null;
  rowErrors?: Record<string, string>;
  errorLabel?: (code: string | null) => string;
  onRetrySearch: () => void;
  onOpenDocument: (documentId: string) => void;
  onPromoteDocument: (doc: PersonalKnowledgeDocumentSummary) => void;
  onRetryIntake: (intakeKey: string) => void;
  onArchiveDocument: (documentId: string) => void;
  onRestoreDocument: (documentId: string) => void;
  onOpenUpload: () => void;
  onOpenGrants: () => void;
}) {
  const { t } = useTranslation();
  const grouped = groupPersonalDocuments(documents);
  const activeCount = grouped.saved.length + grouped.chat.length + grouped.uploads.length;
  const attentionJobs = jobs.filter(
    (job) =>
      job.lifecycle_status === 'queued'
      || job.lifecycle_status === 'running'
      || job.lifecycle_status === 'failed',
  );

  const renderDocRow = (doc: PersonalKnowledgeDocumentSummary) => {
    const promo = matchDocumentPromotion(doc, intakes, recentSubmissions);
    const isFresh = freshDocumentIds.has(doc.document_id) && !promo;
    const canPromote = doc.status === 'ready' && promo?.state !== 'in_review';
    const extraStatus = statusCue(doc.status, t);
    const subParts = [
      sourceText(doc.source_kind, t),
      doc.segment_count > 0
        ? `${doc.segment_count} ${t('personalKnowledge.segmentUnit', { count: doc.segment_count })}`
        : null,
      extraStatus,
    ].filter(Boolean);
    const dateLabel = formatLibraryDate(doc.updated_at || doc.created_at);
    const isBusy = busyDocumentId === doc.document_id;
    const rowError = rowErrors?.[doc.document_id] ?? null;

    return (
      <div
        key={doc.document_id}
        className={`v3-lib-row${doc.status === 'archived' ? ' is-muted' : ''}${rowError ? ' has-row-error' : ''}`}
        aria-busy={isBusy || undefined}
      >
        <span className="v3-lib-row-ic" aria-hidden="true">
          {docIcon(doc.source_kind)}
        </span>
        <button
          type="button"
          className="v3-lib-row-main v3-lib-row-trigger"
          onClick={() => onOpenDocument(doc.document_id)}
        >
          <b>{doc.title}</b>
          <span className="v3-lib-row-sub">{subParts.join(' · ')}</span>
          {dateLabel && <span className="v3-lib-meta">{dateLabel}</span>}
        </button>
        <div className="v3-lib-row-end">
          {promo?.state === 'published' && (
            <span className="v3-lib-pill ok">
              {t('v3Library.mine.published', 'Published · {{area}}', {
                area: companyAreaLabel(promo.area, t),
              })}
            </span>
          )}
          {promo?.state === 'in_review' && (
            <span className="v3-lib-pill line">
              {t('v3Library.mine.inReview', 'In review · {{area}}', {
                area: companyAreaLabel(promo.area, t),
              })}
            </span>
          )}
          {promo?.state === 'changes_requested' && (
            <span className="v3-lib-pill warn">
              {t('v3Library.mine.promotionStatus.changes_requested', 'Changes requested')}
            </span>
          )}
          {promo?.state === 'rejected' && (
            <span className="v3-lib-pill bad">
              {t('v3Library.mine.promotionStatus.rejected', 'Not approved')}
            </span>
          )}
          {promo?.state === 'publish_failed' && (
            <span className="v3-lib-pill bad">
              {t('v3Library.mine.promotionStatus.publish_failed', 'Publish failed; admin will retry')}
            </span>
          )}
          {promo?.state === 'withdrawn' && (
            <span className="v3-lib-pill line">
              {t('v3Library.mine.promotionStatus.withdrawn', 'Withdrawn')}
            </span>
          )}
          {promo?.state === 'retired' && (
            <span className="v3-lib-pill line">
              {t('v3Library.mine.promotionStatus.retired', 'Retired')}
            </span>
          )}
          {promo?.state === 'retry_required' && promo.intakeKey && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onRetryIntake(promo.intakeKey as string)}
            >
              <IconRefresh size={13} stroke={1.75} />
              {t('v3Library.mine.retrySubmission', 'Retry submission')}
            </button>
          )}
          {isFresh && (
            <>
              <span className="v3-lib-pill line">{t('v3Library.mine.justSaved', 'Just saved')}</span>
              {canPromote && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onPromoteDocument(doc)}
                >
                  <IconSend size={13} stroke={1.75} />
                  {t('v3Library.mine.submitToCompany', 'Submit to company knowledge')}
                </button>
              )}
            </>
          )}
          <RowMenu
            doc={doc}
            canPromote={canPromote}
            busy={isBusy}
            onOpen={() => onOpenDocument(doc.document_id)}
            onPromote={() => onPromoteDocument(doc)}
            onRemove={() => onArchiveDocument(doc.document_id)}
            onRestore={() => onRestoreDocument(doc.document_id)}
          />
        </div>
        {rowError && (
          <div className="v3-lib-row-error" role="alert">
            {errorLabel ? errorLabel(rowError) : rowError}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="v3-lib-col">
      <div className="v3-lib-pg-title">
        <h2>{t('v3Library.mine.title', 'My files')}</h2>
        <p>
          {t('v3Library.mine.intro', 'Files you uploaded and notes saved with colleagues. Only you and the colleagues helping you can see them.',
          )}
        </p>
      </div>

      {submittedNotice && (
        <div className="v3-lib-receipt" role="status">
          <IconCheck size={15} stroke={1.8} aria-hidden="true" />
          <span>
            {t('v3Library.mine.submittedNotice', 'Submitted. Waiting for a company administrator to review. Nothing is shared with others before approval.')}
          </span>
        </div>
      )}

      {attentionJobs.length > 0 && (
        <div className="v3-lib-inline-banner">
          <span>
            {t('v3Library.mine.importJobsActive', '{{count}} import job(s) in progress or needing attention', {
              count: attentionJobs.length,
            })}
          </span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenUpload}>
            {t('v3Library.mine.viewImportJobs', 'View import jobs')}
          </button>
        </div>
      )}

      {activeSearch && (
        searchError ? (
          <PersonalKnowledgeQueryState error={searchError} onRetry={onRetrySearch} />
        ) : searchLoading ? (
          <div className="v3-lib-list">
            <div className="v3-lib-empty-row">{t('common.loading', 'Loading...')}</div>
          </div>
        ) : (
          <section className="v3-lib-sec">
            <div className="v3-lib-sec-head">
              <h3>{t('personalKnowledge.searchResults', 'Search results')}</h3>
            </div>
            {searchResults.length === 0 ? (
              <div className="v3-lib-list">
                <div className="v3-lib-empty-row">
                  {t('v3Library.mine.searchEmpty', 'No results for "{{query}}". Try different words, or click Upload above to add more files.', {
                    query: activeSearch,
                  })}
                </div>
              </div>
            ) : (
              <div className="v3-lib-list">
                {searchResults.map((hit) => (
                  <button
                    key={hit.segment_id}
                    type="button"
                    className="v3-lib-row v3-lib-row-btn"
                    onClick={() => onOpenDocument(hit.document_id)}
                  >
                    <span className="v3-lib-row-ic" aria-hidden="true">
                      <IconFileText size={16} stroke={1.75} />
                    </span>
                    <span className="v3-lib-row-main">
                      <b>{hit.title}</b>
                      {hit.heading_path.length > 0 && (
                        <span className="v3-lib-meta">{hit.heading_path.join(' / ')}</span>
                      )}
                      <span className="v3-lib-row-sub">{hit.snippet}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>
        )
      )}

      {activeCount === 0 ? (
        <div className="v3-lib-list">
          <div className="v3-lib-empty-row v3-lib-empty-action">
            <span>
              {t('v3Library.mine.empty', 'No files yet. Click Upload above or share a file with a colleague in chat.',
              )}
            </span>
            <button type="button" className="btn btn-sm" onClick={onOpenUpload}>
              <IconUpload size={14} stroke={1.75} />
              {t('v3Library.upload', 'Upload')}
            </button>
          </div>
        </div>
      ) : (
        <>
          {grouped.saved.length > 0 && (
            <section className="v3-lib-sec">
              <div className="v3-lib-sec-head">
                <h3>{t('v3Library.mine.sections.saved', 'Saved notes')}</h3>
              </div>
              <div className="v3-lib-list">{grouped.saved.map(renderDocRow)}</div>
            </section>
          )}

          {grouped.chat.length > 0 && (
            <section className="v3-lib-sec">
              <div className="v3-lib-sec-head">
                <h3>{t('v3Library.mine.sections.chat', 'Shared in chat')}</h3>
                <p>
                  {t('v3Library.mine.sections.chatDesc', 'Files you send colleagues in chat are saved here automatically so you can always find the original. Remove any you don\'t need.',
                  )}
                </p>
              </div>
              <div className="v3-lib-list">{grouped.chat.map(renderDocRow)}</div>
            </section>
          )}

          {grouped.uploads.length > 0 && (
            <section className="v3-lib-sec">
              <div className="v3-lib-sec-head">
                <h3>{t('v3Library.mine.sections.uploads', 'Uploaded by you')}</h3>
              </div>
              <div className="v3-lib-list">{grouped.uploads.map(renderDocRow)}</div>
            </section>
          )}
        </>
      )}

      {grouped.archived.length > 0 && (
        <section className="v3-lib-sec">
          <div className="v3-lib-sec-head">
            <h3>{t('v3Library.mine.sections.archived', 'Removed (recoverable)')}</h3>
            <p>
              {t('v3Library.mine.sections.archivedDesc', 'Removed items stay archived so you can restore them anytime.')}
            </p>
          </div>
          <div className="v3-lib-list">{grouped.archived.map(renderDocRow)}</div>
        </section>
      )}

      <div className="v3-lib-foot-bar">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenGrants}>
          <IconShieldCheck size={14} stroke={1.75} />
          {t('v3Library.mine.grantsLink', 'Access grants')}
        </button>
      </div>
    </div>
  );
}
