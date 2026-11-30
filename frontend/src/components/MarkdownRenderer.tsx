import React, { useMemo, useState } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components, type UrlTransform } from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import { attention } from 'micromark-core-commonmark';
import type { Extension, Token } from 'micromark-util-types';
import type { Processor } from 'unified';

import {
  apiPathFromBrowserUrl,
  downloadAuthenticatedBrowserResource,
} from '../utils/authenticatedResource';
import AuthenticatedImage from './AuthenticatedImage';
import './MarkdownRenderer.css';

const CREDENTIAL_QUERY_KEYS = new Set([
  'access_token',
  'api_key',
  'apikey',
  'auth',
  'authorization',
  'bearer',
  'token',
]);

// CommonMark treats a closing punctuation mark before ** as an
// opening delimiter when the following character is a letter or digit.
// Extend the native tokenizer so escaped markers and code keep native rules.
// Compatibility ceiling: this relies on the attention tokenizer's _close flag
// in micromark-core-commonmark 2.0.3. If an upgrade changes it, the row-8 render
// test fails; replace this extension with remark-cjk-friendly for that upgrade.
function remarkChineseStrong(this: Processor) {
  const data = this.data() as { micromarkExtensions?: Extension[] };
  const extension: Extension = { text: { 42: {
    ...attention,
    tokenize(effects, ok, nok) {
      const previous = this.previous;
      let sequence: Token | undefined;
      return attention.tokenize.call(this, { ...effects, exit(type) {
        const token = effects.exit(type);
        if (type === 'attentionSequence') sequence = token;
        return token;
      } }, code => {
        if (sequence && sequence.end.offset - sequence.start.offset === 2
          && previous != null && previous > 0 && code != null && code > 0
          && ((/[\u3001-\u303f\uff01-\uff65]/u.test(String.fromCodePoint(previous)) && !/\s/u.test(String.fromCodePoint(code)))
            || (/\p{P}/u.test(String.fromCodePoint(previous))
              && /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}/u.test(String.fromCodePoint(code))))) sequence._close = true;
        return ok(code);
      }, nok);
    },
  } } };
  (data.micromarkExtensions ??= []).push(extension);
}

function containsCredentialQuery(value: string): boolean {
  try {
    const url = new URL(value, 'http://localhost');
    return [...url.searchParams.keys()].some((key) => CREDENTIAL_QUERY_KEYS.has(key.toLowerCase()));
  } catch {
    return true;
  }
}

/**
 * Markdown URL policy: links may use http(s), mailto, or same-origin relative
 * paths. Images are restricted to app-owned resources; raw data URLs and
 * remote tracking pixels are not rendered.
 */
export const safeMarkdownUrl: UrlTransform = (value, _key, node) => {
  const candidate = value.trim();
  if (!candidate || /[\u0000-\u001f\u007f]/.test(candidate) || containsCredentialQuery(candidate)) {
    return null;
  }

  const isImage = node.tagName === 'img';
  if (candidate.startsWith('/')) {
    if (candidate.startsWith('//')) return null;
    if (isImage && !candidate.startsWith('/api/') && !candidate.startsWith('/assets/')) return null;
    return candidate;
  }

  let protocol = '';
  try {
    protocol = new URL(candidate).protocol.toLowerCase();
  } catch {
    // Plain relative paths are valid links, but not valid image sources.
    return isImage ? null : defaultUrlTransform(candidate);
  }

  if (isImage) return null;
  if (!['http:', 'https:', 'mailto:'].includes(protocol)) return null;
  return defaultUrlTransform(candidate);
};

function filenameFromUrl(value: string): string {
  try {
    const url = new URL(value, 'http://localhost');
    return decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || 'download');
  } catch {
    return 'download';
  }
}

function MarkdownImage({ src, alt }: { src?: string; alt?: string }) {
  if (!src) return null;
  return (
    <AuthenticatedImage
      src={src}
      alt={alt || ''}
      className="md-img"
      pendingClassName="md-img-pending"
      loading="lazy"
      decoding="async"
    />
  );
}

function MarkdownLink({
  href,
  children,
  ...props
}: React.AnchorHTMLAttributes<HTMLAnchorElement>) {
  const [error, setError] = useState<string | null>(null);
  const authenticated = Boolean(href && apiPathFromBrowserUrl(href));
  return (
    <>
      <a
        {...props}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="md-link"
        onClick={authenticated && href ? (event) => {
          event.preventDefault();
          setError(null);
          void downloadAuthenticatedBrowserResource(href, filenameFromUrl(href)).catch((reason) => {
            setError(reason instanceof Error ? reason.message : String(reason));
          });
        } : undefined}
      >
        {children}
      </a>
      {error ? <span className="md-link-error" role="alert">{error}</span> : null}
    </>
  );
}

const COMPACT_TABLE_CELL_MAX_CHARS = 16;

function plainNodeText(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(plainNodeText).join('');
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return plainNodeText(node.props.children);
  }
  return '';
}

function tableCellClassName(children: React.ReactNode, existing?: string): string {
  const text = plainNodeText(children).trim();
  const cellClass = !text || (!text.includes('\n') && text.length <= COMPACT_TABLE_CELL_MAX_CHARS)
    ? 'md-cell-compact'
    : 'md-cell-wrap';
  return [existing, cellClass].filter(Boolean).join(' ');
}

const markdownComponents: Components = {
  h1: (props) => <h1 {...props} className="md-h md-h1" />,
  h2: (props) => <h2 {...props} className="md-h md-h2" />,
  h3: (props) => <h3 {...props} className="md-h md-h3" />,
  h4: (props) => <h4 {...props} className="md-h md-h4" />,
  h5: (props) => <h5 {...props} className="md-h md-h5" />,
  h6: (props) => <h6 {...props} className="md-h md-h6" />,
  blockquote: (props) => <blockquote {...props} className="md-quote" />,
  table: ({ node: _node, ...props }) => (
    <div className="md-table-wrap">
      <table {...props} className="md-table" />
    </div>
  ),
  th: ({ node: _node, className, children, ...props }) => (
    <th {...props} className={tableCellClassName(children, className)}>
      {children}
    </th>
  ),
  td: ({ node: _node, className, children, ...props }) => (
    <td {...props} className={tableCellClassName(children, className)}>
      {children}
    </td>
  ),
  ul: (props) => <ul {...props} className="md-list" />,
  ol: (props) => <ol {...props} className="md-list" />,
  hr: (props) => <hr {...props} className="md-hr" />,
  pre: (props) => <pre {...props} className="md-pre" />,
  code: ({ className, ...props }) => (
    <code {...props} className={[className, 'md-code'].filter(Boolean).join(' ')} />
  ),
  a: ({ href, children, ...props }) => <MarkdownLink {...props} href={href}>{children}</MarkdownLink>,
  img: ({ src, alt }) => <MarkdownImage src={typeof src === 'string' ? src : undefined} alt={alt} />,
};

interface MarkdownRendererProps {
  content: string;
  style?: React.CSSProperties;
  className?: string;
}

export const MarkdownRenderer = React.memo(function MarkdownRenderer({
  content,
  style,
  className,
}: MarkdownRendererProps) {
  const classes = useMemo(() => (className ? `md-content ${className}` : 'md-content'), [className]);
  return (
    <div className={classes} style={style}>
      <ReactMarkdown
        skipHtml
        remarkPlugins={[[remarkGfm, { singleTilde: false }], remarkChineseStrong]}
        rehypePlugins={[rehypeSanitize]}
        urlTransform={safeMarkdownUrl}
        components={markdownComponents}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});

export default MarkdownRenderer;
