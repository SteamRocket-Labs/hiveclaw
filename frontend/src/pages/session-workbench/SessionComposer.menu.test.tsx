// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string) => fallback || _key,
  }),
}));

import { SessionComposer } from './SessionComposer';

const permissionOptions = [
  { value: 'default' as const, label: 'Ask first', description: 'Ask before sensitive actions' },
  { value: 'auto' as const, label: 'Approve for me', description: 'Approve low-risk actions' },
];

function renderMenuComposer(overrides: Partial<React.ComponentProps<typeof SessionComposer>> = {}) {
  const props: React.ComponentProps<typeof SessionComposer> = {
    value: '',
    inputRef: React.createRef<HTMLTextAreaElement>(),
    fileInputRef: React.createRef<HTMLInputElement>(),
    placeholder: 'Ask the agent',
    disabled: false,
    attachments: [],
    permissionMode: 'default',
    permissionModeLabel: 'Ask first',
    // Default mode: the badge itself stays hidden (product definition P3).
    permissionModeVisible: false,
    permissionOptions,
    projectContextAvailable: true,
    modelLabel: 'GPT Test',
    planModeRequested: false,
    goalModeRequested: false,
    uploading: false,
    uploadProgress: -1,
    running: false,
    onChange: vi.fn(),
    onPaste: vi.fn(),
    onSubmit: vi.fn(),
    onStop: vi.fn(),
    onAction: vi.fn(),
    onPermissionModeChange: vi.fn(),
    onFilesSelected: vi.fn(),
    onRemoveAttachment: vi.fn(),
    onCancelUpload: vi.fn(),
    ...overrides,
  };
  return render(<SessionComposer {...props} />);
}

afterEach(() => cleanup());

