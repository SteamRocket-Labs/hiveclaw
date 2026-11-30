import React from 'react';
import { useTranslation } from 'react-i18next';

import type { ThreadItem } from '../../api/domains/threadItems.generated';
import { runtimeFailurePresentation, type RuntimeFailurePresentation } from '../session-workbench/runtimeFailurePresentation';
import type { AgentChatMessage } from './chatRuntime';
import type { RunStepSnapshot } from './chatDisclosureReducer';
import { dedupeSteps, isInternalStep } from './RunDisclosureBlock';
import { openDetailedRecord, toolSteps } from './DetailedRecordDrawer';
import './v3Cards.css';

/** The tool steps of this turn so far: every call since the member's last message, whichever run it belongs to. */
export function turnSteps(timeline: AgentChatMessage[], index: number): RunStepSnapshot[] {
  let from = 0;
  for (let i = index - 1; i >= 0; i -= 1) if (timeline[i].role === 'user') { from = i + 1; break; }
  return toolSteps(timeline.slice(from, index));
}

/**
 * Steps the colleague really finished in this turn before it stopped, counted the way the member's step list counts:
 * the tool calls since the member's last message, in the run disclosure's own step state (legacy and native alike),
 * without the platform's bookkeeping steps and with a retried call counted once. A failed, refused, cancelled or
 * still-waiting step is not finished.
 */
export function stepsDoneBefore(timeline: AgentChatMessage[], index: number): number {
  return dedupeSteps(turnSteps(timeline, index).filter((step) => !isInternalStep(step)))
    .filter((step) => step.status === 'done').length;
}

type Act = 'retry' | 'admin' | 'ask' | 'unsure';
const ACT: Record<RuntimeFailurePresentation['kind'], Act> = {
  retryable: 'retry', rate_limited: 'retry', timeout: 'retry', persistence_error: 'retry',
  auth_or_permission: 'admin', model_missing: 'admin', quota_exhausted: 'admin', unavailable: 'admin',
  empty_search: 'ask', empty_search_summary_failed: 'ask', refused_result: 'ask', terminal_task_read: 'ask',
  running_task_read: 'ask', delivery_unknown: 'unsure',
};

export function isFailureCard(item: ThreadItem): boolean {
  return item.item_type === 'error' && (item.event_type === 'runtime_failure' || item.item_data.code === 'repeated_empty_search');
}

const ACT_FALLBACK: Record<Act, string> = {
  retry: 'You do not need to do anything; you can try again.',
  admin: 'Needs you: ask an administrator to check the settings.',
  ask: 'You do not need to do anything; tell me if you want to go on.',
  unsure: 'Do not send it again yet: it is not certain the other side got it.',
};

/**
 * What the failure card adds to the sentence the platform already gives (the cause): what was done and what
 * was not, whether the member has to act, and the way to the 详细记录. Rendered in the card's action row.
 */
export default function FailureFollowUp({ item, stepsDone, steps }: { item: ThreadItem; stepsDone: number; steps?: RunStepSnapshot[] }) {
  const { t } = useTranslation();
  if (item.item_type !== 'error' || !isFailureCard(item)) return null;
  const presentation = runtimeFailurePresentation(item.item_data.code, item.item_data.retryable === true,
    item.metadata?.delivery_state, item.item_data.reason, item.content);
  if (presentation.kind === 'running_task_read') return null;
  const act = ACT[presentation.kind];
  const done = stepsDone > 0
    ? t('v3Cards.failure.done', '{{count}} steps were finished; the rest was not done.', { count: stepsDone })
    : t('v3Cards.failure.noneDone', 'No step was finished before it stopped.');
  return (
    <>
      <p className="v3c-fail-do" data-testid="failure-follow-up">
        <span>{done}</span>
        <span>{t(`v3Cards.failure.act.${act}`, ACT_FALLBACK[act])}</span>
      </p>
      <button type="button" className="btn btn-ghost" data-testid="failure-open-record" onClick={() => (item.run_id ? openDetailedRecord(item.run_id) : openDetailedRecord(null, steps))}>
        {t('v3Cards.failure.record', 'See the detailed record')}
      </button>
    </>
  );
}
