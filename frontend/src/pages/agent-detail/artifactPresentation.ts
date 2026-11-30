import { ApiError } from '../../api/core';
import type { ChatArtifactPart } from './chatRuntime';

function stringValue(value: unknown): string {
  return value == null ? '' : String(value);
}

export function formatArtifactSize(size: number | undefined): string | null {
  if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return null;
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export type ArtifactOpenMode = 'inspector_preview' | 'download';

export function getEffectiveArtifactPreviewKind(artifact: Pick<ChatArtifactPart, 'name' | 'path' | 'previewKind'>): string {
  const suffix = (artifact.name || artifact.path).split('.').pop()?.toLowerCase() || '';
  if (['html', 'htm'].includes(suffix)) return 'html';
  const explicit = artifact.previewKind?.toLowerCase();
  if (explicit) return explicit;
  if (['md', 'markdown'].includes(suffix)) return 'markdown';
  if (['txt', 'csv', 'json', 'jsonl', 'log', 'xml', 'yaml', 'yml'].includes(suffix)) return 'text';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(suffix)) return 'image';
  if (suffix === 'pdf') return 'pdf';
  if (['docx', 'xlsx', 'pptx'].includes(suffix)) return 'office';
  return 'download';
}

export function getArtifactOpenMode(artifact: Pick<ChatArtifactPart, 'name' | 'path' | 'previewKind'>): ArtifactOpenMode {
  const previewKind = getEffectiveArtifactPreviewKind(artifact);
  if (previewKind && ['markdown', 'text', 'html', 'image', 'pdf', 'office'].includes(previewKind)) {
    return 'inspector_preview';
  }
  return 'download';
}

export function isPendingEmptyArtifactPreview(
  artifact: Partial<ChatArtifactPart>,
  content?: string,
  loading?: boolean,
  error?: string,
): boolean {
  if (loading || error) return false;
  return artifact.size === 0 && !String(content ?? '').trim();
}

export type ArtifactDeliveryContext = 'assistant' | 'tool';

export function isUserFacingDeliveryArtifact(
  artifact: Partial<ChatArtifactPart>,
  context: ArtifactDeliveryContext = 'assistant',
): boolean {
  if (context === 'assistant') return true;
  const source = String(artifact.source || '').toLowerCase();
  return (
    source.includes('artifact_delivery')
    || source.includes('a2a_delivery_ref')
    || source.includes('terminal')
    || source.includes('final')
  );
}

export function artifactWorkspaceAgentId(
  artifact: Pick<ChatArtifactPart, 'downloadAgentId' | 'ownerAgentId' | 'sourceAgentId'>,
  fallbackAgentId?: string | null,
): string | null {
  return artifact.downloadAgentId || artifact.ownerAgentId || artifact.sourceAgentId || fallbackAgentId || null;
}

export function shortArtifactAgentId(value: unknown): string {
  const text = stringValue(value).trim();
  if (!text) return '';
  return text.length > 12 ? text.slice(0, 8) : text;
}

export function artifactContributorLabel(artifact: ChatArtifactPart, fallbackAgent?: Record<string, unknown> | null): string {
  const explicitName = stringValue(
    artifact.sourceAgentName
    || artifact.ownerAgentName
    || artifact.downloadAgentName
    || artifact.deliveryAgentName,
  ).trim();
  if (explicitName) return explicitName;

  const contributorId = stringValue(
    artifact.sourceAgentId
    || artifact.ownerAgentId
    || artifact.downloadAgentId
    || artifact.deliveryAgentId,
  ).trim();
  if (!contributorId) return stringValue(fallbackAgent?.name).trim();
  if (contributorId === stringValue(fallbackAgent?.id).trim()) {
    return stringValue(fallbackAgent?.name).trim() || shortArtifactAgentId(contributorId);
  }
  return shortArtifactAgentId(contributorId);
}

// What the version routes say when a stored version cannot be opened, by family so a new backend code needs no new line:
//  source  - a source refusal or problem raised while the source chain is read: a code naming the source (`*_source_*`,
//            `*_sources_*`), the audience or reader it is read for changing (`*_audience_changed`, `*_reader_changed`), a browser
//            reader refused (`*_browser_denied`), or `*_unverified`;
//  gone    - the file itself is no longer there (opening the current file would fail the same way);
//  access  - a refusal about access itself (`workspace_resource_forbidden`, or a 403 that gives no code): the current file is
//            refused the same way;
//  missing - this version's own saved copy is missing or incomplete (the existing codes, or a bare 404);
//  unknown - anything else, including a refusal with no reason and a lost connection.
const VERSION_SOURCE_CODE = /_sources?_|_audience_(changed|unavailable)$|_(browser_denied|reader_changed)$|_unverified$/;
const VERSION_MISSING_CODES = new Set(['workspace_version_unavailable', 'workspace_file_version_unavailable']);
export type VersionFailure = 'source' | 'gone' | 'access' | 'missing' | 'unknown';

export function versionFailure(error: unknown): VersionFailure {
  if (!(error instanceof ApiError)) return 'unknown';
  const code = error.data && typeof error.data === 'object' ? (error.data as { code?: unknown }).code : undefined;
  if (code === 'workspace_resource_not_found') return 'gone';
  if (typeof code === 'string' && VERSION_SOURCE_CODE.test(code)) return 'source';
  if (code === 'workspace_resource_forbidden' || (error.status === 403 && typeof code !== 'string')) return 'access';
  if (error.status === 404 || (typeof code === 'string' && VERSION_MISSING_CODES.has(code))) return 'missing';
  return 'unknown';
}

/** The plain words for a failed version, in the canvas and in a download toast; never the server's own message. */
export function versionFailureText(failure: VersionFailure | undefined, t: (key: string, fallback: string) => string): string {
  if (failure === 'source') return t('v3Cards.canvas.versionSourceGone', 'The material this version was made from was removed, withdrawn or changed, or you no longer have access to it, so it cannot be opened.');
  if (failure === 'access') return t('v3Cards.canvas.versionNoAccess', 'You no longer have access to this file, so this version cannot be opened.');
  if (failure === 'gone') return t('v3Cards.canvas.versionFileGone', 'This file is no longer there, so this version cannot be opened.');
  if (failure === 'missing') return t('v3Cards.canvas.versionMissing', "This version's saved copy is missing or no longer complete, so it cannot be opened.");
  return t('v3Cards.canvas.versionFailed', 'This version could not be opened.');
}
