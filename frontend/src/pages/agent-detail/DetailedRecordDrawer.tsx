import React from 'react';
import { useTranslation } from 'react-i18next';
import { IconCopy, IconX } from '@tabler/icons-react';

import { showAppToast } from '../../components/AppDialogs';
import type { AgentChatMessage } from './chatRuntime';
import './v3Cards.css';

/**
 * 详细记录 (design .drawer): the steps of the conversation as an engineer or administrator reads them,
 * one row per tool call: time, tool, what it touched, how long it took, whether it worked.
 * The link that opens it lives in the message list (and the failure card); both call openDetailedRecord().
 */
const OPEN_EVENT = 'hc:detailed-record';

export function openDetailedRecord(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(OPEN_EVENT));
}

export type RecordRow = {
  key: string;
  time: string | null;
  tool: string;
  source: string;
  durationMs: number | null;
  state: 'ok' | 'bad' | 'running';
};

const SOURCE_KEYS = ['path', 'file_path', 'filename', 'file', 'url', 'query', 'command', 'name', 'title', 'target', 'text', 'content'];

/** What the step touched: the first meaningful argument, cut short. Never the whole payload. */
export function stepSource(args: Record<string, unknown> | undefined): string {
  if (!args) return '';
  const pick = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : '');
  const text = SOURCE_KEYS.map((key) => pick(args[key])).find(Boolean)
    || Object.values(args).map(pick).find(Boolean) || '';
  const single = text.replace(/\s+/g, ' ');
  return single.length > 110 ? `${single.slice(0, 110)}…` : single;
}

export function recordRows(messages: AgentChatMessage[]): RecordRow[] {
  const rows: RecordRow[] = [];
  const seen = new Set<string>();
  const visit = (message: AgentChatMessage, index: number) => {
    message.runSourceMessages?.forEach(visit);
    if (message.role !== 'tool_call' || !message.toolName) return;
    const meta = message.toolMeta as { kind?: string; durationMs?: number | null; status?: string | null } | null | undefined;
    const step = meta?.kind === 'runtime_step' ? meta : null;
    const key = message.transcriptEventId || message.eventToolCallId || message.id || `${message.timestamp}:${message.toolName}:${index}`;
    if (seen.has(key)) return;
    seen.add(key);
    const status = String(step?.status || '').toLowerCase();
    rows.push({
      key,
      time: message.timestamp || null,
      tool: message.toolName,
      source: stepSource(message.toolArgs),
      durationMs: typeof step?.durationMs === 'number' ? step.durationMs : null,
      state: message.toolStatus === 'running' ? 'running' : ['failed', 'error', 'cancelled'].includes(status) ? 'bad' : 'ok',
    });
  };
  messages.forEach(visit);
  return rows;
}

function clockWithSeconds(iso: string | null, language: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? '' : date.toLocaleTimeString(language || undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

// One decimal for short steps ("0.6 s"), whole seconds once it is long ("120 s").
const seconds = (ms: number) => `${ms >= 100_000 ? Math.round(ms / 1000) : (ms / 1000).toFixed(1)} s`;

export default function DetailedRecordDrawer({ messages, sessionId }: { messages: AgentChatMessage[]; sessionId?: string | null }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = React.useState(false);
  const closeRef = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(OPEN_EVENT, show);
    return () => window.removeEventListener(OPEN_EVENT, show);
  }, []);
  React.useEffect(() => {
    if (!open) return undefined;
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  const rows = React.useMemo(() => (open ? recordRows(messages) : []), [open, messages]);
  if (!open) return null;

  const language = i18n?.language || 'en';
  const spent = rows.reduce((sum, row) => sum + (row.durationMs || 0), 0);
  const summary = rows.length
    ? [t('v3Cards.record.steps', '{{count}} steps', { count: rows.length }), spent ? t('v3Cards.record.spent', '{{time}} in total', { time: seconds(spent) }) : '']
      .filter(Boolean).join(' · ')
    : '';
  const copy = async () => {
    const text = [`session ${sessionId || '-'}`, ...rows.map((row) => [clockWithSeconds(row.time, language), row.tool, row.source,
      row.durationMs != null ? seconds(row.durationMs) : '', row.state === 'bad' ? 'failed' : row.state === 'running' ? 'running' : 'ok'].filter(Boolean).join('  '))].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      showAppToast(t('v3Cards.record.copied', 'Diagnostics copied.'), 'success');
    } catch {
      showAppToast(t('v3Cards.record.copyFailed', 'Could not copy. Select the rows and copy them by hand.'), 'error');
    }
  };

  return (
    <>
      <button type="button" className="v3c-scrim" tabIndex={-1} aria-label={t('common.close', 'Close')} onClick={() => setOpen(false)} />
      <aside className="v3c-drawer" role="dialog" aria-modal="true" aria-label={t('v3Cards.record.title', 'Detailed record')} data-testid="detailed-record-drawer">
        <div className="v3c-drawer-head">
          <b>{t('v3Cards.record.title', 'Detailed record')}</b>
          <button ref={closeRef} type="button" className="v3c-icon-btn" onClick={() => setOpen(false)}
            aria-label={t('common.close', 'Close')} title={t('common.close', 'Close')}><IconX size={16} /></button>
        </div>
        <p className="v3c-meta">{t('v3Cards.record.hint', 'For engineers and administrators. You do not need to open this in daily use.')}</p>
        {rows.length ? (
          <ol className="v3c-raw">
            {rows.map((row) => (
              <li key={row.key} data-state={row.state}>
                <span className="t">{clockWithSeconds(row.time, language)}</span>
                <code className="tool">{row.tool}</code>
                <span className="d">{row.durationMs != null ? seconds(row.durationMs) : ''}</span>
                <span className={`s ${row.state === 'bad' ? 'bad' : 'ok'}`} aria-label={row.state === 'bad' ? t('v3Cards.record.failed', 'Failed') : row.state === 'running' ? t('v3Cards.record.running', 'Running') : t('v3Cards.record.ok', 'Done')}>
                  {row.state === 'bad' ? '✗' : row.state === 'running' ? '…' : '✓'}
                </span>
                {row.source && <span className="arg">{row.source}</span>}
              </li>
            ))}
          </ol>
        ) : <p className="v3c-meta">{t('v3Cards.record.empty', 'This conversation has no recorded steps yet.')}</p>}
        {summary && <p className="v3c-meta">{summary}</p>}
        {rows.length > 0 && (
          <div>
            <button type="button" className="btn btn-sm btn-secondary" onClick={() => void copy()}>
              <IconCopy size={14} aria-hidden="true" />{t('v3Cards.record.copy', 'Copy diagnostics')}
            </button>
          </div>
        )}
      </aside>
    </>
  );
}
