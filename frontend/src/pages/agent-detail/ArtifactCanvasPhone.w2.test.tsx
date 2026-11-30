// @vitest-environment jsdom
// v3 w2 (cards, item 2): on a phone the canvas's continue form waits behind one 继续改 button instead of
// pinning a third of the screen over the document; a delivered result shows no 原件 row because nothing links it.
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ArtifactPreviewPanel } from './ArtifactSurface';
import en from '../../i18n/en.json';
import { translateFromCatalog } from '../../test/i18nMock';

const t = (...args: Parameters<typeof translateFromCatalog> extends [unknown, ...infer T] ? T : never) => translateFromCatalog(en, ...args);
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (...args: Parameters<typeof t>) => t(...args) }) }));
vi.mock('../../components/MarkdownRenderer', () => ({ default: ({ content }: { content: string }) => <pre>{content}</pre> }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

// The stub answers the phone query the way a real window of that width would.
function stubWidth(width: number) {
  vi.stubGlobal('matchMedia', vi.fn().mockImplementation((query: string) => ({
    matches: width <= Number(/max-width:\s*(\d+)px/.exec(query)?.[1] ?? -1), media: query,
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })));
}
// A result the colleague wrote into its workspace, delivered as a card (real field names of the artifact part).
const preview = { artifact: { id: 'delivery', name: 'sales-run50-analysis.md', path: 'workspace/sales-run50-analysis.md',
  previewKind: 'markdown', source: 'artifact_delivery', size: 5120, downloadAgentId: 'employee' },
  content: '# 销售分析报告', usingSnapshot: true };
const panel = (send = vi.fn().mockResolvedValue(undefined)) => ({ send, view: render(
  <ArtifactPreviewPanel preview={preview} agentId="employee" viewerUserId="member" onClose={vi.fn()} t={t as never}
    continuation={{ sessionId: 'original-work', send }} />) });

it('on a phone the form waits behind one button that opens it, and the draft still sends', async () => {
  stubWidth(390);
  const { send } = panel();
  expect(screen.queryByRole('textbox', { name: 'Continue with this file' })).toBeNull();
  const open = screen.getByRole('button', { name: 'Keep editing' });
  expect(open.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(open);
  fireEvent.change(screen.getByRole('textbox', { name: 'Continue with this file' }), { target: { value: 'Shorten the summary.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue in this work' }));
  await waitFor(() => expect(send).toHaveBeenCalledOnce());
  expect(send.mock.calls[0][1].parts).toEqual([
    { type: 'workspace_file_ref', agent_id: 'employee', path: 'workspace/sales-run50-analysis.md' },
  ]);
  // v3 w2 (round 3): this used to assert the button stayed gone after sending. The form now folds back after a successful
  // send (the review: once opened it could not be closed), so the button is there again.
  await waitFor(() => expect(screen.getByRole('button', { name: 'Keep editing' })).toBeTruthy());
});

it('moves focus into the form when it opens, so the next key goes into the text', () => {
  stubWidth(390);
  panel();
  fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Continue with this file' }));
});

it('on a phone the open form has a Collapse button that folds it back and returns focus to Keep editing', () => {
  stubWidth(390);
  panel();
  fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
  fireEvent.click(screen.getByRole('button', { name: 'Collapse' }));
  expect(screen.queryByRole('textbox', { name: 'Continue with this file' })).toBeNull();
  const open = screen.getByRole('button', { name: 'Keep editing' });
  expect(open.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(open);
});

it('keeps the draft when it is collapsed and opened again', () => {
  stubWidth(390);
  panel();
  fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Continue with this file' }), { target: { value: 'Shorten the summary.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Collapse' }));
  fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
  expect((screen.getByRole('textbox', { name: 'Continue with this file' }) as HTMLTextAreaElement).value).toBe('Shorten the summary.');
});

it('after a successful send it folds back and the folded bar still says the input is recorded', async () => {
  stubWidth(390);
  const { send } = panel();
  fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Continue with this file' }), { target: { value: 'Shorten the summary.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue in this work' }));
  await waitFor(() => expect(send).toHaveBeenCalledOnce());
  await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Continue with this file' })).toBeNull());
  expect(document.querySelector('.artifact-continuation.is-folded [role="status"]')?.textContent)
    .toBe('Your input is recorded. Follow progress in this work.');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep editing' }));
});

it('a failed send keeps the form open with its draft and the error', async () => {
  stubWidth(390);
  const { send } = panel(vi.fn().mockRejectedValue(new Error('offline')));
  fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Continue with this file' }), { target: { value: 'Shorten the summary.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue in this work' }));
  await waitFor(() => expect(send).toHaveBeenCalledOnce());
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('offline'));
  expect((screen.getByRole('textbox', { name: 'Continue with this file' }) as HTMLTextAreaElement).value).toBe('Shorten the summary.');
});

it('on a desktop the form is there at once, with no extra button, no Collapse and no focus taken', () => {
  stubWidth(1440);
  panel();
  expect(screen.getByRole('textbox', { name: 'Continue with this file' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Keep editing' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Collapse' })).toBeNull();
  expect(document.activeElement).toBe(document.body);
});

it('shows no Original row for a result: nothing in its data links it to the file it came from', () => {
  stubWidth(1440);
  panel();
  expect(document.querySelector('.v3c-canvas-foot')?.textContent || '').not.toContain('Original');
  expect(screen.queryByTestId('chat-artifact-original-menu')).toBeNull();
});

it('keeps the folded bar to one compact row in the stylesheet', () => {
  const css = readFileSync('src/pages/agent-detail/ArtifactContinuation.css', 'utf8');
  const start = css.indexOf('.v3c-canvas .artifact-continuation.is-folded {');
  expect(start).toBeGreaterThan(-1);
  expect(css.slice(css.indexOf('{', start), css.indexOf('}', start))).toMatch(/padding:\s*8px 14px/);
});
