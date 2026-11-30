import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  IconCheck,
  IconDownload,
  IconExternalLink,
  IconFileText,
  IconX,
} from '@tabler/icons-react';

import { fileApi, type FileInfo } from '../../api/domains/files';
import {
  knowledgeApi,
  type PersonalKnowledgeDocumentSummary,
} from '../../api/domains/knowledge';
import MarkdownRenderer from '../../components/MarkdownRenderer';
import Avatar from '../../components/ui/Avatar';
import Select from '../../components/ui/Select';
import Tabs, { type TabItem } from '../../components/ui/Tabs';
import type { Agent } from '../../types';
import { assistantNameForDisplay } from '../assistant/assistantScope';
import {
  formatLibraryDate,
  formatLibraryFileSize,
  isAssistantColleague,
  isBinaryPlaceholderContent,
  parseLibraryTimestamp,
} from './libraryHelpers';

export const WORKSPACE_ROOT_PATH = 'workspace';
const MAX_WORKSPACE_DEPTH = 8;

export interface DeliverableRow {
  key: string;
  agentId: string;
  agentName: string;
  isAssistant: boolean;
  name: string;
  path: string;
  size: number;
  modifiedAt: string;
}

async function listWorkspaceFilesRecursive(
  agentId: string,
  dirPath: string,
  visited: Set<string>,
  depth: number,
): Promise<FileInfo[]> {
  if (depth > MAX_WORKSPACE_DEPTH || visited.has(dirPath)) return [];
  visited.add(dirPath);

  let entries: FileInfo[];
  try {
    entries = await fileApi.list(agentId, dirPath);
  } catch {
    return [];
  }

  const collected: FileInfo[] = [];
  const childDirs: FileInfo[] = [];
  for (const entry of entries) {
    if (!entry || String(entry.name || '').startsWith('.')) continue;
    if (entry.is_dir || entry.type === 'directory') {
      childDirs.push(entry);
    } else {
      collected.push(entry);
    }
  }

  if (childDirs.length > 0) {
    const nested = await Promise.all(
      childDirs.map((dir) => listWorkspaceFilesRecursive(agentId, dir.path, visited, depth + 1)),
    );
    for (const group of nested) {
      collected.push(...group);
    }
  }

  return collected;
}

export async function collectColleagueDeliverables(
  agents: Agent[],
  assistantTitle: string,
): Promise<DeliverableRow[]> {
  const rows = await Promise.all(
    agents.map(async (agent, index) => {
      const files = await listWorkspaceFilesRecursive(agent.id, WORKSPACE_ROOT_PATH, new Set(), 0);
      const displayName = assistantNameForDisplay(agent.name, assistantTitle);
      const assistant = isAssistantColleague(agent, index);
      return files.map((file) => ({
        key: `${agent.id}:${file.path}`,
        agentId: agent.id,
        agentName: displayName,
        isAssistant: assistant,
        name: file.name,
        path: file.path,
        size: typeof file.size === 'number' ? file.size : 0,
        modifiedAt: typeof file.modified_at === 'string' ? file.modified_at : '',
      }));
    }),
  );

  return rows
    .flat()
    .sort((a, b) => parseLibraryTimestamp(b.modifiedAt) - parseLibraryTimestamp(a.modifiedAt));
}

