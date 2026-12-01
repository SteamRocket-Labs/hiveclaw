import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

import { Avatar } from '../../components/ui';
import { useShell, type InflightItem } from './shellContext';
import './InflightBar.css';

/**
 * "在办 N · 等你 M" above the composer (design.html .inflight and .pop). It exists only while something is
 * running or waiting; clicking it lists that work across all colleagues, waiting first. The numbers count
 * colleagues whose latest conversation is running or waiting (the sidebar read), because that is the
 * only cross-colleague work data the product has today; and, in the member's own open conversation, each task it
 * handed to a colleague that is still in hand, one row per task (the Layout merges them in: useDelegatedTasks).
 */
export function InflightBar() {
  const shell = useShell();
  if (!shell || (shell.inflight.running === 0 && shell.inflight.waiting === 0)) return null;
  return <InflightBarInner running={shell.inflight.running} waiting={shell.inflight.waiting} items={shell.inflight.items} />;
}

function InflightBarInner({ running, waiting, items }: { running: number; waiting: number; items: InflightItem[] }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const barRef = useRef<HTMLButtonElement | null>(null);

  // The list is a dialog: focus goes into it when it opens (the first row), and Escape closes it and gives focus back to the bar.
  useEffect(() => {
    if (!open) return;
    wrapRef.current?.querySelector<HTMLElement>('.v3-inflight-row')?.focus();
    const onMouseDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      barRef.current?.focus();
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div className="v3-inflight-wrap" ref={wrapRef}>
      {open && (
        <div className="v3-inflight-pop" role="dialog" aria-label={t('v3Shell.inflight.title', 'In progress')}>
          <div className="v3-inflight-pop-title">{t('v3Shell.inflight.popTitle', 'What every colleague has in hand')}</div>
          {items.map((item) => (
            <button
              key={item.taskId ?? `${item.agentId}:${item.sessionId}`}
              type="button"
              className="v3-inflight-row"
              onClick={() => {
                setOpen(false);
                // A handed-off task opens the colleague's own conversation (its child session is not the member's to open).
                if (!item.agentId) return;
                navigate(`/agents/${encodeURIComponent(item.agentId)}${item.sessionId ? `?session_id=${encodeURIComponent(item.sessionId)}` : ''}#chat`);
              }}
            >
              <Avatar id={item.agentId} name={item.agentName} size="sm" tone={item.isAssistant ? 'ink' : undefined} />
              <span className="v3-inflight-row-main">
                <b>{item.preview || (item.state === 'waiting' ? t('v3Shell.state.waiting', 'Needs your decision') : t('v3Shell.state.running', 'Working'))}</b>
                <span className="v3-inflight-row-meta">{item.agentName}</span>
              </span>
              <span className={`ui-chip ${item.state === 'waiting' ? 'ui-chip-warning' : 'ui-chip-info'}`}>
                {item.state === 'waiting' ? t('v3Shell.state.waiting', 'Needs your decision') : t('v3Shell.state.running', 'Working')}
              </span>
            </button>
          ))}
        </div>
      )}
      <button
        type="button"
        className="v3-inflight"
        ref={barRef}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((value) => !value)}
      >
        {running > 0 && (
          <span>
            <i className="v3-dot is-run ui-breathe" aria-hidden="true" />
            {t('v3Shell.inflight.running', 'Working {{count}}', { count: running })}
          </span>
        )}
        {waiting > 0 && (
          <span className="is-honey">
            <i className="v3-dot is-honey" aria-hidden="true" />
            {t('v3Shell.inflight.waiting', 'Waiting for you {{count}}', { count: waiting })}
          </span>
        )}
      </button>
    </div>
  );
}

export default InflightBar;
