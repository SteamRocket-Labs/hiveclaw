import React from 'react';
import { IconCheck, IconChevronRight, IconClock, IconX } from '@tabler/icons-react';

import './v3Cards.css';

/** HH:MM in the member's language, 24-hour; empty when the time is missing or not a date. */
export function formatClock(iso: string | null | undefined, language: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString(language || undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
}

/**
 * A decided approval collapses to one past-tense line (design .receipt) that opens to what was decided.
 * Without a body it is a plain line; with one the whole line is the toggle.
 */
export function ReceiptFold({ tone = 'ok', label, time, open, children, testId }: {
  tone?: 'ok' | 'no' | 'wait';
  label: React.ReactNode;
  /** Already formatted, for example "你批准于 14:02". */
  time?: string;
  open?: boolean;
  children?: React.ReactNode;
  testId?: string;
}) {
  const Icon = tone === 'no' ? IconX : tone === 'wait' ? IconClock : IconCheck;
  const head = (
    <>
      <Icon size={15} aria-hidden="true" />
      <span role="status" className="v3c-receipt-label">{label}</span>
    </>
  );
  const clock = time ? <span className="v3c-receipt-time">· {time}</span> : null;
  const className = `v3c-receipt${tone === 'no' ? ' is-no' : tone === 'wait' ? ' is-wait' : ''}`;
  if (!children) return <div className={className} data-testid={testId}>{head}{clock}</div>;
  return (
    <details className={`${className} v3c-receipt-fold`} open={open} data-testid={testId}>
      <summary>
        {head}
        {/* The time and the chevron wrap together: on a phone the chevron never sits alone on a line. */}
        <span className="v3c-receipt-tail">
          {clock}
          <IconChevronRight className="v3c-receipt-chev" size={13} aria-hidden="true" />
        </span>
      </summary>
      <div className="v3c-receipt-body">{children}</div>
    </details>
  );
}
