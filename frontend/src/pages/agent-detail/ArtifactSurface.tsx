import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconChevronDown, IconDownload, IconExternalLink, IconFileText, IconX } from '@tabler/icons-react';

import MarkdownRenderer from '../../components/MarkdownRenderer';
import { fileApi, type ResourceAuthorityOptions } from '../../api/domains/files';
import { officeApi } from '../../api/domains/office';
import { saveBlob } from '../../utils/authenticatedResource';
import { showAppToast } from '../../components/AppDialogs';
import { agentChatMessageRunId, type AgentChatMessage, type ChatArtifactPart } from './chatRuntime';
import AgentWorkspaceSection from './AgentWorkspaceSection';
import ArtifactContinuation, { type ArtifactContinuationContext } from './ArtifactContinuation';
import OriginalUploadAction from './OriginalUploadAction';
import PersonalSaveNote from './PersonalSaveNote';
import type { FileEditorState } from '../../components/FileBrowser';
import HtmlArtifactPreview from './HtmlArtifactPreview';
import './ArtifactContinuation.css';
import './v3Cards.css';
import { useArtifactVersions, type ArtifactVersionOption } from './useArtifactVersions';
import { formatArtifactSize, getEffectiveArtifactPreviewKind, isPendingEmptyArtifactPreview,
  isUserFacingDeliveryArtifact, artifactWorkspaceAgentId, versionFailure, versionFailureText, type VersionFailure, type ArtifactDeliveryContext } from './artifactPresentation';
export { formatArtifactSize, getEffectiveArtifactPreviewKind, getArtifactOpenMode, isPendingEmptyArtifactPreview,
  isUserFacingDeliveryArtifact, artifactWorkspaceAgentId, shortArtifactAgentId, artifactContributorLabel } from './artifactPresentation';
export type { ArtifactOpenMode, ArtifactDeliveryContext } from './artifactPresentation';

type Translate = ReturnType<typeof useTranslation>['t'];

function artifactTypeLabel(artifact: ChatArtifactPart, t: Translate, language?: string): string {
  if (artifact.source !== 'human_input' && getEffectiveArtifactPreviewKind(artifact) === 'html') {
    return t('agent.chat.artifacts.preview', 'Preview');
  }
  const extension = artifact.name.split('.').pop()?.toLowerCase();
  const raw = artifact.previewKind || (artifact.source === 'human_input' ? extension : undefined);
  if (!raw) return '';
  const kind = extension === 'csv' ? 'csv' : ['md', 'markdown'].includes(raw) ? 'markdown' : raw;
  const fallback = language?.startsWith('en') ? raw : t('agent.chat.artifacts.fileTypes.other', 'File');
  return t(`agent.chat.artifacts.fileTypes.${kind}`, fallback);
}

export type ArtifactPreviewState = {
  artifact: ChatArtifactPart;
  content?: string;
  url?: string;
  loading?: boolean;
  error?: string;
  usingSnapshot?: boolean;
  workspaceChanged?: boolean;
  legacyCurrentFileFallback?: boolean;
};

export async function loadOfficeArtifactPreview(
  artifact: ChatArtifactPart,
  artifactAgentId: string,
  authority?: ResourceAuthorityOptions,
): Promise<ArtifactPreviewState> {
  const blob = artifact.id
    ? await officeApi.getArtifactPreview(artifactAgentId, artifact.id, authority)
    : await officeApi.getWorkspacePreview(artifactAgentId, artifact.path, authority);
  const usingSnapshot = Boolean(artifact.id && (artifact.snapshotStoragePath || artifact.snapshotHash));
  return {
    artifact,
    url: URL.createObjectURL(blob),
    usingSnapshot,
    legacyCurrentFileFallback: Boolean(artifact.id && !usingSnapshot),
  };
}

export async function downloadChatArtifact(
  artifact: ChatArtifactPart,
  artifactAgentId: string,
  authority: ResourceAuthorityOptions | undefined,
  t: Translate,
): Promise<void> {
  try {
    const blob = artifact.id
      ? await fileApi.downloadArtifact(artifactAgentId, artifact.id, authority)
      : await fileApi.download(artifactAgentId, artifact.path, authority);
    saveBlob(blob, artifact.name);
  } catch (error) {
    showAppToast(t('agent.chat.artifacts.downloadFailed', 'Download failed: {{message}}', {
      message: error instanceof Error ? error.message : String(error),
    }), 'error');
  }
}

