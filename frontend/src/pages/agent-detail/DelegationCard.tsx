import React from 'react';
import { useTranslation } from 'react-i18next';

import Avatar from '../../components/ui/Avatar';
import Chip from '../../components/ui/Chip';
import type { AgentChatMessage } from './chatRuntime';
import { memberToolSummarySentence } from './memberToolSummary';
import { assistantNameForDisplay } from '../assistant/assistantScope';
import './v3Cards.css';

/** "Ask a colleague to review": one row per delegation the member's colleague handed on (design .dele). */
export function isDelegationCardMessage(message: AgentChatMessage): boolean {
  return message.role === 'tool_call' && message.toolName === 'delegate_to_agent'
    && ['delegation', 'colleague_result'].includes(message.toolMemberSummary?.kind || '');
}

/** The colleagues one reply handed work to, one row each under the reply. */
export function DelegationCards({ source, onRetry }: { source: AgentChatMessage[]; onRetry?: (name: string) => void }) {
  return <>{source.filter(isDelegationCardMessage).map((entry, position) => (
    <div key={`dele-${entry.transcriptEventId || entry.id || position}`} className="session-tui-render-cell" style={{ marginBottom: '8px' }}>
      <DelegationCard message={entry} onRetry={onRetry} />
    </div>
  ))}</>;
}

const NAME_KEYS = ['agent_name', 'target_agent_name', 'colleague_name', 'name'];
const ID_KEYS = ['agent_id', 'target_agent_id'];
const stringArg = (args: Record<string, unknown> | undefined, keys: string[]) => keys
  .map((key) => args?.[key]).find((value): value is string => typeof value === 'string' && Boolean(value.trim()))?.trim() || '';

export default function DelegationCard({ message, onRetry }: {
  message: AgentChatMessage;
  /** Ask the same colleague again. Offered only when the colleague did not finish and the member may write. */
  onRetry?: (name: string) => void;
}) {
  const { t } = useTranslation();
  const summary = message.toolMemberSummary;
  if (!summary) return null;
  const rawName = stringArg(message.toolArgs, NAME_KEYS);
  const name = (rawName && assistantNameForDisplay(rawName, t('assistant.title', 'My Assistant')))
    || t('v3Cards.delegation.colleague', 'A colleague');
  const id = stringArg(message.toolArgs, ID_KEYS) || name;
  const state = summary.state === 'in_progress' ? 'run' : summary.state === 'done' ? 'done' : summary.state === 'not_done' ? 'fail' : 'unknown';
  const sentence = memberToolSummarySentence(summary, t as never) || '';
  return (
    <div className={`v3c-dele is-${state}`} data-testid="delegation-card" data-state={state}>
      <Avatar id={id} name={name} size="sm" />
      <span className="v3c-dele-main"><b>{name}</b><span>{sentence}</span></span>
      {state === 'run' && <Chip dot className="v3c-pill-run">{t('v3Cards.delegation.working', 'Working')}</Chip>}
      {state === 'done' && <Chip tone="success">{t('v3Cards.delegation.done', 'Done')}</Chip>}
      {state === 'fail' && onRetry && (
        <button type="button" className="btn btn-sm btn-secondary" data-testid="delegation-retry" onClick={() => onRetry(name)}>
          {t('v3Cards.delegation.retry', 'Ask it to look again')}
        </button>
      )}
    </div>
  );
}
