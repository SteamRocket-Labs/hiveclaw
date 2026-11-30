// @vitest-environment jsdom
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n from 'i18next';
import zh from '../../i18n/zh.json';
import en from '../../i18n/en.json';
import { consumeSessionEnvelope, projectSessionEventStoreToMessages } from '../agent-detail/sessionEventConsumer';
import type { ChatTranscriptEventPayload } from '../agent-detail/chatRuntime';
import type { SessionEventV2 } from './sessionEventStore';
import { storedFailureSentenceForMember } from './runtimeFailurePresentation';
import { ThreadItemRenderer } from './ThreadItemRenderer';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: i18n.t.bind(i18n), i18n }) }));
beforeAll(async () => {
  await i18n.init({ lng: 'zh', resources: { zh: { translation: zh }, en: { translation: en } }, initImmediate: false });
});
afterEach(cleanup);

const BANNED = /如实说明|口径|待确认|可回溯/;
const BARE = '这次任务的结果待确认。';
// What runtime_terminal_settlement.py stores on a failed delegation's run event: the frozen sentence of
// runtime_display_status.runtime_failure_observation. A colleague stopped by the loop guard after reading a
// needs-reconciliation task again carries the prefixed form.
const STORED = '任务结果未变化，已停止本次处理：这次任务的结果待确认。';

function failedDelegationCard(failureCode: string, message: string) {
  const event: SessionEventV2 = {
    schema: 'hive.session_event', schema_version: 2, event_id: 'run-failed', sequence: 1,
    tenant_id: 'tenant', scope: { level: 'run', session_id: 'session', thread_id: 'session', turn_id: 'turn', run_id: 'run' },
    item_id: 'run', item_kind: 'run', kind: 'run.failed', lifecycle: 'failed',
    payload_schema: 'hive.session.payload.run.failed.v2', actor: { type: 'runtime' },
    visibility: { audience: 'direct_user' }, occurred_at: '2026-11-30T00:00:00Z', persisted_at: '2026-11-30T00:00:00Z',
    payload: { reason_code: 'agent_failed', task_type: 'delegation', started_at: '2026-11-30T00:00:00Z',
      completed_at: '2026-11-30T00:00:05Z', message, failure_code: failureCode },
  };
  const { store } = consumeSessionEnvelope(event as unknown as ChatTranscriptEventPayload, undefined, 0);
  if (!store) throw new Error('run_not_consumed');
  const projected = projectSessionEventStoreToMessages(store).find((entry) => entry.eventType === 'run');
  if (!projected?.threadItem) throw new Error('run_not_projected');
  return { message: projected, item: projected.threadItem };
}

it('v3 w3: a failed colleague card reads the needs-reconciliation stop in plain words, never 待确认, and the stored message is unchanged', async () => {
  await i18n.changeLanguage('zh');
  const { message, item } = failedDelegationCard('identical_terminal_task_read', STORED);
  const { container } = render(<ThreadItemRenderer item={item} />);
  expect(container.textContent).toContain('任务结果未变化，已停止本次处理：这次任务的结果还没有核对完。');
  expect(container.textContent).not.toMatch(BANNED);
  // Display only: the stored record keeps the exact bytes the backend compares.
  expect(message.sessionItem?.payload.message).toBe(STORED);
});

it('v3 w3: the bare sentence, and the other stored stop sentences', async () => {
  await i18n.changeLanguage('zh');
  const bare = render(<ThreadItemRenderer item={failedDelegationCard('task_needs_reconciliation', BARE).item} />);
  expect(bare.container.textContent).toContain('这次任务的结果还没有核对完。');
  expect(bare.container.textContent).not.toMatch(BANNED);
  bare.unmount();
  // Every other frozen sentence keeps reading exactly as stored.
  for (const [code, stored] of [['delegation_timeout', '没在时限内完成这项任务。'], ['task_failed', '这次执行失败，没有完成。'],
    ['task_killed', '这次任务已停止。'], ['identical_terminal_task_read', '任务结果未变化，已停止本次处理：这次执行失败，没有完成。']]) {
    const card = render(<ThreadItemRenderer item={failedDelegationCard(code, stored).item} />);
    expect(card.container.textContent).toContain(stored);
    card.unmount();
  }
});

it('v3 w3: the plain sentence exists in both languages and carries none of the four words', () => {
  expect(zh.sessionWorkbench.threadItem.failure.resultNotChecked).toBe('这次任务的结果还没有核对完。');
  for (const catalog of [zh, en]) expect(catalog.sessionWorkbench.threadItem.failure.resultNotChecked).not.toMatch(BANNED);
  const t = (key: string, fallback: string) => (key === 'sessionWorkbench.threadItem.failure.resultNotChecked' ? 'PLAIN' : fallback);
  expect(storedFailureSentenceForMember(BARE, t)).toBe('PLAIN');
  expect(storedFailureSentenceForMember(STORED, t)).toBe('任务结果未变化，已停止本次处理：PLAIN');
  expect(storedFailureSentenceForMember('这次执行失败，没有完成。', t)).toBe('这次执行失败，没有完成。');
  // A sentence that merely contains the words in other prose is not rewritten.
  expect(storedFailureSentenceForMember(`同事说：${BARE}`, t)).toBe(`同事说：${BARE}`);
});
