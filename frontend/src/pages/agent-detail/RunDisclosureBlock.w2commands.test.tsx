// @vitest-environment jsdom
// v3 w2 (cards, item 4): a command step that ran through says what it did in plain words and does not
// repeat 成功 (the check already says so). No shell text reaches the member view.
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import en from '../../i18n/en.json';
import zh from '../../i18n/zh.json';
import { translateFromCatalog } from '../../test/i18nMock';
import RunDisclosureBlock from './RunDisclosureBlock';
import { openRun, stepSentences } from './runDisclosureTestHelpers';

const locale = vi.hoisted(() => ({ language: 'zh' }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({
  t: (key: string, fallback?: string, values?: Record<string, unknown>) =>
    translateFromCatalog(locale.language === 'zh' ? zh : en, key, fallback, values),
  i18n: { language: locale.language },
}) }));
vi.mock('./ToolAccounts', () => ({ default: () => null }));
afterEach(() => { cleanup(); locale.language = 'zh'; });

type Details = Record<string, unknown>;
function sentenceOf(toolName: string, details: Details, status: 'done' | 'failed' = 'done'): string {
  const { container } = render(<RunDisclosureBlock timeline={{ id: `run-${toolName}`, status: 'running', steps: [
    { id: 'cmd', kind: 'command', title: 'Run command', status, visibility: 'visible', details: { toolName, ...details } },
  ] }} />);
  openRun(container);
  const [sentence] = stepSentences(container);
  return sentence;
}

it.each([
  ['zh', '运行了脚本「analyze.py」'],
  ['en', 'Ran the script “analyze.py”'],
])('names the script a run_command ran when the command is literally "python3 <script>" (%s)', (language, expected) => {
  locale.language = language;
  const sentence = sentenceOf('run_command', { args: { command: 'python3 uploads/analyze.py sales.csv' }, exit_code: 0 });
  expect(sentence).toBe(expected);
  // The rest of the command line is shell text and never shows.
  expect(sentence).not.toMatch(/python3|sales\.csv|uploads/);
});

it('names the packaged script run_skill_tool ran, from its typed script field', () => {
  expect(sentenceOf('run_skill_tool', { args: { skill: 'report', script: 'scripts/build.py', args: ['--out', 'x'] }, exit_code: 0 }))
    .toBe('运行了脚本「build.py」');
});

it.each([
  ['zh', '运行了一段脚本', '运行了一条命令'],
  ['en', 'Ran a short script', 'Ran a command'],
])('drops 成功 and shell text when the arguments name no script (%s)', (language, codeSentence, commandSentence) => {
  locale.language = language;
  const code = sentenceOf('execute_code', { args: { language: 'python', code: "print(open('sales-run50.csv').read())" }, exit_code: 0 });
  expect(code).toBe(codeSentence);
  cleanup();
  const command = sentenceOf('run_command', { args: { command: "printf 'first\\n' && cat notes.txt" }, exit_code: 0 });
  expect(command).toBe(commandSentence);
  for (const sentence of [code, command]) {
    expect(sentence).not.toMatch(/成功|Succeeded|printf|notes\.txt|sales-run50|print\(/);
  }
});

it('never lets a credential-looking script name through', () => {
  expect(sentenceOf('run_command', { args: { command: 'python3 api_key_dump.py' }, exit_code: 0 })).toBe('运行了一条命令');
});

it('keeps the failure and the unconfirmed words: only a success drops its status', () => {
  const failed = sentenceOf('run_command', { args: { command: 'python3 analyze.py' }, exit_code: 1 }, 'failed');
  expect(failed).toContain('运行命令');
  expect(failed).not.toContain('运行了');
  cleanup();
  const unconfirmed = sentenceOf('run_command', { args: { command: 'python3 analyze.py' } });
  expect(unconfirmed).toContain('结果尚未确认');
});
