// @vitest-environment jsdom
// v3 w3 (ask): the waiting card's three choices say the action (发出 / 先别发), not a permission (本次允许 / 拒绝).
// Run 51, compare/run51/approve-s1.png. Copy is read from the shipped zh catalog, so a missing or changed key shows here.
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import zh from '../../i18n/zh.json';
import SessionPermissionActions from '../agent-detail/SessionPermissionActions';
import type { SessionPermissionRequest } from '../agent-detail/chatRuntime';

const catalog = (key: string): unknown => key.split('.').reduce<unknown>(
  (node, part) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined), zh);
const tz = (key: string, fallback?: string | Record<string, unknown>, options?: Record<string, unknown>) => {
  const values = (typeof fallback === 'object' ? fallback : options) || {};
  const found = catalog(key);
  const text = typeof found === 'string' ? found : typeof fallback === 'string' ? fallback : key;
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => String(values[name] ?? ''));
};
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: tz, i18n: { language: 'zh' } }) }));
afterEach(() => { cleanup(); });

const labels = () => screen.getAllByRole('button').map(button => button.textContent);
const renderCard = (request: Partial<SessionPermissionRequest>) => render(
  <SessionPermissionActions permissionRequest={{ permission_request_id: 'p1', allow_session_allowed: true, ...request }}
    onResolveSessionPermission={vi.fn()} showArgumentDetails={false} t={tz as never} />);

describe('the waiting card names the action', () => {
  it('a plaza post reads 发出 / 发出，这次对话里同样的帖子不再问我 / 先别发, and says the scope is this conversation', () => {
    renderCard({ tool_name: 'plaza_create_post', arguments: { content: 'Weekly numbers.' } });
    expect(labels()).toEqual(['发出', '发出，这次对话里同样的帖子不再问我', '先别发']);
    // The grant is this conversation only, and for this exact post (governance.py _has_exact_session_grant): never 以后.
    expect(labels().join('')).not.toContain('以后');
    expect(screen.getAllByRole('button')[0].className).toContain('btn-primary');
    expect(screen.getAllByRole('button')[1].className).toContain('btn-secondary');
    expect(screen.getAllByRole('button')[2].className).toContain('btn-secondary');
  });

  it.each([
    ['plaza_add_comment', ['发出评论', '发出，这次对话里同样的评论不再问我', '先别发']],
    ['send_email', ['发出邮件', '发出，这次对话里同样的邮件不再问我', '先别发']],
    ['reply_email', ['发出邮件', '发出，这次对话里同样的邮件不再问我', '先别发']],
    ['send_feishu_message', ['发出消息', '发出，这次对话里同样的消息不再问我', '先别发']],
    ['write_file', ['改动文件', '改动，这次对话里同样的改动不再问我', '先别改']],
    ['edit_file', ['改动文件', '改动，这次对话里同样的改动不再问我', '先别改']],
    ['run_command', ['运行', '运行，这次对话里同样的命令不再问我', '先别运行']],
  ])('%s names its own action', (tool_name, expected) => {
    renderCard({ tool_name });
    expect(labels()).toEqual(expected);
  });

  it('a tool the member rarely meets gets the neutral set', () => {
    renderCard({ tool_name: 'create_employee_from_request' });
    expect(labels()).toEqual(['同意这一步', '同意，这次对话里同样的这一步不再问我', '先别做']);
  });

  it('a request with no tool name gets the neutral set too', () => {
    renderCard({});
    expect(labels()).toEqual(['同意这一步', '同意，这次对话里同样的这一步不再问我', '先别做']);
  });

  it('a delete shows two buttons, no once-only widening, and keeps the once-only note', () => {
    const { container } = renderCard({ tool_name: 'delete_file', risk_class: 'destructive_delete', allow_session_allowed: false });
    expect(labels()).toEqual(['删除', '先别删']);
    expect(container.textContent).toContain('删除类操作只能本次允许');
  });

  it.each(['delete_file', 'feishu_doc_delete', 'feishu_base_record_delete', 'feishu_calendar_delete'])(
    '%s is once only even when the request does not say so, so no second button repeats the first', tool_name => {
      // The backend declares these destructive (handlers/filesystem.py, handlers/feishu.py) and sends allow_session_allowed false,
      // but a request without the field must not grow a second 删除 button the backend would refuse.
      const { container } = renderCard({ tool_name, allow_session_allowed: undefined });
      expect(labels()).toEqual(['删除', '先别删']);
      expect(container.textContent).toContain('此操作只能本次允许');
    });

  it('a command the backend flags as a delete reads as a delete, not as running a command', () => {
    renderCard({ tool_name: 'run_command', risk_class: 'destructive_delete', allow_session_allowed: false });
    expect(labels()).toEqual(['删除', '先别删']);
  });

  it('keeps the once-only note for a non-delete action that cannot be allowed for the conversation', () => {
    const { container } = renderCard({ tool_name: 'send_email', allow_session_allowed: false });
    expect(labels()).toEqual(['发出邮件', '先别发']);
    expect(container.textContent).toContain('此操作只能本次允许');
  });
});
