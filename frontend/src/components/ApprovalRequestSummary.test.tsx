import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import zh from '../i18n/zh.json';
import { translateFromCatalog } from '../test/i18nMock';
import ApprovalRequestSummary from './ApprovalRequestSummary';

const translate = (key: string, fallbackOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) =>
  translateFromCatalog(zh, key, fallbackOrOptions, options);

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: translate, i18n: { language: 'zh' } }) }));

// The details _request_message_approval (local_agent_channel_service.py) writes for a paired computer's work.
const localAgentApproval = {
  action_type: 'local_agent.execute',
  details: {
    requested_by: 'user-1',
    reason: 'Owner approval is required before dispatch to the trusted local runtime.',
    reason_code: 'local_agent_owner_approval',
    origin: { type: 'local_agent_channel', session_id: 'session-1', source: 'web' },
    attachment_count: 0,
  },
};

describe('ApprovalRequestSummary reason', () => {
  it('reads a paired computer approval in plain Chinese, not the audit sentence', () => {
    const markup = renderToStaticMarkup(<ApprovalRequestSummary approval={localAgentApproval} showDetails />);
    expect(markup).toContain('这项工作会交给一台已配对的电脑去做，确认后才会开始。');
    for (const word of ['Owner approval', 'runtime', 'dispatch', 'local agent', 'Local Agent']) {
      expect(markup.toLowerCase()).not.toContain(word.toLowerCase());
    }
  });

  it('still shows the reason text of an approval that carries no reason code', () => {
    const markup = renderToStaticMarkup(
      <ApprovalRequestSummary
        approval={{ action_type: 'workspace.command.escalation', details: { reason: '统计刚生成的报告行数。', command: 'wc -l report.md' } }}
        showDetails
      />,
    );
    expect(markup).toContain('统计刚生成的报告行数。');
  });

  it('v3 w3: the chat card and agent pages keep the command in view; only the admin list folds it', () => {
    const approval = { action_type: 'workspace.command.escalation', details: { reason: '统计行数。', command: 'wc -l report.md' } };
    const open = renderToStaticMarkup(<ApprovalRequestSummary approval={approval} showDetails />);
    expect(open).not.toContain('<details');
    expect(open).toContain('wc -l report.md');
    const folded = renderToStaticMarkup(<ApprovalRequestSummary approval={approval} showDetails foldDetails />);
    expect(folded).toContain('<details');
    expect(folded.replace(/<details[\s\S]*<\/details>/, '')).not.toContain('wc -l report.md');
  });
});
