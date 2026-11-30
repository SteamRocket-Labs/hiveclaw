import React from 'react';
import { useTranslation } from 'react-i18next';
import { IconCopy, IconX } from '@tabler/icons-react';

import { showAppToast } from '../../components/AppDialogs';
import { agentChatMessageRunId, isSameSessionRunId, type AgentChatMessage } from './chatRuntime';
import { buildRunTimelineFromMessages, type RunStepSnapshot } from './chatDisclosureReducer';
import './v3Cards.css';

/**
 * 详细记录 (design .drawer): the steps of one run as an engineer or administrator reads them,
 * one row per tool call: time, tool, what it touched, how long it took, whether it worked.
 * The link that opens it lives in the message list (and the failure card); both call openDetailedRecord()
 * with their run, or, when the block has no run id, with their own steps. Opened with neither (the page header),
 * it shows the page's live run, else the latest run.
 */
const OPEN_EVENT = 'hc:detailed-record';

export function openDetailedRecord(runId?: string | null, steps?: RunStepSnapshot[]): void {
  // Used directly as a click handler, the argument can be the click event: only a string names a run.
  if (typeof window !== 'undefined') {
    const run = typeof runId === 'string' ? runId : null;
    window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: Array.isArray(steps) ? { runId: run, steps } : { runId: run } }));
  }
}

export type RecordRow = {
  key: string;
  time: string | null;
  tool: string;
  source: string;
  durationMs: number | null;
  /** ok = done, bad = failed or cancelled, running = still going, unfinished = waiting or interrupted. */
  state: 'ok' | 'bad' | 'running' | 'unfinished';
};

const toolNameOfStep = (step: RunStepSnapshot): string => {
  const name = (step.details as { toolName?: unknown } | null)?.toolName;
  return typeof name === 'string' ? name : '';
};

/** Every tool call of the conversation once, in order, including the runs an answer carries as `runSourceMessages`. */
export function toolCallMessages(messages: AgentChatMessage[]): AgentChatMessage[] {
  const calls: AgentChatMessage[] = [];
  const seen = new Set<string>();
  const visit = (message: AgentChatMessage, index: number) => {
    message.runSourceMessages?.forEach(visit);
    if (message.role !== 'tool_call' || !message.toolName) return;
    const key = message.transcriptEventId || message.eventToolCallId || message.id || `${message.timestamp}:${message.toolName}:${index}`;
    if (seen.has(key)) return;
    seen.add(key);
    calls.push(message);
  };
  messages.forEach(visit);
  return calls;
}

/** The run of the last tool call that names one: the conversation's latest run. Null when no call names its run. */
function latestRunId(calls: AgentChatMessage[]): string | null {
  for (let index = calls.length - 1; index >= 0; index -= 1) {
    const runId = agentChatMessageRunId(calls[index]);
    if (runId) return runId;
  }
  return null;
}

/**
 * The tool steps as the run disclosure computes them (chatDisclosureReducer): the same state and duration for the
 * legacy and the native Session V2 shape, and the same member-safe summary (a file name, a host, a query) as the
 * step the member sees. The drawer adds no second rule for state, duration or what a step touched.
 * `runId` picks that run's calls (none: every call in `messages`; a conversation whose calls name no run is one run).
 * A call still open is running only in `liveRunId`, the page's real active run; in any other run, or once the run
 * failed or was stopped, it is unfinished.
 */
export function toolSteps(messages: AgentChatMessage[], runId?: string | null, liveRunId?: string | null): RunStepSnapshot[] {
  const all = toolCallMessages(messages);
  const calls = runId && all.some((call) => agentChatMessageRunId(call))
    ? all.filter((call) => isSameSessionRunId(agentChatMessageRunId(call), runId)) : all;
  return buildRunTimelineFromMessages(calls, { activeRun: isSameSessionRunId(runId, liveRunId) })
    .steps.filter((step) => toolNameOfStep(step));
}

