// @vitest-environment jsdom
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { knowledgeApi } from '../../api/domains/knowledge';
import { ArtifactCards } from './ArtifactSurface';
import PersonalSaveNote, { personalUploadSource } from './PersonalSaveNote';
import type { ChatArtifactPart } from './chatRuntime';

const translate = (_key: string, fallback?: string | Record<string, unknown>, options?: Record<string, unknown>) => {
  const values = (typeof fallback === 'object' ? fallback : options) || {};
  return (typeof fallback === 'string' ? fallback : _key).replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => String(values[name] ?? ''));
};
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: translate, i18n: { language: 'en' } }) }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

// The statuses are the backend's own: queued, ready, degraded, failed, archived (the list keeps archived for people).
const doc = (id: string, uri: string, created: string, kind = 'chat_attachment', status = 'ready') => ({
  document_id: id, title: 't', source_kind: kind, source_uri: uri, source_sha256: '', source_ref: '', canonical_md_path: '', status,
  sensitivity: 'internal', agent_searchable: true, segment_count: 1, created_at: created, updated_at: created, metadata: {},
});
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const wrapWith = (client: QueryClient, ui: React.ReactNode) => render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
const wrap = (ui: React.ReactNode) => wrapWith(newClient(), ui);
const listWith = (...documents: ReturnType<typeof doc>[]) => vi.spyOn(knowledgeApi, 'myPersonalDocuments').mockResolvedValue({ documents } as never);
const path = 'workspace/uploads/sales.csv';

describe('v3 saved-in-your-materials note', () => {
  it('says the file is saved and removes it through the existing archive call', async () => {
    listWith(doc('d-old', personalUploadSource('bot', path), '2026-11-01T00:00:00Z'), doc('d-new', personalUploadSource('bot', path), '2026-11-29T00:00:00Z'),
      doc('other', personalUploadSource('bot', 'workspace/uploads/other.csv'), '2026-11-29T00:00:00Z'));
    const patch = vi.spyOn(knowledgeApi, 'myPersonalPatchDocument').mockResolvedValue({} as never);
    wrap(<PersonalSaveNote agentId="bot" path={path} />);
    expect(await screen.findByText('Saved in your materials')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.getByText(/Removed from your materials/)).toBeTruthy());
    expect(patch).toHaveBeenCalledWith('d-new', { status: 'archived' });
  });

  it('puts it back through the restore call', async () => {
    listWith(doc('d1', personalUploadSource('bot', path), '2026-11-29T00:00:00Z'));
    vi.spyOn(knowledgeApi, 'myPersonalPatchDocument').mockResolvedValue({} as never);
    const restore = vi.spyOn(knowledgeApi, 'myPersonalRestoreDocument').mockResolvedValue({} as never);
    wrap(<PersonalSaveNote agentId="bot" path={path} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Put it back' }));
    await waitFor(() => expect(restore).toHaveBeenCalledWith('d1'));
    expect(await screen.findByText('Saved in your materials')).toBeTruthy();
  });

  it('keeps the receipt and reports a failed removal instead of pretending', async () => {
    listWith(doc('d1', personalUploadSource('bot', path), '2026-11-29T00:00:00Z'));
    vi.spyOn(knowledgeApi, 'myPersonalPatchDocument').mockRejectedValue(new Error('404'));
    wrap(<PersonalSaveNote agentId="bot" path={path} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('Saved in your materials')).toBeTruthy();
  });

  it('shows nothing when the file is not in the member\'s materials', async () => {
    const list = listWith(doc('x', personalUploadSource('bot', 'workspace/uploads/else.csv'), '2026-11-29T00:00:00Z'), doc('y', personalUploadSource('bot', path), '2026-11-29T00:00:00Z', 'note'));
    wrap(<PersonalSaveNote agentId="bot" path={path} />);
    await waitFor(() => expect(list).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByTestId('personal-save-note')).toBeNull();
  });
});

