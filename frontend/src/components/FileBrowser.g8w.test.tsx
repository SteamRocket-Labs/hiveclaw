// @vitest-environment jsdom
// G8 run, member S on a bot's file panel (shots/12-S-file-empty-D.png, 02-L-file-open-D.png): the Chinese UI showed the
// folder 「workspace」, the button 「⬆ Upload」 and an 8-byte file as 「0.0 KB」.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import FileBrowser, { type FileBrowserApi } from './FileBrowser';
import { formatFileSize } from './fileBrowserPaths';
import zh from '../i18n/zh.json';
import en from '../i18n/en.json';
import { translateFromCatalog } from '../test/i18nMock';

const catalog = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
      translateFromCatalog(catalog.current!, key, fallbackOrOptions, options),
  }),
}));
vi.mock('./MarkdownRenderer', () => ({ default: ({ content }: { content: string }) => <pre>{content}</pre> }));
afterEach(cleanup);

function api(files: Array<{ name: string; size: number }>): FileBrowserApi {
  return {
    list: vi.fn(async () => files.map((file) => ({ ...file, path: `workspace/${file.name}`, is_dir: false }))),
    read: vi.fn(async () => ({ content: '' })),
    write: vi.fn(async () => ({})),
    delete: vi.fn(async () => ({})),
    upload: vi.fn(async () => ({})),
  };
}
const features = { upload: true, directoryNavigation: true };

describe('the bot file panel speaks Chinese (G8 item 3)', () => {
  it('names the root folder 文件, offers 上传文件, and shows an 8-byte file as 8 B', async () => {
    catalog.current = zh;
    const { container } = render(<FileBrowser api={api([{ name: 'quote-L.md', size: 8 }])} rootPath="workspace" features={features} />);
    await screen.findByText('quote-L.md');
    expect(container.querySelector('.file-browser-crumb-root')?.textContent).toBe('📁 文件');
    expect(screen.getByRole('button', { name: /上传文件/ })).toBeTruthy();
    expect(container.textContent).toContain('8 B');
    expect(container.textContent).not.toContain('0.0 KB');
    expect(container.textContent).not.toContain('workspace');
    expect(container.textContent).not.toContain('Upload');
  });

  it('shows the same panel in English with the English catalog', async () => {
    catalog.current = en;
    const { container } = render(<FileBrowser api={api([{ name: 'quote-L.md', size: 8 }])} rootPath="workspace" features={features} />);
    await screen.findByText('quote-L.md');
    expect(container.querySelector('.file-browser-crumb-root')?.textContent).toBe('📁 Files');
    expect(screen.getByRole('button', { name: /Upload File/ })).toBeTruthy();
    expect(container.textContent).toContain('8 B');
  });

  it('keeps kilobytes and megabytes for larger files', () => {
    expect(formatFileSize(0)).toBe('0 B');
    expect(formatFileSize(1023)).toBe('1023 B');
    expect(formatFileSize(1024)).toBe('1.0 KB');
    expect(formatFileSize(1536)).toBe('1.5 KB');
    expect(formatFileSize(5 * 1024 * 1024)).toBe('5.0 MB');
  });
});