function DeliverablePreviewDrawer({
  item,
  onClose,
}: {
  item: DeliverableRow;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [selectedVersionId, setSelectedVersionId] = useState<string>('current');

  const contentQuery = useQuery({
    queryKey: ['v3-library-deliverable-content', item.agentId, item.path],
    queryFn: () => fileApi.read(item.agentId, item.path),
  });

  const versionsQuery = useQuery({
    queryKey: ['v3-library-deliverable-versions', item.agentId, item.path],
    queryFn: () => fileApi.versions(item.agentId, item.path, 0, 20),
  });

  const versionContentQuery = useQuery({
    queryKey: ['v3-library-deliverable-version-content', item.agentId, item.path, selectedVersionId],
    queryFn: () => fileApi.readVersion(item.agentId, item.path, selectedVersionId),
    enabled: selectedVersionId !== 'current',
  });

  const versions = versionsQuery.data?.versions ?? [];
  const activeContent =
    selectedVersionId === 'current'
      ? contentQuery.data?.content
      : versionContentQuery.data?.content;
  const isLoading =
    selectedVersionId === 'current' ? contentQuery.isLoading : versionContentQuery.isLoading;
  const isError =
    selectedVersionId === 'current' ? contentQuery.isError : versionContentQuery.isError;
  const isBinaryPreview =
    isBinaryPlaceholderContent(activeContent)
    || (selectedVersionId !== 'current' && Boolean(versionContentQuery.data?.is_binary));
  const isMarkdown = /\.(md|markdown)$/i.test(item.name);

  const handleDownload = async () => {
    try {
      const blob = await fileApi.download(item.agentId, item.path);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = item.name;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch {
      // Download error stays quiet; user can retry via colleague workspace.
    }
  };

  return (
    <div className="v3-lib-drawer-overlay" role="presentation" onClick={onClose}>
      <aside
        className="v3-lib-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={item.name}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="v3-lib-drawer-head">
          <IconFileText size={16} stroke={1.75} className="v3-lib-muted-ic" aria-hidden="true" />
          <b>{item.name}</b>
          {versions.length > 0 && (
            <select
              className="v3-lib-select"
              aria-label={t('v3Library.results.versionLabel', 'Version')}
              value={selectedVersionId}
              onChange={(event) => setSelectedVersionId(event.target.value)}
            >
              <option value="current">{t('v3Library.results.currentVersion', 'Current version')}</option>
              {versions.map((ver, index) => (
                <option key={ver.version_id} value={ver.version_id}>
                  {t('v3Library.results.versionItem', 'Version {{version}}', {
                    version: versions.length - index,
                  })}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="ui-icon-btn"
            aria-label={t('v3Library.results.download', 'Download')}
            onClick={() => void handleDownload()}
          >
            <IconDownload size={16} stroke={1.75} />
          </button>
          <button
            type="button"
            className="ui-icon-btn"
            aria-label={t('v3Library.close', 'Close')}
            onClick={onClose}
          >
            <IconX size={16} stroke={1.75} />
          </button>
        </div>

        <div className="v3-lib-drawer-body">
          {isLoading ? (
            <p className="v3-lib-empty-text">
              {t('v3Library.results.loadingPreview', 'Opening file…')}
            </p>
          ) : isBinaryPreview ? (
            <p className="v3-lib-empty-text">
              {t('v3Library.results.binaryPreviewUnavailable', 'This file cannot be previewed directly. You can download it.')}
            </p>
          ) : isError || activeContent == null ? (
            <p className="v3-lib-empty-text">
              {t('v3Library.results.previewUnavailable', 'Preview is not available for this file. You can download it instead.')}
            </p>
          ) : isMarkdown ? (
            <MarkdownRenderer content={activeContent} />
          ) : (
            <pre className="v3-lib-code-preview">{activeContent}</pre>
          )}
        </div>

        <div className="v3-lib-drawer-foot">
          <span className="v3-lib-meta">{item.agentName}</span>
          <Link to={`/agents/${encodeURIComponent(item.agentId)}`} className="btn btn-sm">
            <IconExternalLink size={14} stroke={1.75} />
            {t('v3Library.results.openColleague', 'Open colleague')}
          </Link>
        </div>
      </aside>
    </div>
  );
}

/** 全部 plus four colleagues is what the prototype shows as chips; more than that becomes one select. */
const MAX_FILTER_CHIPS = 5;

export default function LibraryResultsTab({
  agents,
  deliverables,
  isLoading,
  personalDocuments,
  filterQuery,
  onSavedToMine,
}: {
  agents: Agent[];
  deliverables: DeliverableRow[];
  isLoading: boolean;
  personalDocuments: PersonalKnowledgeDocumentSummary[];
  filterQuery: string;
  onSavedToMine: (documentId: string) => void;
}) {
  const { t } = useTranslation();
  const [selectedAgentId, setSelectedAgentId] = useState<string>('all');
  const [previewItem, setPreviewItem] = useState<DeliverableRow | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [savedKeys, setSavedKeys] = useState<Record<string, boolean>>({});
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const savedLookup = useMemo(() => {
    const uris = new Set<string>();
    const titles = new Set<string>();
    for (const doc of personalDocuments) {
      if (doc.status === 'archived' || doc.status === 'failed') continue;
      if (doc.source_uri) uris.add(doc.source_uri);
      titles.add(doc.title.trim().toLowerCase());
    }
    return { uris, titles };
  }, [personalDocuments]);

  const tabItems = useMemo<TabItem<string>[]>(() => {
    const items: TabItem<string>[] = [
      { value: 'all', label: t('v3Library.results.allColleagues', 'All') },
    ];
    for (const agent of agents) {
      items.push({
        value: agent.id,
        label: assistantNameForDisplay(agent.name, t('assistant.title', 'My Assistant')),
      });
    }
    return items;
  }, [agents, t]);

  const filtered = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    return deliverables.filter((item) => {
      if (selectedAgentId !== 'all' && item.agentId !== selectedAgentId) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q)
        || item.agentName.toLowerCase().includes(q)
        || item.path.toLowerCase().includes(q)
      );
    });
  }, [deliverables, filterQuery, selectedAgentId]);

  const saveMutation = useMutation({
    mutationFn: async (item: DeliverableRow) => {
      const importAsFile = async () => {
        const blob = await fileApi.download(item.agentId, item.path);
        const fileObj = new File([blob], item.name, {
          type: blob.type || 'application/octet-stream',
        });
        return knowledgeApi.myPersonalImportFile(fileObj, {
          title: item.name,
          agent_searchable: true,
          sensitivity: 'internal',
        });
      };

      const file = await fileApi.read(item.agentId, item.path);
      if (isBinaryPlaceholderContent(file.content)) {
        return importAsFile();
      }

      return knowledgeApi.myPersonalIngest({
        title: item.name,
        markdown: file.content || item.name,
        source_kind: 'agent',
        source_uri: `workspace://${item.agentId}/${item.path}`,
        agent_searchable: true,
        sensitivity: 'internal',
      });
    },
    onSuccess: (result, item) => {
      setSavingKey(null);
      const errorCode = (result as { error_code?: string | null } | undefined)?.error_code;
      if (result?.status === 'failed' || Boolean(errorCode)) {
        setRowErrors((prev) => ({
          ...prev,
          [item.key]: t(
            'v3Library.results.saveImportFailed',
            'This file cannot be converted and was not saved to library.',
          ),
        }));
        return;
      }
      setRowErrors((prev) => {
        if (!(item.key in prev)) return prev;
        const next = { ...prev };
        delete next[item.key];
        return next;
      });
      setSavedKeys((prev) => ({ ...prev, [item.key]: true }));
      setNotice({
        kind: 'ok',
        text: t('v3Library.results.savedToast', 'Saved to My files so any of your colleagues can reference it.'),
      });
      onSavedToMine(result.document_id);
    },
    onError: (_err, item) => {
      setSavingKey(null);
      setRowErrors((prev) => ({
        ...prev,
        [item.key]: t('v3Library.results.saveFailed', 'Could not save this file. Please try again.'),
      }));
    },
  });

  const isSaved = (item: DeliverableRow): boolean => {
    if (savedKeys[item.key]) return true;
    const uri = `workspace://${item.agentId}/${item.path}`;
    return savedLookup.uris.has(uri) || savedLookup.titles.has(item.name.trim().toLowerCase());
  };

  return (
    <div className="v3-lib-col">
      <div className="v3-lib-pg-title">
        <h2>{t('v3Library.results.title', 'Results')}</h2>
        <p>
          {t('v3Library.results.intro', 'Files your colleagues produced for you. Open, download, or inspect versions; colleagues read your latest edits next time.',
          )}
        </p>
      </div>

      {notice && (
        <div
          className={notice.kind === 'error' ? 'v3-lib-alert' : 'v3-lib-receipt'}
          role={notice.kind === 'error' ? 'alert' : 'status'}
        >
          {notice.kind === 'ok' && <IconCheck size={15} stroke={1.8} aria-hidden="true" />}
          <span>{notice.text}</span>
        </div>
      )}

      {tabItems.length > 1 && (tabItems.length <= MAX_FILTER_CHIPS ? (
        <Tabs
          items={tabItems}
          value={selectedAgentId}
          onChange={setSelectedAgentId}
          aria-label={t('v3Library.results.filterLabel', 'Filter by colleague')}
        />
      ) : (
        // v3 w2: past a handful of colleagues the chips wrapped into a block that pushed the files off the first screen.
        <Select
          className="v3-lib-filter"
          value={selectedAgentId}
          onChange={(event) => setSelectedAgentId(event.target.value)}
          aria-label={t('v3Library.results.filterLabel', 'Filter by colleague')}
        >
          {tabItems.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
        </Select>
      ))}

      <div className="v3-lib-list">
        {isLoading ? (
          <div className="v3-lib-empty-row">{t('common.loading', 'Loading...')}</div>
        ) : filtered.length === 0 ? (
          <div className="v3-lib-empty-row">
            {selectedAgentId === 'all'
              ? t('v3Library.results.empty', 'No files from colleagues yet. Ask a colleague to write a report or summary and it will appear here.',
                )
              : t('v3Library.results.emptyFiltered', 'This colleague has not produced any files yet.')}
          </div>
        ) : (
          filtered.map((item) => {
            const alreadySaved = isSaved(item);
            const rowError = rowErrors[item.key];
            const sizeLabel = formatLibraryFileSize(item.size);
            const subParts = [
              item.agentName,
              sizeLabel || null,
              alreadySaved ? t('v3Library.results.savedToMine', 'In my files') : null,
            ].filter(Boolean);
            const timeLabel = formatLibraryDate(item.modifiedAt);
            return (
              <div key={item.key} className={`v3-lib-row${rowError ? ' has-row-error' : ''}`}>
                <Avatar
                  id={item.agentId}
                  name={item.agentName}
                  tone={item.isAssistant ? 'ink' : undefined}
                  size="md"
                  className="v3-lib-row-av"
                />
                <div className="v3-lib-row-main">
                  <b>{item.name}</b>
                  <span className="v3-lib-row-sub">{subParts.join(' · ')}</span>
                  {timeLabel && <span className="v3-lib-meta">{timeLabel}</span>}
                </div>
                <div className="v3-lib-row-end">
                  {!alreadySaved && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={savingKey === item.key}
                      onClick={() => {
                        setNotice(null);
                        setRowErrors((prev) => {
                          if (!(item.key in prev)) return prev;
                          const next = { ...prev };
                          delete next[item.key];
                          return next;
                        });
                        setSavingKey(item.key);
                        saveMutation.mutate(item);
                      }}
                    >
                      {savingKey === item.key
                        ? t('v3Library.results.savingToMine', 'Saving…')
                        : t('v3Library.results.saveToMine', 'Save to library')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setPreviewItem(item)}
                  >
                    {t('v3Library.results.open', 'Open')}
                  </button>
                </div>
                {rowError && (
                  <div className="v3-lib-row-error" role="alert">
                    {rowError}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      <p className="v3-lib-meta">
        {t('v3Library.results.footnote', 'Unsaved results stay with the colleague who created them. Saving to library lets all your colleagues reference them privately.',
        )}
      </p>

      {previewItem && (
        <DeliverablePreviewDrawer item={previewItem} onClose={() => setPreviewItem(null)} />
      )}
    </div>
  );
}