export function recordRowsOf(steps: RunStepSnapshot[]): RecordRow[] {
  return steps.filter((step) => toolNameOfStep(step)).map((step) => ({
    key: step.id,
    time: step.startedAt || null,
    tool: toolNameOfStep(step),
    source: step.summary || '',
    durationMs: typeof step.durationMs === 'number' ? step.durationMs : null,
    state: step.status === 'done' ? 'ok'
      : step.status === 'failed' || step.status === 'cancelled' ? 'bad'
        : step.status === 'running' ? 'running' : 'unfinished',
  }));
}

export const recordRows = (messages: AgentChatMessage[], runId?: string | null, liveRunId?: string | null): RecordRow[] =>
  recordRowsOf(toolSteps(messages, runId, liveRunId));

function clockWithSeconds(iso: string | null, language: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? '' : date.toLocaleTimeString(language || undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

// One decimal for short steps ("0.6 s"), whole seconds once it is long ("120 s").
const seconds = (ms: number) => `${ms >= 100_000 ? Math.round(ms / 1000) : (ms / 1000).toFixed(1)} s`;

export default function DetailedRecordDrawer({ messages, sessionId, live = false, activeRunId = null }: { messages: AgentChatMessage[]; sessionId?: string | null; live?: boolean; activeRunId?: string | null }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = React.useState(false);
  const [target, setTarget] = React.useState<{ runId: string | null; steps: RunStepSnapshot[] | null }>({ runId: null, steps: null });
  const closeRef = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => {
    const show = (event: Event) => {
      const detail = (event as CustomEvent<{ runId?: string | null; steps?: RunStepSnapshot[] | null }>).detail;
      setTarget({ runId: detail?.runId ?? null, steps: detail?.steps ?? null });
      setOpen(true);
    };
    window.addEventListener(OPEN_EVENT, show);
    return () => window.removeEventListener(OPEN_EVENT, show);
  }, []);
  // The record belongs to the conversation it was opened in.
  React.useEffect(() => setOpen(false), [sessionId]);
  React.useEffect(() => {
    if (!open) return undefined;
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  // The live run only counts while the page says it is live.
  const liveRunId = live ? activeRunId : null;
  const { rows, ofRun } = React.useMemo(() => {
    if (!open) return { rows: [], ofRun: false };
    if (target.steps && !target.runId) return { rows: recordRowsOf(target.steps), ofRun: true };
    // Opened with neither a run nor steps (the page header): the live run, else the latest one that names itself.
    const wanted = target.runId || liveRunId || latestRunId(toolCallMessages(messages));
    return { rows: recordRows(messages, wanted, liveRunId), ofRun: Boolean(wanted) };
  }, [open, messages, target, liveRunId]);
  if (!open) return null;

  const language = i18n?.language || 'en';
  const spent = rows.reduce((sum, row) => sum + (row.durationMs || 0), 0);
  const summary = rows.length
    ? [t('v3Cards.record.steps', '{{count}} steps', { count: rows.length }), spent ? t('v3Cards.record.spent', '{{time}} in total', { time: seconds(spent) }) : '']
      .filter(Boolean).join(' · ')
    : '';
  const copy = async () => {
    const text = [`session ${sessionId || '-'}`, ...rows.map((row) => [clockWithSeconds(row.time, language), row.tool, row.source,
      row.durationMs != null ? seconds(row.durationMs) : '', row.state === 'bad' ? 'failed' : row.state === 'running' ? 'running' : row.state === 'unfinished' ? 'not finished' : 'ok'].filter(Boolean).join('  '))].join('\n');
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
                <span className={`s${row.state === 'bad' ? ' bad' : row.state === 'ok' ? ' ok' : ''}`} aria-label={row.state === 'bad' ? t('v3Cards.record.failed', 'Failed') : row.state === 'running' ? t('v3Cards.record.running', 'Running') : row.state === 'unfinished' ? t('v3Cards.record.unfinished', 'Not finished') : t('v3Cards.record.ok', 'Done')}>
                  {row.state === 'bad' ? '✗' : row.state === 'ok' ? '✓' : '…'}
                </span>
                {row.source && <span className="arg">{row.source}</span>}
              </li>
            ))}
          </ol>
        ) : <p className="v3c-meta">{ofRun ? t('v3Cards.record.emptyRun', 'This run has no recorded steps.') : t('v3Cards.record.empty', 'This conversation has no recorded steps yet.')}</p>}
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
