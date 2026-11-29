import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { IconUpload, IconWorld, IconX } from '@tabler/icons-react';

import type { PersonalKnowledgeJobSummary } from '../../api/domains/knowledge';
import PersonalKnowledgeQueryState from '../../components/PersonalKnowledgeQueryState';
import Tabs from '../../components/ui/Tabs';

type UploadMode = 'file' | 'url' | 'note';

export default function LibraryUploadModal({
  title,
  markdown,
  url,
  selectedFile,
  jobs,
  jobsLoading,
  jobsError,
  busyJobId,
  jobActionError,
  intakeError,
  pastePending,
  filePending,
  urlPending,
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
  onClose,
  renderImportJobs,
  errorLabel,
}: {
  title: string;
  markdown: string;
  url: string;
  selectedFile: File | null;
  jobs: PersonalKnowledgeJobSummary[];
  jobsLoading: boolean;
  jobsError?: unknown;
  busyJobId?: string | null;
  jobActionError?: string | null;
  intakeError?: string | null;
  pastePending: boolean;
  filePending: boolean;
  urlPending: boolean;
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
  onClose: () => void;
  renderImportJobs: (props: {
    jobs: PersonalKnowledgeJobSummary[];
    onRetry: (jobId: string) => void;
    onCancel: (jobId: string) => void;
    busyJobId?: string | null;
    actionError?: string | null;
  }) => ReactNode;
  errorLabel: (code: string | null) => string;
}) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<UploadMode>('file');

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div className="v3-promo-overlay" role="presentation" onClick={onClose}>
      <div
        className="v3-promo-modal v3-upload-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('v3Library.mine.uploadModalTitle', 'Upload to My files')}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="v3-promo-head">
          <IconUpload size={17} stroke={1.75} className="v3-promo-head-ic" aria-hidden="true" />
          <b>{t('v3Library.mine.uploadModalTitle', 'Upload to My files')}</b>
          <button
            type="button"
            className="ui-icon-btn"
            aria-label={t('v3Library.close', 'Close')}
            onClick={onClose}
          >
            <IconX size={17} stroke={1.75} />
          </button>
        </div>

        <p className="v3-promo-intro">
          {t('v3Library.mine.uploadModalIntro', 'Only you and colleagues helping you can read these files. Files belong to the company and hand over if you leave.',
          )}
        </p>

        {intakeError && (
          <div className="personal-kb-action-error" role="alert">
            {errorLabel(intakeError)}
          </div>
        )}

        <Tabs
          value={mode}
          onChange={setMode}
          aria-label={t('v3Library.mine.uploadModalTitle', 'Upload to My files')}
          items={[
            { value: 'file', label: t('v3Library.mine.uploadTabFile', 'Upload file') },
            { value: 'url', label: t('v3Library.mine.uploadTabUrl', 'Web URL') },
            { value: 'note', label: t('v3Library.mine.uploadTabNote', 'Write a note') },
          ]}
        />

        {mode === 'file' && (
          <form className="v3-promo-form" onSubmit={onFileSubmit}>
            <label
              className="v3-lib-drop"
              onDrop={(event) => {
                event.preventDefault();
                onFileChange(event.dataTransfer.files?.[0] ?? null);
              }}
              onDragOver={(event) => event.preventDefault()}
            >
              <IconUpload size={20} stroke={1.75} className="v3-lib-muted-ic" aria-hidden="true" />
              <span className="v3-lib-drop-copy">
                <b>{selectedFile ? selectedFile.name : t('v3Library.mine.dropTitle', 'Drop a file here, or choose one')}</b>
                <span className="v3-lib-meta">
                  {t('v3Library.mine.dropHint', 'Supports PDF, Word (DOCX), Markdown, and plain text')}
                </span>
              </span>
              <span className="btn btn-sm">{t('v3Library.mine.chooseFile', 'Choose file')}</span>
              <input
                type="file"
                className="v3-lib-file-input"
                onChange={(event) => onFileChange(event.target.files?.[0] ?? null)}
              />
            </label>
            <div className="v3-promo-actions">
              <button type="button" className="btn" onClick={onClose}>
                {t('v3Library.promotion.cancel', 'Cancel')}
              </button>
              <button type="submit" className="btn btn-primary" disabled={!selectedFile || filePending}>
                {filePending
                  ? t('personalKnowledge.importing', 'Importing')
                  : t('v3Library.mine.submitUpload', 'Upload')}
              </button>
            </div>
          </form>
        )}

        {mode === 'url' && (
          <form className="v3-promo-form" onSubmit={onUrlSubmit}>
            <label className="v3-promo-field">
              <span className="v3-promo-label">{t('personalKnowledge.urlImport', 'URL import')}</span>
              <input
                className="v3-lib-text-input"
                value={url}
                onChange={(event) => onUrlChange(event.target.value)}
                placeholder="https://example.com/article"
              />
            </label>
            <div className="v3-promo-actions">
              <button type="button" className="btn" onClick={onClose}>
                {t('v3Library.promotion.cancel', 'Cancel')}
              </button>
              <button type="submit" className="btn btn-primary" disabled={!url.trim() || urlPending}>
                <IconWorld size={14} stroke={1.75} />
                {t('personalKnowledge.importUrl', 'Import URL')}
              </button>
            </div>
          </form>
        )}

        {mode === 'note' && (
          <form className="v3-promo-form" onSubmit={onPasteSubmit}>
            <label className="v3-promo-field">
              <span className="v3-promo-label">{t('v3Library.mine.noteTitlePlaceholder', 'Give this note a title')}</span>
              <input
                className="v3-lib-text-input"
                value={title}
                onChange={(event) => onTitleChange(event.target.value)}
                placeholder={t('v3Library.mine.noteTitlePlaceholder', 'Give this note a title')}
              />
            </label>
            <label className="v3-promo-field">
              <span className="v3-promo-label">{t('v3Library.mine.noteBodyPlaceholder', 'Paste or write content…')}</span>
              <textarea
                className="v3-promo-input"
                rows={4}
                value={markdown}
                onChange={(event) => onMarkdownChange(event.target.value)}
                placeholder={t('v3Library.mine.noteBodyPlaceholder', 'Paste or write content…')}
              />
            </label>
            <div className="v3-promo-actions">
              <button type="button" className="btn" onClick={onClose}>
                {t('v3Library.promotion.cancel', 'Cancel')}
              </button>
              <button type="submit" className="btn btn-primary" disabled={!markdown.trim() || pastePending}>
                {pastePending
                  ? t('common.saving', 'Saving…')
                  : t('v3Library.mine.saveNote', 'Save to My files')}
              </button>
            </div>
          </form>
        )}

        <div className="v3-upload-jobs">
          <div className="v3-lib-sec-head">
            <h3>{t('personalKnowledge.importJobs', 'Import jobs')}</h3>
          </div>
          {jobsError ? (
            <PersonalKnowledgeQueryState error={jobsError} onRetry={onRetryJobsQuery} />
          ) : jobsLoading ? (
            <div className="v3-lib-empty-row">{t('common.loading', 'Loading...')}</div>
          ) : (
            renderImportJobs({
              jobs,
              onRetry: onRetryJob,
              onCancel: onCancelJob,
              busyJobId,
              actionError: jobActionError,
            })
          )}
        </div>
      </div>
    </div>
  );
}
