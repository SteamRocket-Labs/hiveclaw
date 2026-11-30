// @vitest-environment jsdom
// v3 wave 5, steps (run 53 weekly-steps): a command that failed and was then run again successfully is not a red row.
// Commands have no path to pair on, so a failed command is repaired by a later successful command of the same tool (and of
// the same script when both name one). Messages use the field names the runtime really sends: the typed
// `code_execution_result` of the session item decides whether a command went well (exit code 0) or not.
import { cleanup, render } from '@testing-library/react';
import i18n from 'i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import { saveShowProcessDetail } from '../../utils/processDetailPreference';
import { buildRunTimelineFromMessages, repairedFailureIds, type RunTimelineSnapshot } from './chatDisclosureReducer';
import type { AgentChatMessage } from './chatRuntime';
import RunDisclosureBlock from './RunDisclosureBlock';
import { openRun, stepRows, stepSentences } from './runDisclosureTestHelpers';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, fallback?: string, values?: Record<string, unknown>) =>
    translateFromCatalog(zh, key, fallback, values) }),
}));
const originalLanguage = i18n.language;
beforeEach(() => { Object.assign(i18n, { language: 'zh' }); });
afterEach(() => { cleanup(); saveShowProcessDetail(false); Object.assign(i18n, { language: originalLanguage }); });

const at = (second: number) => `2026-11-30T12:00:${String(second).padStart(2, '0')}Z`;

/** A settled command as the member's transcript carries it: the typed execution result says how it ended. */
function command(id: string, toolName: string, toolArgs: Record<string, unknown>, second: number, exitCode: number): AgentChatMessage {
  return {
    id, role: 'tool_call', content: '', toolName, toolArgs, toolStatus: 'done', toolResult: 'ok', timestamp: at(second),
    sessionItem: { payload: { code_execution_result: { exit_code: exitCode, timed_out: false } } },
  } as unknown as AgentChatMessage;
}
const failedRun = (id: string, second: number, toolName = 'execute_code', toolArgs: Record<string, unknown> = {}) => command(id, toolName, toolArgs, second, 1);
const okRun = (id: string, second: number, toolName = 'execute_code', toolArgs: Record<string, unknown> = {}) => command(id, toolName, toolArgs, second, 0);

function finishedTimeline(messages: AgentChatMessage[]): RunTimelineSnapshot {
  return { ...buildRunTimelineFromMessages(messages, { turnStartedAt: at(0) }), status: 'done' };
}
function view(messages: AgentChatMessage[]) {
  return render(<MemoryRouter><RunDisclosureBlock timeline={finishedTimeline(messages)} /></MemoryRouter>);
}
const countsOf = (container: HTMLElement) => (container.querySelector('.v3-act-parts')?.textContent || '').trim();
const red = (container: HTMLElement) => container.querySelectorAll('.is-bad, [aria-label="未完成"], .v3-act-st.is-bad');

describe('a failed command that a later command of the same tool fixed', () => {
  it('failed, ok, failed, ok: no red row, and the 跑了 group counts the two that succeeded (run 53 weekly-steps)', () => {
    const { container } = view([failedRun('c1', 1), okRun('c2', 2), failedRun('c3', 3), okRun('c4', 4)]);
    expect(countsOf(container)).toBe('跑了 2 条命令');
    expect(red(container)).toHaveLength(0);
    openRun(container);
    expect(stepSentences(container)).toEqual(['跑了 2 条命令']);
    expect(red(container)).toHaveLength(0);
    expect(container.querySelector('[data-status="failed"]')).toBeNull();
    expect(container.textContent).not.toContain('运行命令');
  });

  it('the repaired failure sits among other rows: the row of the command that worked stands, nothing is red', () => {
    const read = { id: 'r1', role: 'tool_call', content: '', toolName: 'read_file', toolArgs: { path: 'workspace/a.md' }, toolStatus: 'done', toolResult: 'ok',
      timestamp: at(2), toolMemberSummary: { kind: 'file_read', state: 'done', filename: 'a.md' } } as unknown as AgentChatMessage;
    const { container } = view([failedRun('c1', 1), read, okRun('c2', 3)]);
    openRun(container);
    expect(stepSentences(container)).toEqual(['看了 a.md', '跑了 1 条命令']);
    expect(red(container)).toHaveLength(0);
  });

  it('the detailed process still lists every attempt, the repaired ones as ink', () => {
    saveShowProcessDetail(true);
    const { container } = view([failedRun('c1', 1), okRun('c2', 2), failedRun('c3', 3), okRun('c4', 4)]);
    openRun(container);
    expect(stepRows(container)).toHaveLength(4);
    expect(container.querySelectorAll('[data-repaired="true"]')).toHaveLength(2);
    expect(red(container)).toHaveLength(0);
  });

  it('only the failures before the last success are fixed: a failure after it stays red', () => {
    const { container } = view([failedRun('c1', 1), okRun('c2', 2), failedRun('c3', 3)]);
    openRun(container);
    expect(stepSentences(container)).toEqual(['跑了 1 条命令', '运行命令。失败']);
    expect(container.querySelectorAll('.v3-step.is-bad')).toHaveLength(1);
  });

  it('a success of another tool does not fix it', () => {
    const { container } = view([failedRun('c1', 1, 'execute_code'), okRun('c2', 2, 'run_command', { command: 'ls' })]);
    openRun(container);
    expect(stepRows(container)).toHaveLength(2);
    expect(container.querySelectorAll('.v3-step.is-bad')).toHaveLength(1);
  });

  it('a file written well later does not fix a failed command', () => {
    const write = { id: 'w1', role: 'tool_call', content: '', toolName: 'fs_write', toolArgs: { path: 'workspace/a.md', content: 'z', mode: 'overwrite' }, toolStatus: 'done',
      toolResult: 'ok', timestamp: at(2), toolMemberSummary: { kind: 'file_write', state: 'done', filename: 'a.md' } } as unknown as AgentChatMessage;
    const { container } = view([failedRun('c1', 1), write]);
    openRun(container);
    expect(container.querySelectorAll('.v3-step.is-bad')).toHaveLength(1);
  });
});

