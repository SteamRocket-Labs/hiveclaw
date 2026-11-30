import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { IconBookmark } from '@tabler/icons-react';

import { knowledgeApi, type PersonalKnowledgeDocumentSummary } from '../../api/domains/knowledge';
import './v3Cards.css';

/** The source the chat upload stored its copy under (backend upload.py: `agent:<id>:<workspace path>`). */
export const personalUploadSource = (agentId: string, path: string) => `agent:${agentId}:${path}`;

/**
 * The statuses of a document that is in the member's materials: queued for reading, ready, or ready with a gap.
 * The list also returns `archived` (removed by the member, kept for "put it back") and `failed` (never read in):
 * neither is saved.
 */
const SAVED_STATUSES = new Set(['queued', 'ready', 'degraded']);

/**
 * A file the member sent is saved in their own materials automatically. This line says so and lets them take it
 * back out ("已存进你的资料 · 移除"). It reads the member's own material list, so it survives a reload; a file that
 * is not in the list (not saved, skipped, or older than the list's window) shows nothing. Removing archives the
 * material; the file in the conversation stays downloadable. Render it only for the colleague's owner: the
 * material belongs to the owner, and the API answers 404 to anyone else.
 */
export default function PersonalSaveNote({ agentId, path }: { agentId: string; path: string }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const list = useQuery({ queryKey: ['v3-personal-documents'], queryFn: () => knowledgeApi.myPersonalDocuments(), staleTime: 60_000, retry: false });
  const [shown, setShown] = useState<'saved' | 'removed' | null>(null);
  const [known, setKnown] = useState<PersonalKnowledgeDocumentSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const source = personalUploadSource(agentId, path);
  // The newest document of this file decides: an archived or failed newest copy means nothing is saved.
  const newest = (list.data?.documents || [])
    .filter((document) => document.source_kind === 'chat_attachment' && document.source_uri === source)
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))[0] || null;
  const listed = newest && SAVED_STATUSES.has(String(newest.status || '').toLowerCase()) ? newest : null;
  const document = known || listed;
  const state = shown ?? (listed ? 'saved' : null);
  if (!document || !state) return null;

  const change = async (next: 'saved' | 'removed') => {
    setBusy(true);
    setFailed(false);
    try {
      if (next === 'removed') await knowledgeApi.myPersonalPatchDocument(document.document_id, { status: 'archived' });
      else await knowledgeApi.myPersonalRestoreDocument(document.document_id);
      setKnown(document);
      setShown(next);
      // The list is cached for a minute: read it again, or coming back to this conversation shows the old state.
      void client.invalidateQueries({ queryKey: ['v3-personal-documents'] });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="v3c-receipt v3c-mem" data-testid="personal-save-note">
      <IconBookmark size={14} aria-hidden="true" />
      {state === 'saved' ? (
        <>
          <span role="status">{t('v3Cards.memory.saved', 'Saved in your materials')}</span>
          <button type="button" className="v3c-link" disabled={busy} onClick={() => void change('removed')}>
            {t('v3Cards.memory.remove', 'Remove')}
          </button>
        </>
      ) : (
        <>
          <span role="status">{t('v3Cards.memory.removed', 'Removed from your materials; the file here can still be downloaded.')}</span>
          <button type="button" className="v3c-link" disabled={busy} onClick={() => void change('saved')}>
            {t('v3Cards.memory.putBack', 'Put it back')}
          </button>
        </>
      )}
      {failed && <span role="alert">{t('v3Cards.memory.failed', 'That did not work. Try again in a moment.')}</span>}
    </div>
  );
}