export function ArtifactPreviewPanel({
  preview,
  agentId,
  workspaceAuthority,
  onWorkspaceAuthorityDenied,
  onClose,
  onDismiss,
  onRetry,
  onDownload,
  continuation,
  messages = [],
  viewerUserId,
  t,
}: {
  preview: ArtifactPreviewState;
  agentId?: string;
  workspaceAuthority?: ResourceAuthorityOptions;
  onWorkspaceAuthorityDenied?: (error: unknown) => void;
  onClose: () => void;
  /** The member pressed close. onClose alone also fires when a newer revision replaces the preview, which is not their choice. */
  onDismiss?: () => void;
  onRetry?: () => void;
  onDownload?: () => void;
  continuation?: ArtifactContinuationContext;
  messages?: AgentChatMessage[];
  /** Lets the canvas offer the member's own uploaded original. */
  viewerUserId?: string;
  t: Translate;
}) {
  const previewKind = getEffectiveArtifactPreviewKind(preview.artifact);
  const isSvg = preview.artifact.mimeType?.split(';')[0].trim().toLowerCase() === 'image/svg+xml'
    || [preview.artifact.name, preview.artifact.path].some(value => value.toLowerCase().endsWith('.svg'));
  const workspaceAgentId = artifactWorkspaceAgentId(preview.artifact, agentId);
  const fileIdentity = `${workspaceAgentId}:${preview.artifact.path}:${workspaceAuthority?.operatorView ? workspaceAuthority.reason : 'owner'}`;
  const [openedFile, setOpenedFile] = useState<string | null>(null);
  const [showCurrent, setShowCurrent] = useState(false);
  const currentFileOpen = openedFile === fileIdentity && showCurrent;
  const canOpenCurrent = workspaceAgentId && preview.artifact.path.startsWith('workspace/') && ['markdown', 'text', 'office'].includes(previewKind);
  const [editor, setEditor] = useState<{ identity: string; version: string; state: FileEditorState } | null>(null);
  const keepDraft = editor?.identity === fileIdentity && (editor.state.dirty || editor.state.busy || editor.state.unavailable);
  const finishedRuns = new Set(messages.filter(message => message.sessionItem?.kind === 'run' && message.sessionItem.terminal)
    .map(agentChatMessageRunId));
  const currentRevision = messages.filter(message => message.eventStatus === 'success' && finishedRuns.has(agentChatMessageRunId(message))
    && message.artifacts?.some(artifact => artifact.source === 'workspace_write' && artifact.path === preview.artifact.path
      && artifactWorkspaceAgentId(artifact, agentId) === workspaceAgentId)).at(-1)?.id;
  const editorIdentity = keepDraft ? editor.version : `${fileIdentity}:${preview.artifact.id}:${preview.artifact.snapshotHash}`;
  const editorChanged = useCallback((state: FileEditorState) => setEditor({ identity: fileIdentity, version: editorIdentity, state }), [fileIdentity, editorIdentity]);
  const currentEditor = editor?.identity === fileIdentity && editor.version === editorIdentity ? editor.state : null;
  const observedRevision = useRef({ preview, revision: currentRevision });
  useEffect(() => {
    if (observedRevision.current.preview !== preview) {
      observedRevision.current = { preview, revision: currentRevision };
    } else if (currentRevision && observedRevision.current.revision !== currentRevision && !currentEditor?.dirty && !currentEditor?.busy) {
      observedRevision.current = { preview, revision: currentRevision };
      onClose();
    }
  }, [preview, currentRevision, currentEditor?.dirty, currentEditor?.busy, onClose]);
  const continuationBlocked = Boolean(currentEditor && (currentEditor.dirty || currentEditor.busy || currentEditor.unavailable));
  const showPendingEmptyPreview = isPendingEmptyArtifactPreview(
    preview.artifact,
    preview.content,
    preview.loading,
    preview.error,
  );
  const pendingEmptyPreview = (
    <div
      style={{
        border: '1px dashed var(--border-subtle)',
        borderRadius: '7px',
        padding: '14px',
        color: 'var(--text-tertiary)',
        fontSize: '12px',
        lineHeight: 1.6,
        background: 'var(--bg-primary)',
      }}
    >
      {t(
        'agent.chat.artifacts.emptyPending',
        'This file is empty for now. Its content will appear here after the session permission is approved or the write finishes.',
      )}
    </div>
  );
  const versionEnabled = Boolean(workspaceAgentId && preview.artifact.path.startsWith('workspace/')
    && ['markdown', 'text', 'html'].includes(previewKind));
  const versionOptions = useArtifactVersions({ agentId: workspaceAgentId || undefined, path: preview.artifact.path,
    contentHash: preview.artifact.contentHash, enabled: versionEnabled, authority: workspaceAuthority });
  const [versionId, setVersionId] = useState('');
  const [versionBody, setVersionBody] = useState<{ id: string; content: string | null; failure?: VersionFailure } | null>(null);
  const authorityReason = workspaceAuthority?.operatorView ? workspaceAuthority.reason : undefined;
  useEffect(() => { setVersionId(''); setVersionBody(null); }, [fileIdentity, preview.artifact.id, preview.artifact.snapshotHash]);
  useEffect(() => {
    if (!versionId || !workspaceAgentId) return undefined;
    let live = true;
    fileApi.readVersion(workspaceAgentId, preview.artifact.path, versionId,
      authorityReason ? { operatorView: true, reason: authorityReason } : undefined)
      .then((version) => { if (live) setVersionBody({ id: versionId, content: version.content }); })
      .catch((error) => { if (live) setVersionBody({ id: versionId, content: null, failure: versionFailure(error) }); });
    return () => { live = false; };
  }, [versionId, workspaceAgentId, preview.artifact.path, authorityReason]);
  const versionLoading = Boolean(versionId) && versionBody?.id !== versionId;
  const versionFailed = Boolean(versionId) && versionBody?.id === versionId && versionBody.content === null;
  const versionFailedText = versionFailureText(versionBody?.failure, t);
  // A failed version shows one Open current file (the panel's; the footer's steps aside), and none when the file is gone or
  // access is refused, since reading it or continuing from it would fail the same way.
  const noCurrentFile = versionFailed && (versionBody?.failure === 'gone' || versionBody?.failure === 'access');
  const failureOpensCurrent = Boolean(canOpenCurrent) && !noCurrentFile;
  const footerOpensCurrent = Boolean(canOpenCurrent) && !versionFailed;
  const openCurrent = () => { setVersionId(''); setOpenedFile(fileIdentity); setShowCurrent(true); }; // clears the selected version too
  const shownContent = versionId && versionBody?.id === versionId && versionBody.content !== null
    ? versionBody.content : preview.content;
  const versionLabel = (option: ArtifactVersionOption) => option.number !== null
    ? t('v3Cards.canvas.versionLabel', 'Version {{number}} · {{time}}', {
      number: option.number, time: formatVersionTime(option.createdAt) })
    : t('v3Cards.canvas.delivered', 'This delivery');
  // A lone version still says which one the card delivered (design: "Version 1 · 09:19"); an unnumbered lone delivery has nothing to say.
  const showVersions = !currentFileOpen && versionOptions.length > 0 && (versionOptions.length > 1 || versionOptions[0].number !== null);
  const hasOriginal = Boolean(viewerUserId && (preview.artifact.originalUpload
    ? preview.artifact.originalUpload.ownerUserId === viewerUserId : preview.artifact.source === 'human_input'));
  const downloadShown = async () => {
    if (versionId && workspaceAgentId) {
      try {
        saveBlob(await fileApi.downloadVersion(workspaceAgentId, preview.artifact.path, versionId,
          authorityReason ? { operatorView: true, reason: authorityReason } : undefined), preview.artifact.name);
      } catch (error) {
        showAppToast(t('agent.chat.artifacts.downloadFailed', 'Download failed: {{message}}', {
          message: versionFailureText(versionFailure(error), t) }), 'error');
      }
      return;
    }
    onDownload?.();
  };
  const caption = currentFileOpen
    ? t('agent.chat.artifacts.currentFile', 'Current workspace file')
    : preview.usingSnapshot
      ? t('agent.chat.artifacts.snapshotPreview', 'Previewing saved session snapshot')
      : preview.legacyCurrentFileFallback
        ? t('agent.chat.artifacts.legacyCurrentFilePreview', 'Previewing current workspace file; no delivery snapshot exists')
        : t('agent.chat.artifacts.preview', 'Preview');
  return (
    <aside
      data-testid="session-artifact-preview-inspector"
      className="v3c-canvas"
      aria-label={preview.artifact.name}
    >
      <section data-testid="session-artifact-inspector">
        <div className="v3c-canvas-head">
          <IconFileText size={16} aria-hidden="true" />
          {/* No title attribute: the preview frame owns title={name}, and a second match breaks the frame lookups. The aside carries the full name as its label. */}
          <div className="v3c-canvas-title">{preview.artifact.name}</div>
          {showVersions && (
            <span className="v3c-sel">
              <select aria-label={t('v3Cards.canvas.version', 'Version')} value={versionId}
                onChange={(event) => setVersionId(event.target.value)}>
                {versionOptions.map((option) => <option key={option.id || 'delivered'} value={option.id}>{versionLabel(option)}</option>)}
              </select>
              <IconChevronDown aria-hidden="true" />
            </span>
          )}
          {preview.url && previewKind !== 'office' && !isSvg && (
            <a
              href={preview.url}
              target="_blank"
              rel="noreferrer"
              className="v3c-icon-btn"
              title={t('agent.chat.artifacts.openInNewTab', 'Open in new tab')}
              aria-label={t('agent.chat.artifacts.openInNewTab', 'Open in new tab')}
            >
              <IconExternalLink size={16} />
            </a>
          )}
          {onDownload && !currentFileOpen && !versionFailed && !versionLoading && (
            <button
              type="button"
              className="v3c-icon-btn"
              onClick={() => void downloadShown()}
              aria-label={`${t('agent.chat.artifacts.download', 'Download')} ${preview.artifact.name}`}
              title={t('agent.chat.artifacts.download', 'Download')}
            >
              <IconDownload size={16} />
            </button>
          )}
          <button
            type="button"
            className="v3c-icon-btn"
            onClick={onDismiss ?? onClose}
            aria-label={t('common.close', 'Close')}
            title={t('common.close', 'Close')}
          >
            <IconX size={16} />
          </button>
        </div>
        <div className="v3c-canvas-body">
          <p className="v3c-canvas-note">
            {caption}
            {preview.workspaceChanged ? ` · ${t('agent.chat.artifacts.workspaceChanged', 'Workspace file changed after delivery')}` : ''}
          </p>
          {openedFile === fileIdentity && workspaceAgentId && (
            <div hidden={!currentFileOpen}>
              <AgentWorkspaceSection key={editorIdentity} agentId={workspaceAgentId} singleFile={preview.artifact.path}
                canUseOperatorView={Boolean(workspaceAuthority?.operatorView)} operatorOnly={Boolean(workspaceAuthority?.operatorView)}
                operatorReason={workspaceAuthority?.reason} onOperatorAuthorityDenied={onWorkspaceAuthorityDenied}
                onEditorStateChange={editorChanged} />
            </div>
          )}
          <div hidden={currentFileOpen}>
          {preview.loading || versionLoading ? (
            <div style={{ fontSize: '12px', color: 'var(--muted)' }}>
              {t('common.loading', 'Loading')}
            </div>
          ) : preview.error || versionFailed ? (
            <div data-testid="canvas-preview-failed" style={{ display: 'grid', gap: '10px', fontSize: '12px', color: 'var(--bad)' }}>
              <span>{versionFailed ? versionFailedText : preview.error}</span>
              {onRetry && !versionFailed && (
                <button type="button" className="btn btn-secondary" onClick={onRetry} style={{ justifySelf: 'start' }}>
                  {t('common.retry', 'Retry')}
                </button>
              )}
              {/* The next step when a stored version stays shut. Leaving the version behind lets Back to delivery reach the delivery. */}
              {versionFailed && (
                <button type="button" className="btn btn-secondary" style={{ justifySelf: 'start' }}
                  onClick={failureOpensCurrent ? openCurrent : () => setVersionId('')}>
                  {failureOpensCurrent ? t('agent.chat.artifacts.openCurrentFile', 'Open current file')
                    : t('agent.chat.artifacts.backToDelivery', 'Back to delivery')}
                </button>
              )}
            </div>
          ) : previewKind === 'image' && preview.url ? (
            <img
              src={preview.url}
              alt={preview.artifact.name}
              style={{ maxWidth: '100%', maxHeight: '62vh', borderRadius: '6px', border: '1px solid var(--rule)' }}
            />
          ) : previewKind === 'pdf' && preview.url ? (
            <iframe
              title={preview.artifact.name}
              src={preview.url}
              style={{ width: '100%', height: '62vh', border: '1px solid var(--rule)', borderRadius: '6px' }}
            />
          ) : previewKind === 'office' && preview.url ? (
            <iframe
              title={preview.artifact.name}
              src={preview.url}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              style={{ width: '100%', height: '62vh', border: '1px solid var(--rule)', borderRadius: '6px', background: '#fff' }}
            />
          ) : previewKind === 'html' ? (
            showPendingEmptyPreview ? pendingEmptyPreview : <HtmlArtifactPreview key={`${fileIdentity}:${preview.artifact.id}:${preview.artifact.snapshotHash}:${versionId}`}
              content={shownContent || ''} name={preview.artifact.name} t={t} />
          ) : previewKind === 'markdown' ? (
            <div style={{ fontSize: '14px', lineHeight: 1.8 }}>
              {showPendingEmptyPreview ? pendingEmptyPreview : <MarkdownRenderer content={shownContent || ''} />}
            </div>
          ) : (
            <pre
              style={{
                margin: 0,
                fontSize: '12px',
                lineHeight: 1.55,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                color: 'var(--ink-2)',
              }}
            >
              {showPendingEmptyPreview ? t(
                'agent.chat.artifacts.emptyPending',
                'This file is empty for now. Its content will appear here after the session permission is approved or the write finishes.',
              ) : shownContent || ''}
            </pre>
          )}
          </div>
        </div>
        {(hasOriginal || footerOpensCurrent) && (
          <div className="v3c-canvas-foot">
            {hasOriginal && <>
              <span>{t('v3Cards.canvas.original', 'Original')}</span>
              <OriginalUploadAction agentId={workspaceAgentId || agentId || ''} path={preview.artifact.path} name={preview.artifact.name}
                original={preview.artifact.originalUpload} viewerUserId={viewerUserId}
                discover={preview.artifact.source === 'human_input'} />
            </>}
            <span className="v3c-grow" />
            {footerOpensCurrent && (
              <button type="button" className="btn btn-sm btn-secondary" aria-pressed={currentFileOpen}
                onClick={currentFileOpen ? () => setShowCurrent(false) : openCurrent}>
                {currentFileOpen
                  ? t('agent.chat.artifacts.backToDelivery', 'Back to delivery')
                  : t('agent.chat.artifacts.openCurrentFile', 'Open current file')}
              </button>
            )}
          </div>
        )}
        {continuation && workspaceAgentId && preview.artifact.path.startsWith('workspace/') && !workspaceAuthority?.operatorView && !noCurrentFile && (
          <ArtifactContinuation key={`${fileIdentity}:${continuation.sessionId}`} artifact={preview.artifact}
            workspaceAgentId={workspaceAgentId} context={continuation} blocked={continuationBlocked}
            lastSavedHash={currentEditor?.lastSavedHash} />
        )}
      </section>
    </aside>
  );
}