describe('a failed command nothing fixed', () => {
  it('a lone failed command stays a red row', () => {
    const { container } = view([failedRun('c1', 1)]);
    openRun(container);
    expect(stepSentences(container)).toEqual(['运行命令。失败']);
    expect(container.querySelectorAll('.v3-step.is-bad')).toHaveLength(1);
  });

  it('a failed command after the last success stays red', () => {
    const { container } = view([okRun('c1', 1), failedRun('c2', 2)]);
    openRun(container);
    expect(container.querySelectorAll('.v3-step.is-bad')).toHaveLength(1);
    expect(countsOf(container)).toBe('跑了 1 条命令');
  });

  it('two identical failures, nothing after them, are one red row with （2 次）', () => {
    const { container } = view([failedRun('c1', 1), failedRun('c2', 2)]);
    openRun(container);
    expect(stepSentences(container)).toEqual(['运行命令。失败（2 次）']);
    expect(container.querySelectorAll('.v3-step.is-bad')).toHaveLength(1);
  });

  it('failures that a success fixed do not count: the one left over is one plain red row', () => {
    const { container } = view([failedRun('c1', 1), okRun('c2', 2), failedRun('c3', 3), failedRun('c4', 4)]);
    openRun(container);
    expect(stepSentences(container)).toEqual(['跑了 1 条命令', '运行命令。失败（2 次）']);
  });
});

