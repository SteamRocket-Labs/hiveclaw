import fs from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import MarkdownRenderer from './MarkdownRenderer';
import run19 from '../test/fixtures/x3dRun19Rows.json';

// 渲染契约：MarkdownRenderer 只输出语义 class（.md-content 体系），
// 不再内嵌 inline style —— 视觉全部由 index.css 承担。

describe('MarkdownRenderer', () => {
  it('renders the recorded row-8 CJK strong delimiter through the real renderer', () => {
    const content = '**核心结论：**2026-10-01';
    const html = renderToStaticMarkup(<MarkdownRenderer content={content} />);
    expect(html).toContain('<strong>核心结论：</strong>2026-10-01');
    expect(html).not.toContain('**');
  });

  it('wraps output in md-content and renders semantic classes', () => {
    const html = renderToStaticMarkup(
      <MarkdownRenderer content={'# Title\n\nBody with `code` and **bold**.\n\n- item one\n- item two'} />,
    );
    expect(html).toContain('class="md-content"');
    expect(html).toContain('class="md-h md-h1"');
    expect(html).toContain('class="md-code"');
    expect(html).toContain('class="md-list"');
    expect(html).toContain('<strong>bold</strong>');
  });

  it('does not emit inline styles from markdown structures', () => {
    const html = renderToStaticMarkup(
      <MarkdownRenderer
        content={'## Head\n\n> quote line\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n```js\nconst x = 1;\n```'}
      />,
    );
    expect(html).toContain('class="md-quote"');
    expect(html).toContain('class="md-table"');
    expect(html).toContain('class="md-pre"');
    expect(html).not.toMatch(/<(p|h2|pre|table|blockquote|code)[^>]*style=/);
  });

  it('treats blank lines as block separators without emitting <br>', () => {
    const html = renderToStaticMarkup(<MarkdownRenderer content={'para one\n\npara two'} />);
    expect(html).toContain('<p>para one</p>');
    expect(html).toContain('<p>para two</p>');
    expect(html).not.toContain('<br');
  });

  it('renders links with md-link and external rel', () => {
    const html = renderToStaticMarkup(<MarkdownRenderer content={'[docs](https://example.com)'} />);
    expect(html).toContain('class="md-link"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it('never renders raw HTML or executable event attributes', () => {
    const html = renderToStaticMarkup(
      <MarkdownRenderer
        content={'before <img src=x onerror="globalThis.pwned=true"><script>globalThis.pwned=true</script> after'}
      />,
    );

    expect(html).not.toContain('<img src="x"');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('onerror=');
    expect(html).toContain('before');
    expect(html).toContain('after');
  });

  it('rejects executable and credential-bearing markdown URLs', () => {
    const html = renderToStaticMarkup(
      <MarkdownRenderer
        content={'[unsafe](javascript:alert(1)) ![bad](data:text/html;base64,PHNjcmlwdD4=) [token](/api/agents/a/files/download?token=secret)'}
      />,
    );

    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('data:text/html');
    expect(html).not.toContain('token=secret');
  });
});


it('X3d-5 preserves single tilde date ranges from run 19 while retaining double-tilde strikethrough', () => {
  const html = renderToStaticMarkup(<MarkdownRenderer content={run19.dateSentence} />);
  expect(html).toContain('11-09~11-15');
  expect(html).toContain('11-02~11-08');
  expect(html).toContain('10,000 元');
  expect(html).not.toContain('<del>');
  expect(renderToStaticMarkup(<MarkdownRenderer content="~~已撤回~~" />)).toContain('<del>已撤回</del>');
});

it('v3 w4: wraps reply tables in a scroll box and prevents narrow numeric/date cells from breaking while long text cells still wrap', () => {
  const tableMd = [
    '| 序号 | 时间 | 作者 | 内容摘要 | 互动 |',
    '| --- | --- | --- | --- | --- |',
    '| 15 | 11-13 13:54 | 我的助理 | E2E 第十七轮测试帖，请忽略 | ❤️0 💬0 |',
    '| 18 | 04-11 04:28 | Web3研究员 | CPI 超预期，3 月 CPI 3.3% 创两年新高；BTC 在 $71K–$73K 区间抗跌；4/9 BTC ETF 净流入 $358.1M | ❤️0 💬0 |',
  ].join('\n');

  const html = renderToStaticMarkup(<MarkdownRenderer content={tableMd} />);
  expect(html).toContain('<div class="md-table-wrap"><table class="md-table">');
  expect(html).toContain('<td class="md-cell-compact">15</td>');
  expect(html).toContain('<td class="md-cell-compact">11-13 13:54</td>');
  expect(html).toContain('<td class="md-cell-compact">我的助理</td>');
  expect(html).toContain('<td class="md-cell-compact">Web3研究员</td>');
  expect(html).toContain('<td class="md-cell-wrap">CPI 超预期');
  expect(html).not.toMatch(/<(table|td|th)[^>]*style=/);

  const cssPath = path.resolve(__dirname, './MarkdownRenderer.css');
  expect(fs.existsSync(cssPath)).toBe(true);
  const css = fs.readFileSync(cssPath, 'utf8');
  expect(css).toMatch(/\.md-table-wrap[\s\S]*overflow-x:\s*auto/);
  expect(css).toMatch(/word-break:\s*normal/);
  expect(css).toMatch(/overflow-wrap:\s*break-word/);
  expect(css).toMatch(/\.md-cell-compact[\s\S]*white-space:\s*nowrap/);
  expect(css).toMatch(/\.md-cell-wrap[\s\S]*overflow-wrap:\s*anywhere/);
});
