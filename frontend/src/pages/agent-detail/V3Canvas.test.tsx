// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import React from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../api/core';
import * as dialogs from '../../components/AppDialogs';
import { fileApi } from '../../api/domains/files';
import { ArtifactCards, ArtifactPreviewPanel } from './ArtifactSurface';
import { latestResultArtifact, rememberCanvasClosed, useAutoOpenResult } from './useAutoOpenResult';
import type { AgentChatMessage, ChatArtifactPart } from './chatRuntime';
import { versionFailure } from './artifactPresentation';

const translate = (_key: string, fallback?: string | Record<string, unknown>, options?: Record<string, unknown>) => {
  const values = (typeof fallback === 'object' ? fallback : options) || {};
  return (typeof fallback === 'string' ? fallback : _key).replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => String(values[name] ?? ''));
};
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: translate, i18n: { language: 'en' } }) }));

const report: ChatArtifactPart = { id: 'a1', name: 'report.md', path: 'workspace/report.md', previewKind: 'markdown', source: 'artifact_delivery', size: 5120, contentHash: 'h2' };
const answer = (artifacts: ChatArtifactPart[]) => ({ role: 'assistant', id: 'm', content: 'done', artifacts }) as unknown as AgentChatMessage;
const upload = { id: 'u1', name: 'sales.csv', path: 'workspace/uploads/sales.csv', source: 'human_input' } as ChatArtifactPart;

// v3 fix: the stub answers a min-width query for the window width it is given (true = a 1440 px desktop, false = a 390 px
// phone), instead of matching the text "761px", so the test no longer pins one breakpoint number.
function stubViewport(viewport: boolean | number) {
  const width = typeof viewport === 'number' ? viewport : viewport ? 1440 : 390;
  vi.stubGlobal('matchMedia', vi.fn().mockImplementation((query: string) => ({
    matches: width >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? Infinity), media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })));
}

beforeEach(() => sessionStorage.clear());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('v3 result card', () => {
  it('shows one card per result with Open and Download, and the whole card opens the canvas', () => {
    const open = vi.fn();
    render(<ArtifactCards agentId="bot" artifacts={[report]} onOpenArtifact={open} />);
    expect(screen.getAllByTestId('chat-artifacts-card')).toHaveLength(1);
    expect(document.querySelectorAll('.v3c-art')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('chat-artifact-row-open'));
    fireEvent.click(screen.getByTestId('chat-artifact-open'));
    expect(open).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Download' })).toBeTruthy();
  });
});

