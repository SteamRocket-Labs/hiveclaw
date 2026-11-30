import { type FormEvent, useContext, useEffect, useState } from 'react';
import { QueryClientContext, useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import {
  extensionsApi,
  type ExternalCapabilityReviewSummary,
  type ExternalExtensionCatalogEntry,
  type ExternalMarketplaceEntry,
  type ExternalMarketplaceSource,
  type LegacyPackMigrationReport,
} from '../../api/domains/extensions';
import { showAppToast } from '../../components/AppDialogs';
import {
  localizeExtensionFormat,
  localizeExtensionStatus,
  localizeSyncStatus,
} from '../../utils/builtinCatalogDisplay';
import './WorkspaceExtensionCatalogSection.css';

function parseSourceConfig(value: string): Record<string, unknown> {
  const parsed = JSON.parse(value || '{}') as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('source config must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

const EMPTY_MANUAL_SOURCE_CONFIG = '{\n  "entries": []\n}';
const EMPTY_REMOTE_SOURCE_CONFIG = '{\n  "manifest_path": "marketplace.json"\n}';

export const MARKETPLACE_SOURCE_TYPE_OPTIONS = [
  { value: 'manual', labelKey: 'enterprise.extensions.marketplaceSourceTypeManual', fallback: 'Manual' },
  { value: 'github', labelKey: 'enterprise.extensions.marketplaceSourceTypeGithub', fallback: 'GitHub manifest' },
  { value: 'cc_marketplace', labelKey: 'enterprise.extensions.marketplaceSourceTypeCc', fallback: 'CC marketplace' },
  { value: 'codex_marketplace', labelKey: 'enterprise.extensions.marketplaceSourceTypeCodex', fallback: 'Codex marketplace' },
] as const;

function marketplaceSourceTypeLabel(sourceType: string, t: TFunction): string {
  const option = MARKETPLACE_SOURCE_TYPE_OPTIONS.find((item) => item.value === sourceType);
  return option ? t(option.labelKey, option.fallback) : t('enterprise.extensions.sourceTypeOther', 'External source');
}

export function marketplaceSourceDefaults(sourceType: string): { uri: string; config: string } {
  if (sourceType === 'github') {
    return {
      uri: 'https://raw.githubusercontent.com/org/repo/main/marketplace.json',
      config: EMPTY_REMOTE_SOURCE_CONFIG,
    };
  }
  if (sourceType === 'cc_marketplace') {
    return {
      uri: 'https://github.com/org/cc-marketplace',
      config: EMPTY_REMOTE_SOURCE_CONFIG,
    };
  }
  if (sourceType === 'codex_marketplace') {
    return {
      uri: 'https://github.com/org/codex-marketplace',
      config: EMPTY_REMOTE_SOURCE_CONFIG,
    };
  }
  return {
    uri: 'manual://workspace',
    config: EMPTY_MANUAL_SOURCE_CONFIG,
  };
}

const MAX_VISIBLE_ADDRESS_LENGTH = 48;

function stripUserinfo(parsed: URL, original: string): string {
  if (!parsed.username && !parsed.password) return original;
  const sanitized = new URL(parsed.toString());
  sanitized.username = '';
  sanitized.password = '';
  return sanitized.toString();
}

function shortenAddressMiddle(prefixAndHost: string, pathWithoutTrailingSlash: string, maxLen = MAX_VISIBLE_ADDRESS_LENGTH): string {
  const full = `${prefixAndHost}${pathWithoutTrailingSlash}`;
  if (full.length <= maxLen || !pathWithoutTrailingSlash) return full;
  const segments = pathWithoutTrailingSlash.split('/').filter(Boolean);
  if (segments.length >= 2) {
    const last = segments[segments.length - 1]!;
    const withOwner = `${prefixAndHost}/${segments[0]}/…/${last}`;
    if (withOwner.length <= maxLen) return withOwner;
    const hostAndLast = `${prefixAndHost}/…/${last}`;
    if (hostAndLast.length <= maxLen) return hostAndLast;
    const remaining = Math.max(4, maxLen - prefixAndHost.length - 3);
    return `${prefixAndHost}/…/${last.slice(-remaining)}`;
  }
  const single = segments[0] ?? '';
  const budget = Math.max(6, maxLen - prefixAndHost.length - 2);
  const head = Math.max(2, Math.floor(budget / 2));
  const tail = Math.max(2, budget - head);
  return `${prefixAndHost}/${single.slice(0, head)}…${single.slice(-tail)}`;
}

export function formatSourceAddress(
  uri: string | null | undefined,
  t: TFunction,
): { display: string; fullUrl: string | null; showDetails: boolean } {
  const trimmed = String(uri ?? '').trim();
  if (!trimmed) return { display: '', fullUrl: null, showDetails: false };
  try {
    const parsed = new URL(trimmed);
    const safeFullUrl = stripUserinfo(parsed, trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      const cleanPath = parsed.pathname.replace(/\/+$/, '');
      const prefixAndHost = parsed.protocol === 'http:' ? `http://${parsed.host}` : parsed.host;
      const display = shortenAddressMiddle(prefixAndHost, cleanPath);
      return { display, fullUrl: safeFullUrl, showDetails: display !== safeFullUrl };
    }
    if (parsed.protocol === 'manual:') {
      return {
        display: t('enterprise.extensions.manualSourceAddress', 'Manual entry'),
        fullUrl: safeFullUrl,
        showDetails: true,
      };
    }
    return { display: safeFullUrl, fullUrl: safeFullUrl, showDetails: false };
  } catch {
    const safeRaw = trimmed.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/i, '$1');
    const display = safeRaw.replace(/^https:\/\//i, '');
    return { display, fullUrl: safeRaw, showDetails: display !== safeRaw };
  }
}

function reviewDescription(review: ExternalCapabilityReviewSummary): string | null {
  const desc = review.normalized_manifest?.description;
  return typeof desc === 'string' && desc.trim() ? desc.trim() : null;
}

function reviewComponentCounts(review: ExternalCapabilityReviewSummary): Record<string, number> {
  const counts: Record<string, number> = {};
  const components = review.normalized_manifest?.components;
  if (Array.isArray(components)) {
    for (const item of components) {
      if (item && typeof item === 'object') {
        const kind = String((item as Record<string, unknown>).component_type ?? 'other');
        counts[kind] = (counts[kind] ?? 0) + 1;
      }
    }
  }
  return counts;
}

function formatComponentCount(kind: string, count: number, t: TFunction): string {
  const one = count === 1;
  switch (kind) {
    case 'skill':
      return one
        ? t('enterprise.extensions.componentCounts.skillOne', { defaultValue: '{{count}} Skill', count })
        : t('enterprise.extensions.componentCounts.skillOther', { defaultValue: '{{count}} Skills', count });
    case 'hook':
      return one
        ? t('enterprise.extensions.componentCounts.hookOne', { defaultValue: '{{count}} Automatic check', count })
        : t('enterprise.extensions.componentCounts.hookOther', { defaultValue: '{{count}} Automatic checks', count });
    case 'mcp_server':
      return one
        ? t('enterprise.extensions.componentCounts.mcpServerOne', { defaultValue: '{{count}} Service connection', count })
        : t('enterprise.extensions.componentCounts.mcpServerOther', { defaultValue: '{{count}} Service connections', count });
    case 'slash_command':
      return one
        ? t('enterprise.extensions.componentCounts.slashCommandOne', { defaultValue: '{{count}} Slash command', count })
        : t('enterprise.extensions.componentCounts.slashCommandOther', { defaultValue: '{{count}} Slash commands', count });
    case 'subagent':
      return one
        ? t('enterprise.extensions.componentCounts.subagentOne', { defaultValue: '{{count}} Helper', count })
        : t('enterprise.extensions.componentCounts.subagentOther', { defaultValue: '{{count}} Helpers', count });
    default:
      return one
        ? t('enterprise.extensions.componentCounts.otherOne', { defaultValue: '{{count}} Extension', count })
        : t('enterprise.extensions.componentCounts.otherOther', { defaultValue: '{{count}} Extensions', count });
  }
}

function summarizeReviewCapabilities(
  review: ExternalCapabilityReviewSummary,
  t: TFunction,
): { summary: string | null; hasHook: boolean } {
  const counts = reviewComponentCounts(review);
  const entries = Object.entries(counts).filter(([, count]) => count > 0);
  if (entries.length === 0) return { summary: null, hasHook: false };
  const hasHook = (counts.hook ?? 0) > 0;
  if (entries.length === 1 && entries[0]![0] === review.source_format && entries[0]![1] === 1) {
    return { summary: null, hasHook };
  }
  const parts = entries.map(([kind, count]) => formatComponentCount(kind, count, t));
  return { summary: parts.join(' · '), hasHook };
}

function ExternalAddressLabel({
  uri,
  prefixFrom = false,
}: {
  uri: string | null | undefined;
  prefixFrom?: boolean;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const { display, fullUrl, showDetails } = formatSourceAddress(uri, t);
  if (!display) return null;

  const displayText = prefixFrom
    ? t('enterprise.extensions.reviewSourceFrom', { defaultValue: 'From {{host}}', host: display })
    : display;

  return (
    <span className="workspace-extension-uri-wrap">
      <span className="workspace-extension-uri-host" title={fullUrl ?? undefined}>
        {displayText}
      </span>
      {showDetails && fullUrl && (
        <button
          type="button"
          className="workspace-extension-uri-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
        >
          {expanded
            ? t('enterprise.extensions.hideDetails', 'Hide')
            : t('enterprise.extensions.addressDetails', 'Details')}
        </button>
      )}
      {expanded && showDetails && fullUrl && (
        <span className="workspace-extension-uri-full">{fullUrl}</span>
      )}
    </span>
  );
}

interface LegacyPackMigrationPanelProps {
  report: LegacyPackMigrationReport | null;
  running: boolean;
  onDryRun: () => void | Promise<void>;
}

export function LegacyPackMigrationPanel({ report, running, onDryRun }: LegacyPackMigrationPanelProps) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const runtimeWrites = report?.runtime_writes?.length ?? 0;
  const counts = report?.counts ?? { plugins: 0, assignments: 0, enabled_assignments: 0 };
  const isAllClear = Boolean(
    report?.blocks_new_entrypoint
    && counts.plugins === 0
    && counts.assignments === 0
    && counts.enabled_assignments === 0
    && runtimeWrites === 0,
  );

  const detailCard = (
    <div className="card workspace-extension-legacy-migration">
      <div className="workspace-extension-legacy-migration-main">
        <span>{t('enterprise.extensions.legacyMigrationMode', 'Migration only')}</span>
        <strong>
          {report?.blocks_new_entrypoint
            ? t('enterprise.extensions.legacyMigrationBlocksEntrypoint', 'New legacy plugins disabled')
            : t('enterprise.extensions.legacyMigrationReadOnly', 'Read-only view')}
        </strong>
      </div>
      <div className="workspace-extension-legacy-migration-stats">
        <div>
          <span>{t('enterprise.extensions.legacyPlugins', 'Legacy plugins')}</span>
          <strong>{counts.plugins}</strong>
        </div>
        <div>
          <span>{t('enterprise.extensions.legacyAssignments', 'Assigned')}</span>
          <strong>{counts.assignments}</strong>
        </div>
        <div>
          <span>{t('enterprise.extensions.legacyEnabledAssignments', 'Still enabled')}</span>
          <strong>{counts.enabled_assignments}</strong>
        </div>
        <div>
          <span>{t('enterprise.extensions.legacyRuntimeWrites', 'Config changes needed')}</span>
          <strong>{runtimeWrites}</strong>
        </div>
      </div>
      <button
        type="button"
        className="btn btn-secondary workspace-extension-catalog-action"
        disabled={running}
        onClick={() => void onDryRun()}
      >
        {running ? t('common.loading', 'Loading...') : t('enterprise.extensions.runDryRun', 'Run check')}
      </button>
    </div>
  );

  if (isAllClear) {
    return (
      <section
        className="workspace-extension-catalog-panel"
        data-testid="legacy-pack-migration-panel"
        data-panel-kind="legacy-migration"
      >
        <div className="card workspace-extension-legacy-collapsed">
          <div className="workspace-extension-legacy-collapsed-row">
            <span className="workspace-extension-legacy-collapsed-text">
              {t('enterprise.extensions.legacyMigrationAllClear', 'No legacy plugins to migrate; new entries are closed.')}
            </span>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              aria-expanded={expanded}
              onClick={() => setExpanded((open) => !open)}
            >
              {expanded
                ? t('enterprise.extensions.collapse', 'Collapse')
                : t('enterprise.extensions.legacyMigrationDetails', 'View check & actions')}
            </button>
          </div>
          {expanded && detailCard}
        </div>
      </section>
    );
  }

  return (
    <section
      className="workspace-extension-catalog-panel"
      data-testid="legacy-pack-migration-panel"
      data-panel-kind="legacy-migration"
    >
      <div className="workspace-extension-catalog-heading">
        {t('enterprise.extensions.legacyMigrationTitle', 'Legacy plugin migration check')}
      </div>
      {detailCard}
    </section>
  );
}

export interface WorkspaceExtensionCatalogSectionProps {
  view?: 'pending' | 'sources';
  selectedTenantId?: string;
}

export default function WorkspaceExtensionCatalogSection({
  view = 'pending',
  selectedTenantId = '',
}: WorkspaceExtensionCatalogSectionProps) {
  const { t } = useTranslation();
  const queryClient = useContext(QueryClientContext);
  const [catalog, setCatalog] = useState<ExternalExtensionCatalogEntry[]>([]);
  const [marketplaceSources, setMarketplaceSources] = useState<ExternalMarketplaceSource[]>([]);
  const [marketplaceEntries, setMarketplaceEntries] = useState<ExternalMarketplaceEntry[]>([]);
  const [legacyMigrationReport, setLegacyMigrationReport] = useState<LegacyPackMigrationReport | null>(null);
  const [sourcesLoading, setSourcesLoading] = useState(view === 'sources');
  const [approvingReviewId, setApprovingReviewId] = useState<string | null>(null);
  const [rejectingReviewId, setRejectingReviewId] = useState<string | null>(null);
  const [revokingSnapshotId, setRevokingSnapshotId] = useState<string | null>(null);
  const [creatingSource, setCreatingSource] = useState(false);
  const [syncingSourceId, setSyncingSourceId] = useState<string | null>(null);
  const [submittingEntryId, setSubmittingEntryId] = useState<string | null>(null);
  const [runningLegacyMigrationDryRun, setRunningLegacyMigrationDryRun] = useState(false);
  const [sourceType, setSourceType] = useState('manual');
  const [sourceName, setSourceName] = useState('');
  const [sourceUri, setSourceUri] = useState('manual://workspace');
  const [sourceConfigJson, setSourceConfigJson] = useState(EMPTY_MANUAL_SOURCE_CONFIG);
  const [showAddSource, setShowAddSource] = useState(false);

  const pendingReviewsQuery = useQuery({
    queryKey: ['v3-admin-ext-reviews', selectedTenantId],
    queryFn: () => extensionsApi.listExternalCapabilityReviews(),
    enabled: view === 'pending',
    retry: false,
  });

  const loadSourcesData = async () => {
    setSourcesLoading(true);
    try {
      const [
        catalogEntries,
        marketplaceSourceEntries,
        marketplaceCandidateEntries,
        legacyMigrationDryRun,
      ] = await Promise.all([
        extensionsApi.listExternalExtensionCatalog(),
        extensionsApi.listMarketplaceSources(),
        extensionsApi.listMarketplaceEntries(),
        extensionsApi.dryRunLegacyPackMigration(),
      ]);
      setCatalog(catalogEntries);
      setMarketplaceSources(marketplaceSourceEntries);
      setMarketplaceEntries(marketplaceCandidateEntries);
      setLegacyMigrationReport(legacyMigrationDryRun);
    } catch (error) {
      console.error(error);
      showAppToast(t('enterprise.extensions.catalogLoadFailed', 'Failed to load external extensions'), 'error');
    } finally {
      setSourcesLoading(false);
    }
  };

  useEffect(() => {
    if (view === 'sources') {
      void loadSourcesData();
    }
  }, [view]);

  const runLegacyMigrationDryRun = async () => {
    setRunningLegacyMigrationDryRun(true);
    try {
      setLegacyMigrationReport(await extensionsApi.dryRunLegacyPackMigration());
      showAppToast(t('enterprise.extensions.legacyMigrationDryRunComplete', 'Legacy plugin migration check finished'), 'success');
    } catch (error) {
      console.error(error);
      showAppToast(t('enterprise.extensions.legacyMigrationDryRunFailed', 'Legacy plugin migration check failed'), 'error');
    } finally {
      setRunningLegacyMigrationDryRun(false);
    }
  };

  const createMarketplaceSource = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = sourceName.trim();
    const uri = sourceUri.trim();
    if (!name || !uri) {
      showAppToast(t('enterprise.extensions.marketplaceSourceRequired', 'Source name and address are required'), 'error');
      return;
    }

    let config: Record<string, unknown>;
    try {
      config = parseSourceConfig(sourceConfigJson);
    } catch (error) {
      console.error(error);
      showAppToast(t('enterprise.extensions.marketplaceSourceConfigInvalid', 'Source manifest format is invalid'), 'error');
      return;
    }

    setCreatingSource(true);
    try {
      await extensionsApi.createMarketplaceSource({
        name,
        source_type: sourceType,
        source_uri: uri,
        status: 'enabled',
        config,
      });
      showAppToast(t('enterprise.extensions.marketplaceSourceCreated', 'External source added'), 'success');
      setSourceName('');
      setSourceType('manual');
      setSourceUri(marketplaceSourceDefaults('manual').uri);
      setSourceConfigJson(marketplaceSourceDefaults('manual').config);
      await loadSourcesData();
    } catch (error) {
      console.error(error);
      showAppToast(t('enterprise.extensions.marketplaceSourceCreateFailed', 'Failed to add external source'), 'error');
    } finally {
      setCreatingSource(false);
    }
  };

  const changeMarketplaceSourceType = (nextType: string) => {
    setSourceType(nextType);
    const defaults = marketplaceSourceDefaults(nextType);
    setSourceUri(defaults.uri);
    setSourceConfigJson(defaults.config);
  };

  const syncMarketplaceSource = async (source: ExternalMarketplaceSource) => {
    setSyncingSourceId(source.id);
    try {
      await extensionsApi.syncMarketplaceSource(source.id);
      showAppToast(t('enterprise.extensions.marketplaceSourceSynced', 'External source synced'), 'success');
      await loadSourcesData();
    } catch (error) {
      console.error(error);
      showAppToast(t('enterprise.extensions.marketplaceSourceSyncFailed', 'Failed to sync external source'), 'error');
    } finally {
      setSyncingSourceId(null);
    }
  };

  const invalidatePendingCounts = async () => {
    await Promise.all([
      queryClient?.invalidateQueries({ queryKey: ['admin-pending-counts'] }),
      queryClient?.invalidateQueries({ queryKey: ['v3-admin-ext-reviews'] }),
    ]);
  };

  const submitMarketplaceEntry = async (entry: ExternalMarketplaceEntry) => {
    setSubmittingEntryId(entry.id);
    try {
      await extensionsApi.submitMarketplaceEntryForReview(entry.id);
      showAppToast(t('enterprise.extensions.marketplaceEntrySubmitted', 'Submitted for review'), 'success');
      await invalidatePendingCounts();
      await loadSourcesData();
    } catch (error) {
      console.error(error);
      showAppToast(t('enterprise.extensions.marketplaceEntrySubmitFailed', 'Failed to submit for review'), 'error');
    } finally {
      setSubmittingEntryId(null);
    }
  };

  const approveReview = async (review: ExternalCapabilityReviewSummary) => {
    setApprovingReviewId(review.id);
    try {
      await extensionsApi.approveExternalCapabilityReview(review.id);
      showAppToast(t('enterprise.extensions.reviewApproved', 'Review approved'), 'success');
      await invalidatePendingCounts();
    } catch (error) {
      console.error(error);
      showAppToast(t('enterprise.extensions.reviewApproveFailed', 'Failed to approve review'), 'error');
    } finally {
      setApprovingReviewId(null);
    }
  };

  const rejectReview = async (review: ExternalCapabilityReviewSummary) => {
    setRejectingReviewId(review.id);
    try {
      await extensionsApi.rejectExternalCapabilityReview(review.id, { reason: 'Rejected from workspace catalog review' });
      showAppToast(t('enterprise.extensions.reviewRejected', 'Review rejected'), 'success');
      await invalidatePendingCounts();
    } catch (error) {
      console.error(error);
      showAppToast(t('enterprise.extensions.reviewRejectFailed', 'Failed to reject review'), 'error');
    } finally {
      setRejectingReviewId(null);
    }
  };

  const revokeEntry = async (entry: ExternalExtensionCatalogEntry) => {
    setRevokingSnapshotId(entry.snapshot_id);
    try {
      await extensionsApi.revokeExternalCapabilitySnapshot(entry.snapshot_id);
      showAppToast(t('enterprise.extensions.snapshotRevoked', 'Approval revoked'), 'success');
      await invalidatePendingCounts();
      await loadSourcesData();
    } catch (error) {
      console.error(error);
      showAppToast(t('enterprise.extensions.snapshotRevokeFailed', 'Failed to revoke approval'), 'error');
    } finally {
      setRevokingSnapshotId(null);
    }
  };

  if (view === 'pending') {
    if (pendingReviewsQuery.isLoading) {
      return <div className="workspace-extension-catalog-loading">{t('common.loading', 'Loading...')}</div>;
    }
    if (pendingReviewsQuery.isError) {
      return (
        <section className="workspace-extension-catalog" data-testid="workspace-extension-catalog">
          <div className="v3a-callout-row" role="alert">
            <span className="v3a-callout-body">
              {t('enterprise.extensions.pendingLoadFailed', 'Could not load pending reviews. Please try again.')}
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => void pendingReviewsQuery.refetch()}
            >
              {t('common.retry', 'Retry')}
            </button>
          </div>
        </section>
      );
    }
    const reviewEntries = Array.isArray(pendingReviewsQuery.data) ? pendingReviewsQuery.data : [];
    const pendingReviews = reviewEntries.filter((review) => review.status === 'review_required');
    return (
      <section className="workspace-extension-catalog" data-testid="workspace-extension-catalog">
        {pendingReviews.length === 0 ? (
          <div className="card workspace-extension-catalog-empty">
            {t('enterprise.extensions.noPendingReviews', 'Nothing is waiting for your review right now.')}
          </div>
        ) : (
          <div className="workspace-extension-catalog-list">
            {pendingReviews.map((review) => {
              const description = reviewDescription(review);
              const capabilities = summarizeReviewCapabilities(review, t);
              return (
                <div
                  key={review.id}
                  className="card workspace-extension-catalog-row"
                  data-testid="pending-review-row"
                >
                  <div className="workspace-extension-catalog-main">
                    <div className="workspace-extension-catalog-name">{review.normalized_name}</div>
                    <div className="workspace-extension-catalog-sub workspace-extension-catalog-sub--wrap">
                      <span>{localizeExtensionFormat(review.source_format, t)}</span>
                      {review.source_uri && (
                        <>
                          {' · '}
                          <ExternalAddressLabel uri={review.source_uri} prefixFrom />
                        </>
                      )}
                      {capabilities.summary && <span>{` · ${capabilities.summary}`}</span>}
                    </div>
                    {description && (
                      <div className="workspace-extension-catalog-desc">{description}</div>
                    )}
                    {capabilities.hasHook && (
                      <div className="workspace-extension-catalog-note">
                        {t('enterprise.extensions.reviewHasAutoCheck', 'Includes automatic checks that need separate confirmation')}
                      </div>
                    )}
                  </div>
                  <div className="workspace-extension-catalog-actions">
                    <button
                      type="button"
                      className="btn btn-secondary workspace-extension-catalog-action"
                      disabled={rejectingReviewId === review.id || approvingReviewId === review.id}
                      onClick={() => void rejectReview(review)}
                    >
                      {rejectingReviewId === review.id
                        ? t('common.saving', 'Saving...')
                        : t('enterprise.extensions.reject', 'Reject')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary workspace-extension-catalog-action"
                      disabled={approvingReviewId === review.id || rejectingReviewId === review.id}
                      onClick={() => void approveReview(review)}
                    >
                      {approvingReviewId === review.id
                        ? t('common.saving', 'Saving...')
                        : t('enterprise.extensions.approve', 'Approve')}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    );
  }

  if (sourcesLoading) {
    return <div className="workspace-extension-catalog-loading">{t('common.loading', 'Loading...')}</div>;
  }

  const reviewableMarketplaceEntries = new Set(
    marketplaceEntries.filter((entry) => entry.status === 'available' && !entry.review_id).map((entry) => entry.id),
  );

  return (
    <section className="workspace-extension-catalog" data-testid="workspace-extension-catalog">
      <section className="workspace-extension-catalog-panel" data-panel-kind="sources">
        <div
          className="workspace-extension-catalog-heading"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}
        >
          <span>{t('enterprise.extensions.marketplaceSources', 'External sources')}</span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setShowAddSource((open) => !open)}
          >
            {showAddSource
              ? t('enterprise.extensions.collapse', 'Collapse')
              : t('enterprise.extensions.addSource', 'Add source')}
          </button>
        </div>
        {showAddSource && (
          <form className="card workspace-extension-marketplace-form" onSubmit={createMarketplaceSource}>
            <select
              value={sourceType}
              onChange={(event) => changeMarketplaceSourceType(event.target.value)}
              aria-label={t('enterprise.extensions.marketplaceSourceType', 'Source type')}
            >
              {MARKETPLACE_SOURCE_TYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {t(option.labelKey, option.fallback)}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={sourceName}
              onChange={(event) => setSourceName(event.target.value)}
              placeholder={t('enterprise.extensions.marketplaceSourceNamePlaceholder', 'Source name')}
            />
            <input
              type="text"
              value={sourceUri}
              onChange={(event) => setSourceUri(event.target.value)}
              placeholder={t('enterprise.extensions.marketplaceSourceUriPlaceholder', 'Source address')}
            />
            <textarea
              value={sourceConfigJson}
              onChange={(event) => setSourceConfigJson(event.target.value)}
              placeholder={t('enterprise.extensions.marketplaceSourceConfigPlaceholder', 'Source manifest (advanced)')}
              rows={4}
            />
            <button type="submit" className="btn btn-primary workspace-extension-catalog-action" disabled={creatingSource}>
              {creatingSource ? t('common.saving', 'Saving...') : t('enterprise.extensions.createSource', 'Save source')}
            </button>
          </form>
        )}
        {marketplaceSources.length === 0 ? (
          <div className="card workspace-extension-catalog-empty">
            {t('enterprise.extensions.noMarketplaceSources', 'No external sources added yet.')}
          </div>
        ) : (
          <div className="workspace-extension-catalog-list">
            {marketplaceSources.map((source) => (
              <div key={source.id} className="card workspace-extension-catalog-row">
                <div className="workspace-extension-catalog-main">
                  <div className="workspace-extension-catalog-name">{source.name}</div>
                  <div className="workspace-extension-catalog-sub workspace-extension-catalog-sub--wrap">
                    <ExternalAddressLabel uri={source.source_uri} />
                  </div>
                </div>
                <div className="workspace-extension-catalog-tags">
                  <span>{marketplaceSourceTypeLabel(source.source_type, t)}</span>
                  <span>{localizeExtensionStatus(source.status, t)}</span>
                  <span>{localizeSyncStatus(source.sync_status, t)}</span>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary workspace-extension-catalog-action"
                  disabled={syncingSourceId === source.id}
                  onClick={() => void syncMarketplaceSource(source)}
                >
                  {syncingSourceId === source.id
                    ? t('common.saving', 'Saving...')
                    : t('enterprise.extensions.syncSource', 'Sync')}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="workspace-extension-catalog-panel" data-panel-kind="entries">
        <div className="workspace-extension-catalog-heading">
          {t('enterprise.extensions.marketplaceEntries', 'Available imports')}
        </div>
        {marketplaceEntries.length === 0 ? (
          <div className="card workspace-extension-catalog-empty">
            {t('enterprise.extensions.noMarketplaceEntries', 'No extensions synced from your sources yet.')}
          </div>
        ) : (
          <div className="workspace-extension-catalog-list">
            {marketplaceEntries.map((entry) => (
              <div key={entry.id} className="card workspace-extension-catalog-row">
                <div className="workspace-extension-catalog-main">
                  <div className="workspace-extension-catalog-name">{entry.display_name}</div>
                  <div className="workspace-extension-catalog-sub workspace-extension-catalog-sub--wrap">
                    <ExternalAddressLabel uri={entry.source_uri} />
                  </div>
                </div>
                <div className="workspace-extension-catalog-tags">
                  <span>{localizeExtensionFormat(entry.source_format, t)}</span>
                  <span>
                    {entry.status !== 'review_required' && entry.review_id
                      ? t('enterprise.extensions.reviewLinked', 'Submitted for review')
                      : localizeExtensionStatus(entry.status, t)}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary workspace-extension-catalog-action"
                  disabled={!reviewableMarketplaceEntries.has(entry.id) || submittingEntryId === entry.id}
                  onClick={() => void submitMarketplaceEntry(entry)}
                >
                  {submittingEntryId === entry.id
                    ? t('common.saving', 'Saving...')
                    : t('enterprise.extensions.submitReview', 'Submit for review')}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="workspace-extension-catalog-panel" data-panel-kind="approved">
        <div className="workspace-extension-catalog-heading">
          {t('enterprise.extensions.approvedCatalog', 'Approved extensions')}
        </div>
        {catalog.length === 0 ? (
          <div className="card workspace-extension-catalog-empty">
            {t('enterprise.extensions.catalogEmpty', 'No approved external extensions yet.')}
          </div>
        ) : (
          <div className="workspace-extension-catalog-list">
            {catalog.map((entry) => (
              <div key={entry.id} className="card workspace-extension-catalog-row">
                <div className="workspace-extension-catalog-main">
                  <div className="workspace-extension-catalog-name">{entry.component_name}</div>
                </div>
                <div className="workspace-extension-catalog-tags">
                  <span>{localizeExtensionFormat(entry.component_type, t)}</span>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary workspace-extension-catalog-action"
                  disabled={revokingSnapshotId === entry.snapshot_id}
                  onClick={() => void revokeEntry(entry)}
                >
                  {revokingSnapshotId === entry.snapshot_id
                    ? t('common.saving', 'Saving...')
                    : t('enterprise.extensions.revoke', 'Revoke')}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <LegacyPackMigrationPanel
        report={legacyMigrationReport}
        running={runningLegacyMigrationDryRun}
        onDryRun={runLegacyMigrationDryRun}
      />
    </section>
  );
}