it.each([
  { value: 'Analyze sales', attachments: [] },
  { value: '', attachments: [{ name: 'ready.csv' }] },
])('blocks button and keyboard submission during an upload with %j', (draft) => {
  const onSubmit = vi.fn();
  renderMenuComposer({ ...draft, uploading: true, uploadProgress: 101, onSubmit });
  expect((screen.getByTestId('session-composer-send') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByTestId('session-composer-send'));
  fireEvent.keyDown(screen.getByTestId('session-composer-input'), { key: 'Enter' });
  expect(onSubmit).not.toHaveBeenCalled();
  expect((screen.getByTestId('session-composer-input') as HTMLTextAreaElement).disabled).toBe(false);
  expect(screen.getByRole('status').textContent).toContain('Processing...');
  expect(screen.getByRole('status').textContent).not.toContain('0%');
  expect(screen.getByRole('status').querySelector('progress')?.hasAttribute('value')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Open composer actions' }));
  // v3: "+" items are relabeled: Plan Mode -> Show me the plan first, Goal mode -> Keep going until done.
  expect((screen.getByRole('menuitem', { name: /Show me the plan first/ }) as HTMLButtonElement).disabled).toBe(false);
  expect((screen.getByRole('menuitem', { name: /Keep going until done/ }) as HTMLButtonElement).disabled).toBe(false);
});

it('blocks Enter during an upload', () => {
  const onSubmit = vi.fn();
  renderMenuComposer({ value: 'Analyze sales', uploading: true, uploadProgress: 101, onSubmit });
  fireEvent.keyDown(screen.getByTestId('session-composer-input'), { key: 'Enter' });
  expect(onSubmit).not.toHaveBeenCalled();
});

it('keeps the permission badge hidden in default mode while the "+" menu opens the same selection', () => {
  const onPermissionModeChange = vi.fn();
  renderMenuComposer({ onPermissionModeChange });
  expect(screen.queryByTestId('session-composer-permission-badge')).toBeNull();
  expect(screen.queryByTestId('session-composer-permission-menu')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Open composer actions' }));
  fireEvent.click(screen.getByRole('menuitem', { name: /How to work this time/ })); // v3: was "Session permissions"
  const menu = screen.getByTestId('session-composer-permission-menu');
  expect(menu.hidden).toBe(false);
  expect(screen.queryByTestId('session-composer-permission-badge')).toBeNull();
  expect(screen.getByTestId('session-composer-permission-mode-default').getAttribute('aria-checked')).toBe('true');
  fireEvent.click(screen.getByTestId('session-composer-permission-mode-auto'));
  expect(onPermissionModeChange).toHaveBeenCalledWith('auto');
});

it('moves focus into the permission picker when it opens from the "+" menu', async () => {
  renderMenuComposer({});
  fireEvent.click(screen.getByRole('button', { name: 'Open composer actions' }));
  fireEvent.click(screen.getByRole('menuitem', { name: /How to work this time/ })); // v3: was "Session permissions"
  // The chosen menu item disappears; focus must land in the picker, not body.
  await waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('radio'));
});

it('offers remote tasks only where the conversation supports them and opens the panel on demand', () => {
  const onAction = vi.fn();
  const unavailable = renderMenuComposer({ onAction });
  fireEvent.click(screen.getByRole('button', { name: 'Open composer actions' }));
  expect(screen.queryByRole('menuitem', { name: /Remote tasks/ })).toBeNull();
  unavailable.unmount();

  const available = renderMenuComposer({ remoteWorkAvailable: true, onAction });
  fireEvent.click(screen.getByRole('button', { name: 'Open composer actions' }));
  fireEvent.click(screen.getByRole('menuitem', { name: /Remote tasks/ }));
  expect(onAction).toHaveBeenCalledWith('remote');
  expect(screen.getByRole('button', { name: 'Open composer actions' }).getAttribute('aria-expanded')).toBe('false');
});

// v3: the default composer is the input, attach, "+", a small model label and send (stop while a run is going).
it('attaches straight from the paperclip, and the "+" menu holds exactly the five v3 items (plus remote tasks only when offered)', () => {
  const onAction = vi.fn();
  renderMenuComposer({ onAction });
  fireEvent.click(screen.getByTestId('session-composer-attach'));
  expect(onAction).toHaveBeenCalledWith('upload');
  expect(screen.getByTestId('session-composer-model-badge').textContent).toBe('GPT Test');
  expect(screen.queryByTestId('session-composer-stop')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Open composer actions' }));
  const labels = screen.getAllByRole('menuitem').map(item => item.querySelector('strong')?.textContent);
  // v3 fix: 从资料里选 opened the project picker (it lists /projects, not 资料), and no composer capability attaches a 资料 file,
  // so the item is the project capability again, labelled as before v3 ("Project files").
  expect(labels).toEqual(['Upload', 'Project files', 'Show me the plan first', 'Keep going until done', 'How to work this time']);
});

// v3 fix: S1. The project item is an action that opens the project picker, not a switch (the chosen project and its
// remove control are shown by the picker panel above the composer, as before v3).
it('offers the project picker as a plain action named Project files: no switch, no pressed state, and never "Library"', () => {
  const onAction = vi.fn();
  renderMenuComposer({ onAction });
  fireEvent.click(screen.getByRole('button', { name: 'Open composer actions' }));
  expect(screen.queryByRole('menuitem', { name: /Library/ })).toBeNull();
  const item = screen.getByRole('menuitem', { name: /Project files/ });
  expect(item.hasAttribute('aria-pressed')).toBe(false);
  expect(within(item).queryByRole('switch')).toBeNull();
  expect(screen.queryByTestId('session-composer-action-project-switch')).toBeNull();
  fireEvent.click(item);
  expect(onAction).toHaveBeenCalledWith('project');
  expect(screen.getByRole('button', { name: 'Open composer actions' }).getAttribute('aria-expanded')).toBe('false');
});

it('disables the paperclip while an upload runs or ten files are attached', () => {
  const uploading = renderMenuComposer({ uploading: true, uploadProgress: 30 });
  expect((screen.getByTestId('session-composer-attach') as HTMLButtonElement).disabled).toBe(true);
  uploading.unmount();
  renderMenuComposer({ attachments: Array.from({ length: 10 }, (_, index) => ({ name: `f${index}.csv` })) });
  expect((screen.getByTestId('session-composer-attach') as HTMLButtonElement).disabled).toBe(true);
});

it('turns sending into stopping while a run is going, and offers send beside stop only for a typed follow-up', () => {
  const onStop = vi.fn();
  const idle = renderMenuComposer({ running: true, onStop });
  expect(screen.getByTestId('session-composer-stop')).toBeTruthy();
  expect(screen.queryByTestId('session-composer-send')).toBeNull();
  fireEvent.click(screen.getByTestId('session-composer-stop'));
  expect(onStop).toHaveBeenCalledTimes(1);
  idle.unmount();
  renderMenuComposer({ running: true, value: 'and then?' });
  expect(screen.getByTestId('session-composer-stop')).toBeTruthy();
  expect(screen.getByTestId('session-composer-send')).toBeTruthy();
});
