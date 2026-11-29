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

const doc = (id: string, uri: string, created: string, kind = 'chat_attachment') => ({
  document_id: id, title: 't', source_kind: kind, source_uri: uri, source_sha256: '', source_ref: '', canonical_md_path: '', status: 'ready',
  sensitivity: 'internal', agent_searchable: true, segment_count: 1, created_at: created, updated_at: created, metadata: {},
});
const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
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