describe('v3 saved-in-your-materials note follows the document status', () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it.each(['archived', 'failed'])('shows nothing for a %s document after a reload', async (status) => {
    const list = listWith(doc('d1', personalUploadSource('bot', path), '2026-11-29T00:00:00Z', 'chat_attachment', status));
    wrap(<PersonalSaveNote agentId="bot" path={path} />);
    await waitFor(() => expect(list).toHaveBeenCalled());
    await settle();
    expect(screen.queryByTestId('personal-save-note')).toBeNull();
  });

  it.each(['queued', 'ready', 'degraded'])('counts a %s document as saved', async (status) => {
    listWith(doc('d1', personalUploadSource('bot', path), '2026-11-29T00:00:00Z', 'chat_attachment', status));
    wrap(<PersonalSaveNote agentId="bot" path={path} />);
    expect(await screen.findByText('Saved in your materials')).toBeTruthy();
  });

  it('lets the newest copy of the file decide, so an older saved copy does not bring the note back', async () => {
    const list = listWith(doc('old', personalUploadSource('bot', path), '2026-11-01T00:00:00Z'),
      doc('new', personalUploadSource('bot', path), '2026-11-29T00:00:00Z', 'chat_attachment', 'archived'));
    wrap(<PersonalSaveNote agentId="bot" path={path} />);
    await waitFor(() => expect(list).toHaveBeenCalled());
    await settle();
    expect(screen.queryByTestId('personal-save-note')).toBeNull();
  });

  it('reads the list again after a removal, so coming back inside a minute does not show the note again', async () => {
    const source = personalUploadSource('bot', path);
    const list = vi.spyOn(knowledgeApi, 'myPersonalDocuments')
      .mockResolvedValueOnce({ documents: [doc('d1', source, '2026-11-29T00:00:00Z')] } as never)
      .mockResolvedValue({ documents: [doc('d1', source, '2026-11-29T00:00:00Z', 'chat_attachment', 'archived')] } as never);
    vi.spyOn(knowledgeApi, 'myPersonalPatchDocument').mockResolvedValue({} as never);
    const client = newClient();
    const first = wrapWith(client, <PersonalSaveNote agentId="bot" path={path} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.getByText(/Removed from your materials/)).toBeTruthy());
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    first.unmount();
    // The member leaves and comes back: the note mounts again on the same cache.
    wrapWith(client, <PersonalSaveNote agentId="bot" path={path} />);
    await settle();
    expect(screen.queryByTestId('personal-save-note')).toBeNull();
  });

  it('shows the note of a second upload inside the cache minute once the upload has finished', async () => {
    const second = 'workspace/uploads/second.csv';
    const list = vi.spyOn(knowledgeApi, 'myPersonalDocuments')
      .mockResolvedValueOnce({ documents: [doc('d1', personalUploadSource('bot', path), '2026-11-29T00:00:00Z')] } as never)
      .mockResolvedValue({ documents: [doc('d1', personalUploadSource('bot', path), '2026-11-29T00:00:00Z'),
        doc('d2', personalUploadSource('bot', second), '2026-11-29T00:01:00Z')] } as never);
    const client = newClient();
    wrapWith(client, <PersonalSaveNote agentId="bot" path={path} />);
    expect(await screen.findByText('Saved in your materials')).toBeTruthy();
    // What the page does when a chat upload finishes (AgentDetail passes it to useChatAttachments as onUploaded).
    await client.invalidateQueries({ queryKey: ['v3-personal-documents'] });
    wrapWith(client, <PersonalSaveNote agentId="bot" path={second} />);
    await waitFor(() => expect(screen.getAllByTestId('personal-save-note')).toHaveLength(2));
    expect(list).toHaveBeenCalledTimes(2);
  });
});

describe('v3 upload chip gating', () => {
  const upload = { id: 'u1', name: 'sales.csv', path, source: 'human_input' } as ChatArtifactPart;

  it('lists the note only for the colleague\'s owner, and never asks the API otherwise', async () => {
    const list = listWith(doc('d1', personalUploadSource('bot', path), '2026-11-29T00:00:00Z'));
    const { rerender } = wrap(<ArtifactCards agentId="bot" artifacts={[upload]} />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(list).not.toHaveBeenCalled();
    expect(screen.queryByTestId('personal-save-note')).toBeNull();
    rerender(<QueryClientProvider client={new QueryClient()}><ArtifactCards agentId="bot" artifacts={[upload]} ownsColleague /></QueryClientProvider>);
    expect(await screen.findByTestId('personal-save-note')).toBeTruthy();
  });

  it('does not add the note to a delivered result', async () => {
    const list = listWith(doc('d1', personalUploadSource('bot', path), '2026-11-29T00:00:00Z'));
    wrap(<ArtifactCards agentId="bot" artifacts={[{ ...upload, source: 'artifact_delivery' }]} ownsColleague />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(list).not.toHaveBeenCalled();
  });
});