describe('commands that name a script', () => {
  // The arguments differ from call to call (so the call is not one the list already folds as a repeat), the script does not.
  const python = (name: string, flag = '') => ({ command: `python3 ${name}${flag}` });

  it('different scripts do not fix each other: only the script that ran well later is fixed', () => {
    const { container } = view([
      failedRun('c1', 1, 'run_command', python('check.py')), failedRun('c2', 2, 'run_command', python('report.py')),
      okRun('c3', 3, 'run_command', python('report.py', ' --final')),
    ]);
    openRun(container);
    expect(stepSentences(container)).toEqual(['运行命令。失败', '跑了 report.py']);
    expect(container.querySelectorAll('.v3-step.is-bad')).toHaveLength(1);
  });

  it('a script that worked does not fix a failure of another script', () => {
    const { container } = view([failedRun('c1', 1, 'run_command', python('check.py')), okRun('c2', 2, 'run_command', python('report.py'))]);
    openRun(container);
    expect(stepRows(container)).toHaveLength(2);
    expect(container.querySelectorAll('.v3-step.is-bad')).toHaveLength(1);
  });

  it('the same script run again with other arguments and working fixes it', () => {
    const { container } = view([failedRun('c1', 1, 'run_command', python('check.py')), okRun('c2', 2, 'run_command', python('check.py', ' --fix'))]);
    openRun(container);
    expect(stepSentences(container)).toEqual(['跑了 check.py']);
    expect(red(container)).toHaveLength(0);
  });

  it('a script that failed, a different one that worked, then the first again: fixed by the later run of the same script only', () => {
    const { container } = view([
      failedRun('c1', 1, 'run_command', python('check.py')), okRun('c2', 2, 'run_command', python('report.py')),
      failedRun('c3', 3, 'run_command', python('check.py', ' --a')), okRun('c4', 4, 'run_command', python('check.py', ' --b')),
    ]);
    openRun(container);
    expect(container.querySelectorAll('.v3-step.is-bad')).toHaveLength(0);
    // The failed check.py runs are gone, so the row opens with report.py, the first command that worked.
    expect(stepSentences(container)).toEqual(['跑了 2 条命令：report.py、check.py']);
  });

  it('a script that failed and a later run of the same script that failed again stays red, counted', () => {
    const { container } = view([failedRun('c1', 1, 'run_command', python('check.py')), failedRun('c2', 2, 'run_command', python('check.py', ' --again'))]);
    openRun(container);
    expect(stepSentences(container)).toEqual(['运行命令。失败（2 次）']);
  });

  it('when one of the two names no script the tool name alone decides', () => {
    const { container } = view([failedRun('c1', 1, 'run_command', python('check.py')), okRun('c2', 2, 'run_command', { command: 'ls' })]);
    openRun(container);
    expect(red(container)).toHaveLength(0);
  });

  it('a skill script is named by its script argument', () => {
    const skill = (script: string, second: number, exit: number) => command(`s${second}`, 'run_skill_tool', { script, input: String(second) }, second, exit);
    const other = view([skill('a.py', 1, 1), skill('b.py', 2, 0)]);
    openRun(other.container);
    expect(other.container.querySelectorAll('.v3-step.is-bad')).toHaveLength(1);
    other.unmount();
    const same = view([skill('a.py', 1, 1), skill('a.py', 2, 0)]);
    openRun(same.container);
    expect(red(same.container)).toHaveLength(0);
  });
});

/** A command the runtime refused: the canonical outcome says it did not happen, and there is no execution result. */
function refusedRun(id: string, second: number): AgentChatMessage {
  return {
    id, role: 'tool_call', content: '', toolName: 'execute_code', toolArgs: {}, toolStatus: 'done', toolResult: 'ok',
    eventStatus: 'denied', timestamp: at(second),
  } as unknown as AgentChatMessage;
}
/** A command whose outcome is unconfirmed: it timed out, so whether it did anything is not known. */
function timedOutRun(id: string, second: number): AgentChatMessage {
  return {
    id, role: 'tool_call', content: '', toolName: 'execute_code', toolArgs: {}, toolStatus: 'done', toolResult: 'ok', timestamp: at(second),
    sessionItem: { payload: { code_execution_result: { exit_code: null, timed_out: true } } },
  } as unknown as AgentChatMessage;
}

describe('only a command that ran and failed can be made good by a later run (wave 5 review)', () => {
  it('a refused command stays red although the same tool ran well later', () => {
    const steps = finishedTimeline([refusedRun('c1', 1), okRun('c2', 2)]).steps;
    expect(steps[0].status).toBe('failed');
    expect(repairedFailureIds(steps).has(steps[0].id)).toBe(false);
    const { container } = view([refusedRun('c1', 1), okRun('c2', 2)]);
    openRun(container);
    expect(red(container).length).toBeGreaterThan(0);
  });

  it('a command whose outcome is unconfirmed stays visible although the same tool ran well later', () => {
    const steps = finishedTimeline([timedOutRun('c1', 1), okRun('c2', 2)]).steps;
    expect(steps[0].status).toBe('failed');
    expect(repairedFailureIds(steps).has(steps[0].id)).toBe(false);
  });

  it('a command that ran and exited non-zero is still made good by a later run of the same tool', () => {
    const steps = finishedTimeline([failedRun('c1', 1), okRun('c2', 2)]).steps;
    expect(repairedFailureIds(steps).has(steps[0].id)).toBe(true);
  });
});

describe('repairedFailureIds', () => {
  it('names the failed commands a later successful command of the same tool made good, and no other', () => {
    const steps = finishedTimeline([failedRun('c1', 1), okRun('c2', 2), failedRun('c3', 3, 'run_command', { command: 'ls' }), failedRun('c4', 4)]).steps;
    const ids = repairedFailureIds(steps);
    expect(steps.filter((step) => ids.has(step.id)).map((step) => step.toolCallId ?? step.id)).toHaveLength(1);
    expect(ids.has(steps[0].id)).toBe(true);
    expect(ids.has(steps[2].id)).toBe(false);
    expect(ids.has(steps[3].id)).toBe(false);
  });
});