function formatVersionTime(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const today = new Date();
  return date.toDateString() === today.toDateString()
    ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
    : date.toLocaleDateString([], { month: '2-digit', day: '2-digit' }).replace('/', '-');
}

export function ArtifactCards({
  agentId,
  artifacts,
  onOpenArtifact,
  onDownloadArtifact,
  context = 'assistant',
  operatorView = false,
  operatorReason,
  viewerUserId,
  ownsColleague = false,
}: {
  agentId?: string | null;
  artifacts?: ChatArtifactPart[];
  onOpenArtifact?: (artifact: ChatArtifactPart) => void;
  onDownloadArtifact?: (artifact: ChatArtifactPart) => void | Promise<unknown>;
  context?: ArtifactDeliveryContext;
  operatorView?: boolean;
  operatorReason?: string;
  viewerUserId?: string;
  /** The viewer owns this colleague, so the files they sent are saved in the viewer's own materials. */
  ownsColleague?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const visibleArtifacts = (artifacts || []).filter((artifact) => (
    artifact.path && isUserFacingDeliveryArtifact(artifact, context)
  ));
  if (!agentId || visibleArtifacts.length === 0) return null;

  // v3: one card per result (design .art); a file the member sent is a quiet chip.
  return (
    <div className="chat-artifacts v3c-arts" data-testid="chat-artifacts-card">
      {visibleArtifacts.map((artifact) => {
        const downloadAgentId = artifactWorkspaceAgentId(artifact, agentId);
        const authority = operatorView
          ? { operatorView: true, reason: operatorReason }
          : undefined;
        const size = formatArtifactSize(artifact.size);
        const openArtifact = () => onOpenArtifact?.(artifact);
        const downloadArtifact = () => {
          if (onDownloadArtifact) return onDownloadArtifact(artifact);
          return downloadAgentId
            ? downloadChatArtifact(artifact, downloadAgentId, authority, t)
            : Promise.resolve();
        };
        return (
          <Fragment key={`${artifact.id || artifact.path}`}>
            <div
                className={artifact.source === 'human_input' ? 'chat-artifact-row is-upload v3c-art' : 'chat-artifact-row v3c-art'}
            >
              <button
                type="button"
                data-testid="chat-artifact-row-open"
                aria-label={t('agent.chat.artifacts.openNamed', 'Open {{name}}', { name: artifact.name })}
                className="chat-artifact-main"
                onClick={openArtifact}
              >
                <span className="v3c-art-ic"><IconFileText size={artifact.source === 'human_input' ? 15 : 20} className="chat-artifact-icon" /></span>
                <span className="v3c-art-text">
                  <span className="chat-artifact-name" title={artifact.name}>{artifact.source === 'human_input' && artifact.name.lastIndexOf('.') > 0
                    ? <><span className="chat-artifact-stem">{artifact.name.slice(0, artifact.name.lastIndexOf('.'))}</span><span className="chat-artifact-extension">{artifact.name.slice(artifact.name.lastIndexOf('.'))}</span></>
                    : artifact.name}</span>
                  <span className="chat-artifact-meta">
                    {[artifactTypeLabel(artifact, t, i18n?.resolvedLanguage || i18n?.language), size].filter(Boolean).join(' · ')}
                  </span>
                </span>
              </button>
              <span className="chat-artifact-actions">
                <button
                  type="button"
                  data-testid="chat-artifact-open"
                  className="chat-artifact-action chat-artifact-open btn btn-sm btn-secondary"
                  onClick={(event) => {
                    event.stopPropagation();
                    openArtifact();
                  }}
                >
                  {t('agent.chat.artifacts.open', 'Open')}
                </button>
                <button
                  type="button"
                  className="chat-artifact-action"
                  aria-label={t('agent.chat.artifacts.download', 'Download')}
                  title={t('agent.chat.artifacts.download', 'Download')}
                  onClick={(event) => {
                    event.stopPropagation();
                    void downloadArtifact();
                  }}
                >
                  <IconDownload size={16} />
                </button>
                <OriginalUploadAction agentId={downloadAgentId || agentId} path={artifact.path} name={artifact.name}
                  original={artifact.originalUpload} viewerUserId={viewerUserId} discover={artifact.source === 'human_input'} />
              </span>
            </div>
            {ownsColleague && artifact.source === 'human_input' && (
              <PersonalSaveNote agentId={downloadAgentId || agentId} path={artifact.path} />
            )}
          </Fragment>
        );
      })}
    </div>
  );
}