describe('v3 canvas opens by itself', () => {
  it('picks the newest delivered result and ignores uploads', () => {
    expect(latestResultArtifact([answer([report]), answer([upload])])).toBe(report);
    expect(latestResultArtifact([answer([upload])])).toBeNull();
  });

  it('opens once on desktop when a result appears', () => {
    stubViewport(true);
    const open = vi.fn();
    const { rerender } = renderHook((props: { messages: AgentChatMessage[] }) => useAutoOpenResult({ enabled: true, sessionId: 's1', openArtifact: open, ...props }),
      { initialProps: { messages: [] as AgentChatMessage[] } });
    expect(open).not.toHaveBeenCalled();
    rerender({ messages: [answer([report])] });
    expect(open).toHaveBeenCalledWith(report);
    rerender({ messages: [answer([report]), answer([])] });
    expect(open).toHaveBeenCalledTimes(1);
  });

  // v3 fix: the guards below are exercised with a result that appears after the conversation
  // opened; a result already there at opening never opens by itself (last test).
  const resultAppears = (artifact: ChatArtifactPart, open: () => void, enabled = true) => {
    const { rerender } = renderHook((props: { messages: AgentChatMessage[] }) => useAutoOpenResult({ enabled, sessionId: 's1', openArtifact: open, ...props }),
      { initialProps: { messages: [] as AgentChatMessage[] } });
    rerender({ messages: [answer([artifact])] });
  };

  it('never opens by itself on a phone', () => {
    stubViewport(false);
    const open = vi.fn();
    resultAppears(report, open);
    expect(open).not.toHaveBeenCalled();
  });

  it('opens by itself only where the canvas docks beside the conversation, not where it floats over it', () => {
    const dockedFrom = /@media \(max-width: (\d+)px\) \{\s*\.v3c-canvas \{\s*position: fixed/.exec(
      readFileSync(`${process.cwd()}/src/pages/agent-detail/v3Cards.css`, 'utf8'))?.[1];
    // The window width where v3Cards.css starts to float the canvas as an overlay: one pixel above it the canvas docks.
    expect(dockedFrom).toBe('1180');
    for (const [width, opens] of [[1440, true], [1181, true], [1180, false], [900, false], [761, false], [390, false]] as const) {
      stubViewport(width);
      const open = vi.fn();
      resultAppears(report, open);
      expect([width, open.mock.calls.length]).toEqual([width, opens ? 1 : 0]);
      cleanup();
      sessionStorage.clear();
    }
  });

  it('never opens by itself for a file that has no preview, which would start a download', () => {
    stubViewport(true);
    const open = vi.fn();
    const archive = { id: 'z1', name: 'export.zip', path: 'workspace/export.zip', previewKind: 'binary', source: 'artifact_delivery' } as ChatArtifactPart;
    resultAppears(archive, open);
    expect(open).not.toHaveBeenCalled();
  });

  it('stays quiet while it is disabled (operator view, draft session)', () => {
    stubViewport(true);
    const open = vi.fn();
    resultAppears(report, open, false);
    expect(open).not.toHaveBeenCalled();
  });

  it('stays closed for a result the member closed before', () => {
    stubViewport(true);
    rememberCanvasClosed('s1', report);
    const open = vi.fn();
    resultAppears(report, open);
    expect(open).not.toHaveBeenCalled();
  });

  it('leaves a result that was already there when the conversation opened as a card, and opens the next one', () => {
    stubViewport(true);
    const open = vi.fn();
    const next = { ...report, id: 'a2', name: 'report-v2.md', path: 'workspace/report-v2.md', contentHash: 'h3' };
    const { rerender } = renderHook((props: { messages: AgentChatMessage[] }) => useAutoOpenResult({ enabled: true, sessionId: 's1', openArtifact: open, ...props }),
      { initialProps: { messages: [answer([report])] } });
    expect(open).not.toHaveBeenCalled();
    rerender({ messages: [answer([report]), answer([next])] });
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(next);
  });
});

describe('v3 canvas close', () => {
  it('reports the member pressing close through onDismiss, not onClose', () => {
    const onClose = vi.fn();
    const onDismiss = vi.fn();
    render(<ArtifactPreviewPanel preview={{ artifact: report, content: 'BODY' }} agentId="bot" onClose={onClose} onDismiss={onDismiss} t={translate as never} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('falls back to onClose when the caller does not tell the two apart', () => {
    const onClose = vi.fn();
    render(<ArtifactPreviewPanel preview={{ artifact: report, content: 'BODY' }} agentId="bot" onClose={onClose} t={translate as never} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('v3 canvas versions', () => {
  it('lists the stored versions and shows the one the member picks', async () => {
    vi.spyOn(fileApi, 'versions').mockResolvedValue({
      path: report.path, total: 2, offset: 0, limit: 20, has_more: false, coverage_complete: true,
      current: { exists: true, content_hash: 'h2', size: 5120 } as never,
      versions: [
        { version_id: 'v2', created_at: '2026-11-29T09:33:00Z', state: 'available', size: 5120, content_hash: 'h2', restorable: true },
        { version_id: 'v1', created_at: '2026-11-17T09:00:00Z', state: 'available', size: 4000, content_hash: 'h1', restorable: true },
      ],
    });
    const read = vi.spyOn(fileApi, 'readVersion').mockResolvedValue({ path: report.path, version_id: 'v1', state: 'available', content: 'OLD BODY', content_hash: 'h1', size: 8, is_binary: false });
    render(<ArtifactPreviewPanel preview={{ artifact: report, content: 'NEW BODY', usingSnapshot: true }} agentId="bot" onClose={vi.fn()} onDownload={vi.fn()}
      t={translate as never} />);
    expect(screen.getByText('NEW BODY')).toBeTruthy();
    const select = await screen.findByRole('combobox', { name: 'Version' });
    expect(Array.from((select as HTMLSelectElement).options).map((option) => option.textContent)).toEqual([
      expect.stringMatching(/^Version 2 · /), expect.stringMatching(/^Version 1 · /)]);
    fireEvent.change(select, { target: { value: 'v1' } });
    await waitFor(() => expect(screen.getByText('OLD BODY')).toBeTruthy());
    expect(read).toHaveBeenCalledWith('bot', report.path, 'v1', undefined);
    await act(async () => { fireEvent.change(select, { target: { value: '' } }); });
    expect(screen.getByText('NEW BODY')).toBeTruthy();
  });

  // v3: the design shows "Version 1 · time" even for a lone version, so the card's delivery is always named.
  it('names the delivered version even when it is the only one', async () => {
    vi.spyOn(fileApi, 'versions').mockResolvedValue({ path: report.path, total: 1, offset: 0, limit: 20, has_more: false, coverage_complete: true,
      current: { exists: true } as never, versions: [{ version_id: 'v1', created_at: '2026-11-29T09:33:00Z', state: 'available', size: 1, content_hash: report.contentHash ?? 'h2', restorable: true }] });
    render(<ArtifactPreviewPanel preview={{ artifact: report, content: 'BODY' }} agentId="bot" onClose={vi.fn()} t={translate as never} />);
    const select = await screen.findByRole('combobox', { name: 'Version' }) as HTMLSelectElement;
    expect(select.options).toHaveLength(1);
    expect(select.options[0].textContent).toContain('Version 1');
  });

  it('shows no version select when the only entry is an unnumbered delivery', async () => {
    vi.spyOn(fileApi, 'versions').mockResolvedValue({ path: report.path, total: 1, offset: 0, limit: 20, has_more: false, coverage_complete: true,
      current: { exists: true } as never, versions: [] });
    render(<ArtifactPreviewPanel preview={{ artifact: report, content: 'BODY' }} agentId="bot" onClose={vi.fn()} t={translate as never} />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByRole('combobox', { name: 'Version' })).toBeNull();
  });
});

// v3 w3: run 51 (golden task 2b) showed a bare "This version could not be opened." for an older version. When the response
// says why, the canvas says it in plain words and offers the next step instead.
describe('v3 canvas version that stays shut', () => {
  const twoVersions = {
    path: report.path, total: 2, offset: 0, limit: 20, has_more: false, coverage_complete: true,
    current: { exists: true, content_hash: 'h2', size: 5120 } as never,
    versions: [
      { version_id: 'v2', created_at: '2026-11-29T09:33:00Z', state: 'available' as const, size: 5120, content_hash: 'h2', restorable: true },
      { version_id: 'v1', created_at: '2026-11-17T09:00:00Z', state: 'available' as const, size: 4000, content_hash: 'h1', restorable: true },
    ],
  };
  async function pickOlderVersion(error: unknown, artifact: ChatArtifactPart = report, content = 'NEW BODY', preview: Record<string, unknown> = {}, panel: Record<string, unknown> = {}) {
    vi.spyOn(fileApi, 'versions').mockResolvedValue(twoVersions);
    vi.spyOn(fileApi, 'readVersion').mockRejectedValue(error);
    render(<ArtifactPreviewPanel preview={{ artifact, content, usingSnapshot: true, ...preview }} agentId="bot" onClose={vi.fn()} onDownload={vi.fn()} t={translate as never} {...panel} />);
    const select = await screen.findByRole('combobox', { name: 'Version' }) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'v1' } });
    return { select, failed: await screen.findByTestId('canvas-preview-failed') };
  }
  const refusal = (status: number, code: string, message: string) => new ApiError(status, message, { code, message, retryable: false });

  it.each([
    ['the original was withdrawn', refusal(403, 'original_source_access_denied', 'The original source is no longer accessible.')],
    ['a source was revoked', refusal(403, 'content_source_access_denied', 'A required source is no longer authorized for this reader.')],
    ['a source changed', refusal(403, 'content_source_changed', 'A source is missing or has changed. Regenerate from current authorized inputs.')],
  ])('says the source is gone when %s, in words and not the server message', async (_name, error) => {
    const { failed } = await pickOlderVersion(error);
    expect(failed.textContent).toContain('was removed, withdrawn or changed, or you no longer have access to it');
    expect(failed.textContent).not.toContain('could not be opened');
    expect(failed.textContent).not.toMatch(/no longer accessible|no longer authorized|Regenerate/);
  });

  it.each([
    ['its saved copy is incomplete', refusal(503, 'workspace_version_unavailable', 'The saved version is unavailable.')],
    ['its restore point is unavailable', refusal(409, 'workspace_file_version_unavailable', 'This checkpoint is incomplete or no longer verifiable.')],
    ['the version is not found', new ApiError(404, 'File version not found', 'File version not found')],
  ])('says the saved copy is missing when %s', async (_name, error) => {
    const { failed } = await pickOlderVersion(error);
    expect(failed.textContent).toContain('saved copy is missing or no longer complete');
    expect(failed.textContent).not.toContain('The saved version is unavailable');
  });

  // v3 w3 round 3: a 403 with no reason moved out of this table. It is a refusal about access itself, so it has its own family
  // below ("says you no longer have access"): reading the current file fails the same way, so no Open current file is offered.
  it.each([
    ['a lost connection', new ApiError(0, 'Network request failed', new TypeError('failed'))],
    ['a plain error', new Error('boom')],
  ])('keeps the plain failure line when the response gives no reason (%s)', async (_name, error) => {
    const { failed } = await pickOlderVersion(error);
    expect(within(failed).getByText('This version could not be opened.')).toBeTruthy();
    expect(within(failed).getByRole('button', { name: 'Open current file' })).toBeTruthy();
  });

  it('offers the current file as the next step and opens it', async () => {
    const read = vi.spyOn(fileApi, 'read').mockResolvedValue({ path: report.path, content: 'CURRENT BODY', content_hash: 'h2' });
    const { failed } = await pickOlderVersion(refusal(403, 'original_source_access_denied', 'The original source is no longer accessible.'));
    fireEvent.click(within(failed).getByRole('button', { name: 'Open current file' }));
    await waitFor(() => expect(read).toHaveBeenCalledWith('bot', report.path, undefined));
    await screen.findByText('CURRENT BODY');
    expect(failed.closest('[hidden]')).not.toBeNull();
  });

  it('goes back to the delivery when the current file cannot be opened here', async () => {
    const html = { ...report, name: 'report.html', path: 'workspace/report.html', previewKind: 'html' } as ChatArtifactPart;
    vi.spyOn(fileApi, 'versions').mockResolvedValue({ ...twoVersions, path: html.path });
    vi.spyOn(fileApi, 'readVersion').mockRejectedValue(refusal(403, 'original_source_access_denied', 'The original source is no longer accessible.'));
    render(<ArtifactPreviewPanel preview={{ artifact: html, content: '<p>NEW BODY</p>', usingSnapshot: true }} agentId="bot" onClose={vi.fn()} t={translate as never} />);
    const select = await screen.findByRole('combobox', { name: 'Version' }) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'v1' } });
    const failed = await screen.findByTestId('canvas-preview-failed');
    expect(within(failed).queryByRole('button', { name: 'Open current file' })).toBeNull();
    fireEvent.click(within(failed).getByRole('button', { name: 'Back to delivery' }));
    await waitFor(() => expect(screen.queryByTestId('canvas-preview-failed')).toBeNull());
    expect(select.value).toBe('');
  });

  // v3 w3 round 2: the failure is mapped by family (a source refusal or problem, the file itself gone, this version's own
  // saved copy missing, anything else), the canvas never shows the server's English, and there is one next step.
  const serverEnglish = 'Server said this in English';
  const canvasText = () => screen.getByTestId('session-artifact-preview-inspector').textContent ?? '';

  it.each([
    ['original_source_access_denied', 403, 'source'], ['original_source_changed', 503, 'source'],
    ['original_source_unavailable', 503, 'source'], ['content_source_access_denied', 403, 'source'],
    ['content_source_revoked', 403, 'source'], ['content_source_changed', 403, 'source'],
    ['content_source_unavailable', 503, 'source'], ['content_source_authority_unavailable', 503, 'source'],
    ['workspace_content_unverified', 403, 'source'], ['skill_input_unverified', 403, 'source'],
    ['workspace_resource_not_found', 404, 'gone'],
    ['workspace_version_unavailable', 503, 'missing'], ['workspace_file_version_unavailable', 409, 'missing'],
    ['version_not_found', 404, 'missing'],
    ['workspace_resource_changed', 409, 'unknown'], ['workspace_storage_unavailable', 503, 'unknown'],
    ['workspace_resource_forbidden', 403, 'access'], // v3 w3 round 3: a refusal about access has its own family (was unknown)
    ['rate_limited', 429, 'unknown'],
  ])('maps %s (%i) to the %s family', (code, status, family) => {
    expect(versionFailure(refusal(status, code, serverEnglish))).toBe(family);
  });

  it('maps a bare 404, a refusal with no code and a lost connection', () => {
    expect(versionFailure(new ApiError(404, 'File version not found', 'File version not found'))).toBe('missing');
    expect(versionFailure(new ApiError(403, 'No access', 'No access'))).toBe('access'); // v3 w3 round 3: was unknown
    expect(versionFailure(new ApiError(0, 'Network request failed', new TypeError('failed')))).toBe('unknown');
    expect(versionFailure(new Error('boom'))).toBe('unknown');
  });

  it.each([
    ['original_source_unavailable', 503], ['content_source_authority_unavailable', 503], ['content_source_revoked', 403],
    ['workspace_content_unverified', 403], ['skill_input_unverified', 403],
  ])('says the source is the problem for %s, not the bare line', async (code, status) => {
    const { failed } = await pickOlderVersion(refusal(status, code, serverEnglish));
    expect(failed.textContent).toContain('was removed, withdrawn or changed, or you no longer have access to it');
    expect(failed.textContent).not.toContain('could not be opened');
    expect(canvasText()).not.toContain(serverEnglish);
    expect(canvasText()).not.toContain(code);
  });

  it('says the file is no longer there, and does not offer the current file that would fail the same way', async () => {
    const { select, failed } = await pickOlderVersion(refusal(404, 'workspace_resource_not_found', serverEnglish));
    expect(failed.textContent).toContain('This file is no longer there, so this version cannot be opened.');
    expect(failed.textContent).not.toContain('saved copy');
    expect(canvasText()).not.toContain(serverEnglish);
    // Neither the failure panel nor the footer offers Open current file.
    expect(screen.queryAllByRole('button', { name: 'Open current file' })).toHaveLength(0);
    fireEvent.click(within(failed).getByRole('button', { name: 'Back to delivery' }));
    await waitFor(() => expect(screen.queryByTestId('canvas-preview-failed')).toBeNull());
    expect(select.value).toBe('');
    expect(screen.getAllByRole('button', { name: 'Open current file' })).toHaveLength(1);
  });

  it('keeps the existing saved-copy sentence and a next step for the missing family', async () => {
    const { failed } = await pickOlderVersion(refusal(503, 'workspace_version_unavailable', serverEnglish));
    expect(failed.textContent).toContain('saved copy is missing or no longer complete');
    expect(within(failed).getAllByRole('button', { name: 'Open current file' })).toHaveLength(1);
    expect(canvasText()).not.toContain(serverEnglish);
  });

  it.each([
    ['a conflict with no family', refusal(409, 'workspace_resource_changed', serverEnglish)],
    ['an unlisted server error', refusal(500, 'something_new_failed', serverEnglish)],
  ])('keeps the plain failure line and a step that can succeed for %s', async (_name, error) => {
    const { failed } = await pickOlderVersion(error);
    expect(within(failed).getByText('This version could not be opened.')).toBeTruthy();
    expect(within(failed).getAllByRole('button', { name: 'Open current file' })).toHaveLength(1);
    expect(canvasText()).not.toContain(serverEnglish);
  });

  it('shows one Open current file while a version stays shut, not one in the panel and another in the footer', async () => {
    const { failed } = await pickOlderVersion(refusal(403, 'original_source_access_denied', serverEnglish));
    expect(screen.getAllByRole('button', { name: 'Open current file' })).toHaveLength(1);
    expect(within(failed).getAllByRole('button', { name: 'Open current file' })).toHaveLength(1);
    expect(document.querySelector('.v3c-canvas-foot button')).toBeNull();
  });

  it('leaves the failed version behind when the current file opens, so Back to delivery returns to the delivered one', async () => {
    vi.spyOn(fileApi, 'read').mockResolvedValue({ path: report.path, content: 'CURRENT BODY', content_hash: 'h2' });
    const { failed } = await pickOlderVersion(refusal(403, 'original_source_access_denied', serverEnglish));
    fireEvent.click(within(failed).getByRole('button', { name: 'Open current file' }));
    await screen.findByText('CURRENT BODY');
    fireEvent.click(screen.getByRole('button', { name: 'Back to delivery' }));
    await waitFor(() => expect(screen.getByText('NEW BODY').closest('[hidden]')).toBeNull());
    expect(screen.queryByTestId('canvas-preview-failed')).toBeNull();
    expect((screen.getByRole('combobox', { name: 'Version' }) as HTMLSelectElement).value).toBe('');
  });

  it('never shows the preview error text where a failed version is explained', async () => {
    const { failed } = await pickOlderVersion(refusal(403, 'content_source_access_denied', serverEnglish), report, 'NEW BODY',
      { error: 'Raw preview error in English' });
    expect(failed.textContent).toContain('was removed, withdrawn or changed');
    expect(canvasText()).not.toContain('Raw preview error in English');
    expect(canvasText()).not.toContain(serverEnglish);
  });

  it('hides the download while the selected version loads or has failed, and brings it back on the delivery', async () => {
    vi.spyOn(fileApi, 'versions').mockResolvedValue(twoVersions);
    let fail!: (error: unknown) => void;
    vi.spyOn(fileApi, 'readVersion').mockReturnValue(new Promise((_resolve, reject) => { fail = reject; }));
    render(<ArtifactPreviewPanel preview={{ artifact: report, content: 'NEW BODY', usingSnapshot: true }} agentId="bot"
      onClose={vi.fn()} onDownload={vi.fn()} t={translate as never} />);
    const select = await screen.findByRole('combobox', { name: 'Version' }) as HTMLSelectElement;
    expect(screen.getByRole('button', { name: /^Download/ })).toBeTruthy();
    fireEvent.change(select, { target: { value: 'v1' } });
    await screen.findByText('Loading');
    expect(screen.queryByRole('button', { name: /^Download/ })).toBeNull();
    await act(async () => fail(refusal(403, 'original_source_access_denied', serverEnglish)));
    await screen.findByTestId('canvas-preview-failed');
    expect(screen.queryByRole('button', { name: /^Download/ })).toBeNull();
    fireEvent.change(select, { target: { value: '' } });
    expect(screen.getByRole('button', { name: /^Download/ })).toBeTruthy();
  });

  it.each([
    ['a source refusal', refusal(403, 'content_source_access_denied', serverEnglish), 'was removed, withdrawn or changed'],
    ['a deleted file', refusal(404, 'workspace_resource_not_found', serverEnglish), 'This file is no longer there'],
    ['an access refusal', refusal(403, 'workspace_resource_forbidden', serverEnglish), 'You no longer have access to this file'],
    ['an unlisted server error', refusal(500, 'something_new_failed', serverEnglish), 'This version could not be opened.'],
    ['a plain error', new Error(serverEnglish), 'This version could not be opened.'],
  ])('words a failed version download in plain words for %s, never the server message', async (_name, error, words) => {
    const toast = vi.spyOn(dialogs, 'showAppToast').mockImplementation(() => {});
    vi.spyOn(fileApi, 'versions').mockResolvedValue(twoVersions);
    vi.spyOn(fileApi, 'readVersion').mockResolvedValue({ path: report.path, version_id: 'v1', state: 'available', content: 'OLD BODY', content_hash: 'h1', size: 8, is_binary: false });
    vi.spyOn(fileApi, 'downloadVersion').mockRejectedValue(error);
    render(<ArtifactPreviewPanel preview={{ artifact: report, content: 'NEW BODY', usingSnapshot: true }} agentId="bot"
      onClose={vi.fn()} onDownload={vi.fn()} t={translate as never} />);
    fireEvent.change(await screen.findByRole('combobox', { name: 'Version' }), { target: { value: 'v1' } });
    await screen.findByText('OLD BODY');
    fireEvent.click(screen.getByRole('button', { name: /^Download/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    const [message, kind] = toast.mock.calls[0];
    expect(message).toContain(words);
    expect(message).not.toContain(serverEnglish);
    expect(kind).toBe('error');
  });

  // v3 w3 round 3: a failed version offers one next step that can succeed, or none.
  // The continuation folds behind one button on a phone; this stub answers its max-width query the way a real window would.
  const stubWidth = (width: number) => vi.stubGlobal('matchMedia', vi.fn().mockImplementation((query: string) => ({
    matches: width <= Number(/max-width:\s*(\d+)px/.exec(query)?.[1] ?? -1), media: query,
    addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  const continuations = [['desktop', 1440, 'Continue with this file'], ['phone', 390, 'Keep editing']] as const;

  it.each(continuations)('a gone file offers no continuation on the %s: there is nothing to continue from', async (_name, width, marker) => {
    stubWidth(width);
    const { failed } = await pickOlderVersion(refusal(404, 'workspace_resource_not_found', serverEnglish), report, 'NEW BODY', {},
      { continuation: { sessionId: 'original-work', send: vi.fn() } });
    expect(failed.textContent).toContain('This file is no longer there');
    expect(screen.queryByText(marker)).toBeNull();
  });

  it.each(continuations)('a source problem keeps the continuation on the %s as before', async (_name, width, marker) => {
    stubWidth(width);
    const { failed } = await pickOlderVersion(refusal(403, 'original_source_access_denied', serverEnglish), report, 'NEW BODY', {},
      { continuation: { sessionId: 'original-work', send: vi.fn() } });
    expect(failed.textContent).toContain('was removed, withdrawn or changed');
    expect(screen.getByText(marker)).toBeTruthy();
  });

  it('opening the current file while a version still loads cannot trap the canvas when that version then fails', async () => {
    vi.spyOn(fileApi, 'versions').mockResolvedValue(twoVersions);
    vi.spyOn(fileApi, 'read').mockResolvedValue({ path: report.path, content: 'CURRENT BODY', content_hash: 'h2' });
    let fail!: (error: unknown) => void;
    vi.spyOn(fileApi, 'readVersion').mockReturnValue(new Promise((_resolve, reject) => { fail = reject; }));
    render(<ArtifactPreviewPanel preview={{ artifact: report, content: 'NEW BODY', usingSnapshot: true }} agentId="bot"
      onClose={vi.fn()} onDownload={vi.fn()} t={translate as never} />);
    fireEvent.change(await screen.findByRole('combobox', { name: 'Version' }), { target: { value: 'v1' } });
    await screen.findByText('Loading');
    fireEvent.click(screen.getByRole('button', { name: 'Open current file' }));
    await screen.findByText('CURRENT BODY');
    await act(async () => fail(refusal(403, 'original_source_access_denied', serverEnglish)));
    // The way back is still there, and it returns to the delivered version, not to the version that failed.
    fireEvent.click(screen.getByRole('button', { name: 'Back to delivery' }));
    await waitFor(() => expect(screen.getByText('NEW BODY').closest('[hidden]')).toBeNull());
    expect(screen.queryByTestId('canvas-preview-failed')).toBeNull();
    expect((screen.getByRole('combobox', { name: 'Version' }) as HTMLSelectElement).value).toBe('');
  });

  it.each([
    ['a refusal about access (workspace_resource_forbidden)', refusal(403, 'workspace_resource_forbidden', serverEnglish)],
    ['a 403 with no reason', new ApiError(403, 'No access to this agent', 'No access to this agent')],
  ])('says you no longer have access for %s, and offers only the way back to the delivery', async (_name, error) => {
    const { select, failed } = await pickOlderVersion(error, report, 'NEW BODY', {},
      { continuation: { sessionId: 'original-work', send: vi.fn() } });
    expect(failed.textContent).toContain('You no longer have access to this file, so this version cannot be opened.');
    expect(canvasText()).not.toContain(serverEnglish);
    expect(canvasText()).not.toContain('No access to this agent');
    // Reading the current file would fail the same way, and so would continuing from it.
    expect(screen.queryAllByRole('button', { name: 'Open current file' })).toHaveLength(0);
    expect(screen.queryByText('Continue with this file')).toBeNull();
    fireEvent.click(within(failed).getByRole('button', { name: 'Back to delivery' }));
    await waitFor(() => expect(screen.queryByTestId('canvas-preview-failed')).toBeNull());
    expect(select.value).toBe('');
    expect(screen.getAllByRole('button', { name: 'Open current file' })).toHaveLength(1);
    expect(screen.getByText('Continue with this file')).toBeTruthy();
  });

  // The strict review's list of codes the source walk raises: memory, team memory and run-source refusals read as the source.
  it.each([
    ['explicit_memory_browser_denied', 403], ['explicit_memory_scoped_audience_unavailable', 503],
    ['team_memory_audience_changed', 403], ['trigger_read_sources_unavailable', 503],
    ['native_trigger_input_sources_unavailable', 503],
  ])('says the source is the problem for the named refusal %s', async (code, status) => {
    const { failed } = await pickOlderVersion(refusal(status, code, serverEnglish));
    expect(failed.textContent).toContain('was removed, withdrawn or changed, or you no longer have access to it');
    expect(failed.textContent).not.toContain('could not be opened');
    expect(canvasText()).not.toContain(serverEnglish);
    expect(canvasText()).not.toContain(code);
  });

  it.each([
    'team_memory_audience_unavailable', 'project_shared_audience_unavailable', 'explicit_memory_source_cycle',
    'explicit_memory_source_missing', 'project_source_cycle', 'group_history_sources_unavailable',
    'learned_skill_review_sources_unavailable', 'skill_review_sources_unavailable', 'learned_skill_source_denied',
    'trigger_context_sources_incomplete', 'explicit_memory_source_changed', 'team_memory_source_unverified',
    'explicit_memory_reader_changed', 'team_memory_reader_changed',
  ])('maps the sibling %s to the source family', (code) => {
    expect(versionFailure(refusal(403, code, serverEnglish))).toBe('source');
  });

  it.each([
    'explicit_memory_approval_required', 'explicit_memory_operation_denied', 'learned_skill_activation_denied',
    'learned_skill_operation_required', 'project_access_denied', 'project_document_reader_unavailable',
    'team_task_reader_unavailable', 'workspace_storage_unavailable', 'workspace_input_evidence_invalid',
    'workspace_resource_changed',
  ])('keeps %s out of the source family: it is not about a source', (code) => {
    expect(versionFailure(refusal(403, code, serverEnglish))).toBe('unknown');
  });
});
