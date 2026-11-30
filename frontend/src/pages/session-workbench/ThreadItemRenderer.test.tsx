import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import zhCatalog from '../../i18n/zh.json';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (_key: string, fallback?: string | Record<string, unknown>, options?: Record<string, unknown>) => {
      if (_key === 'sessionWorkbench.threadItem.failure.quotaExhausted') {
        return '模型额度或余额不足，请联系管理员检查额度，或切换模型后重试。';
      }
      if (_key === 'sessionWorkbench.threadItem.failure.modelMissing') {
        return '当前 Agent 尚未配置模型。请在“权限与设置”中选择模型，或联系管理员配置后再重试。';
      }
      if (_key === 'sessionWorkbench.threadItem.failure.authOrPermission') {
        return '模型服务的身份验证或权限检查失败。请联系管理员检查 API Key 和模型访问权限，修复后再重试。';
      }
      if (_key === 'sessionWorkbench.threadItem.failure.deliveryUnknown') {
        return '这次请求没有确认完成。';
      }
      const value = typeof fallback === 'string' ? fallback : String(options?.defaultValue || _key);
      return Object.entries(options || {}).reduce(
        (text, [name, replacement]) => text.replace(new RegExp(`{{\\s*${name}\\s*}}`, 'g'), String(replacement)),
        value.replace('{{status}}', String(options?.status || '')).replace('{{count}}', String(options?.count || '')),
      );
    },
  }),
}));

import type { ThreadItem, ThreadItemType } from '../../api/domains/threadItems.generated';
import { ThreadItemInspector } from './ThreadItemInspector';
import { shouldRenderThreadItemInConversation, ThreadItemRenderer } from './ThreadItemRenderer';
import { compatibilityProjectionEvent } from '../agent-detail/sessionEventConsumer';
import { normalizeThreadItemPayload } from './threadItemReducer';

const DATA_BY_TYPE: Record<ThreadItemType, Record<string, unknown>> = {
  user_message: {},
  agent_message: {},
  reasoning: {},
  tool_call: { tool_name: 'read_file', arguments: { path: 'a.md' } },
  tool_result: { event_type: 'tool_result', tool_name: 'read_file', success: true },
  approval_request: {
    permission_request_id: 'permission-7',
    tool_name: 'write_file',
    arguments: { path: 'report.md' },
    permission_mode: 'default',
    risk_class: 'controlled_write',
    expires_at: '2026-07-10T12:30:00Z',
    allow_session_allowed: false,
    destructive: false,
  },
  approval_decision: { permission_request_id: 'permission-7', action: 'allow_once' },
  plan: { plan_id: 'plan-1', phase: 'confirmed' },
  workflow_activity: { workflow_run_id: 'workflow-1', label: 'Review' },
  subagent_activity: { runtime_task_id: 'task-1', target_agent_name: 'researcher' },
  agent_team_activity: { runtime_task_id: 'task-team', member_name: 'reviewer' },
  peer_a2a_activity: { runtime_task_id: 'task-a2a', target_agent_name: 'researcher', read_only: true },
  context_compaction: {
    original_message_count: 120,
    kept_message_count: 24,
    continuity_sections_injected: ['Task Ledger'],
  },
  artifact: { artifact_id: 'artifact-1', path: 'report.md', action: 'updated' },
  boundary: { phase: 'cancelled', reason: 'user_stop' },
  warning: { code: 'semantic_retrieval_unavailable', reason: 'Partial context', retryable: true },
  error: { code: 'provider_timeout', reason: 'Timed out', retryable: true },
  event: { event_type: 'hook_progress', title: 'Hook' },
};

function item(itemType: ThreadItemType): ThreadItem {
  return {
    schema: 'hive.thread_item.v1',
    schema_version: 1,
    id: `item-${itemType}`,
    sequence: 1,
    item_type: itemType,
    item_status: itemType === 'approval_request' ? 'waiting_user' : 'succeeded',
    actor_type: 'system',
    event_type: itemType,
    type: itemType,
    role: 'system',
    visibility_scope: 'direct_user',
    listed_surface: 'chat',
    content: `${itemType} content`,
    parts: [],
    metadata: {},
    evidence_refs: [{ kind: 'transcript_event', id: `item-${itemType}` }],
    item_data: DATA_BY_TYPE[itemType],
    audience: 'operator',
    user_summary: `${itemType} summary`,
    user_action: null,
    operator_details: {
      item_data: DATA_BY_TYPE[itemType],
      metadata: {},
      evidence_refs: [{ kind: 'transcript_event', id: `item-${itemType}` }],
      links: {},
    },
  } as ThreadItem;
}

describe('ThreadItemRenderer', () => {
  it.each([
    ['permission_denied', '当前没有权限完成这次操作。'],
    ['blocked', '当前没有权限完成这次操作。'],
    ['capability_denied', '当前没有权限完成这次操作。'],
    ['approval_required', '需要你的确认：Write file'],
    ['permission_resolved', '已记录你的决定。'],
  ])('X6c keeps the projected sentence for a request-less member permission: %s', (status, sentence) => {
    const permission = {
      ...item('approval_request'), audience: 'user', event_type: 'permission',
      item_data: { ...DATA_BY_TYPE.approval_request, permission_request_id: 'unknown' },
      metadata: { status }, content: sentence, user_summary: sentence,
    } as ThreadItem;
    const markup = renderToStaticMarkup(<ThreadItemRenderer item={permission} />);
    expect(markup).toContain(sentence);
    expect(markup).not.toContain('This needs your approval');
    // Operator rendering is not a member projection, even without a request.
    const operator = renderToStaticMarkup(<ThreadItemRenderer item={{ ...permission, audience: 'operator' }} />);
    expect(operator).toContain('This needs your approval');
  });

  // The screenshot exposes this prefix through `env | grep -iE`; the pattern
  // and find arguments are reconstructed because the input covers the tail.
  const step4Command = 'ls -la uploads | head; echo "=== hidden ==="; ls -la .[a-z]* 2>/dev/null | head; echo "=== env ==="; env | grep -iE "workspace|sandbox"; find / -name "*.md" 2>/dev/null | head';
  // X1-r3 ruling 5: the caution now also names 修改内容 / change content —
  // the real effect of write/edit-style tools the old sentence omitted.
  const uncertainImpact = 'This step may change content, read sensitive information or affect areas outside the workspace; review exactly what will run before approving.';

  function commandApproval(command: unknown, impact?: string): ThreadItem {
    return {
      ...item('approval_request'),
      audience: 'user',
      item_data: { ...DATA_BY_TYPE.approval_request, tool_name: 'run_command', arguments: { command } },
      user_action: impact ? { kind: 'resolve_approval', label: 'Review', impact, details: [] } : null,
    } as ThreadItem;
  }

  it.each([
    step4Command,
    'env', '/usr/bin/env', 'printenv', 'printenv API_KEY', 'set', 'export -p',
    'cat /proc/self/environ', 'cat /proc/123/environ', 'cat .env', 'cat .env.local',
    'cat workspace/.env.production',
    'grep foo .env', 'cat ~/.ssh/*', 'cat ~/.ssh/id_rsa', 'cat $HOME/.ssh/id_rsa',
    'cat workspace/.git/config', 'cat .bash_history',
    'history', 'fc -l', 'ps e', 'git config --list',
    'find / -name report.md', 'cat /etc/passwd', 'ls /', 'ls /other-workspace', 'ls ~',
    'ls ..', 'ls workspace/../../', 'ls -L workspace/link',
    'ls; printenv', 'ls && env', 'ls\nprintenv', 'wc -l report.csv | env',
    'cat $(printenv CONFIG)', 'cat `printenv CONFIG`', 'ls > /etc/output',
    'grep --include=.env foo workspace/', 'wc --files0-from=/etc/filelist',
    'python -c "import os; print(os.environ)"', 'python3 x.py', 'echo x > a.md', 'sed -i s/a/b/ report.md', 'mv a b',
  ])('does not label sensitive, outside, or uncertain command reads as reversible: %s', (command) => {
    // Canonical projections can carry the old low-impact platform copy.
    const approval = commandApproval(command, '可撤销或只读操作');
    const markup = renderToStaticMarkup(<ThreadItemRenderer item={approval} approvalArguments={{ command }} />);
    expect(markup).toContain(uncertainImpact);
    expect(markup).not.toMatch(/Reversible or read-only|可撤销或只读操作/);
  });

  it.each([
    'ls', 'ls -la', 'ls workspace/', 'wc -l report.csv', 'grep foo workspace/x.md', 'cat report.md',
    // R11f r2 removes filename guesses; only literal path and syntax checks remain.
    'cat config.env', 'cat config.env.production', 'cat id_rsa', 'cat id_dsa', 'cat id_ecdsa',
    'cat id_ed25519', 'cat credentials', 'cat credentials.json', 'cat secrets', 'cat secrets.json',
    'grep foo workspace/private.pem', 'cat workspace/private.key', 'cat credentials.yml',
    'cat secrets.yaml', 'cat service-account.json', 'cat kubeconfig',
  ])
  ('keeps a recognized workspace read reversible: %s', (command) => {
    for (const impact of [undefined, '批准后这次操作才会执行，完成后结果会回到这里。']) {
      const markup = renderToStaticMarkup(<ThreadItemRenderer item={commandApproval(command, impact)} />);
      expect(markup).toContain('Reversible or read-only');
      expect(markup).not.toContain(uncertainImpact);
    }
  });

  it.each([undefined, null, '', 42, {}])('keeps missing or invalid commands uncertain: %s', (command) => {
    for (const impact of [undefined, '可撤销或只读操作']) {
      const markup = renderToStaticMarkup(<ThreadItemRenderer item={commandApproval(command, impact)} />);
      expect(markup).toContain(uncertainImpact);
      expect(markup).not.toMatch(/Reversible or read-only|可撤销或只读操作/);
    }
  });

  it.each([
    ['execute_code', { language: 'bash', code: "env | grep -iE key; find / -name '*.pem'" }],
    ['run_skill_tool', { skill_name: 'example', tool_name: 'script' }],
    ['send_email', { to: 'user@example.com', subject: 'Report' }],
    ['reply_email', {}], ['send_feishu_message', {}], ['write_file', { path: 'report.md' }],
    ['mcp_example_tool', {}], ['office_document_create', {}], ['office_document_apply', {}],
    ['set_trigger', {}], ['import_mcp_server', {}], ['create_employee_from_request', {}], ['unknown_tool', {}],
  ])('keeps %s approvals cautious on live and projected cards', (toolName, toolArguments) => {
    for (const impact of [undefined, '可撤销或只读操作']) {
      const approval = {
        ...commandApproval(undefined, impact),
        item_data: { ...DATA_BY_TYPE.approval_request, tool_name: toolName, arguments: toolArguments },
      } as ThreadItem;
      const markup = renderToStaticMarkup(<ThreadItemRenderer item={approval} approvalArguments={toolArguments} />);
      expect(markup).toContain(uncertainImpact);
      expect(markup).not.toMatch(/Reversible or read-only|可撤销或只读操作/);
    }
  });

  it.each([false, true])('keeps the employee permanence hint on creation cards (destructive: %s)', (destructive) => {
    // Cards stored before create_employee_from_request became destructive (3a2e61dd) still show the hint, as on base.
    const approval = {
      ...commandApproval(undefined),
      item_data: { ...DATA_BY_TYPE.approval_request, tool_name: 'create_employee_from_request', arguments: {}, destructive },
    } as ThreadItem;
    const markup = renderToStaticMarkup(<ThreadItemRenderer item={approval} />);
    expect(markup).toContain('The employee can be deactivated, but cannot be deleted.');
  });

  it.each(['env', 'ls'])('classifies arguments on live items without fetched approval arguments: %s', (command) => {
    const markup = renderToStaticMarkup(<ThreadItemRenderer item={commandApproval(command)} />);
    expect(markup).toContain(command === 'ls' ? 'Reversible or read-only' : uncertainImpact);
  });

  it('classifies the full fetched command even when the item has no arguments and the detail is truncated', () => {
    const command = `ls ${'report '.repeat(60)}; env`;
    const approval = commandApproval(undefined, '可撤销或只读操作');
    const markup = renderToStaticMarkup(<ThreadItemRenderer item={approval} approvalArguments={{ command }} />);
    expect(markup).toContain(uncertainImpact);
  });

  it.each([['run_command', 'rm report.md'], ['delete_file', undefined], ['run_command', 'ls'], ['create_employee_from_request', undefined]])
  ('preserves the existing irreversible label and approval controls for %s %s', (toolName, command) => {
    const approval = commandApproval(command, '可撤销或只读操作');
    if (approval.item_type === 'approval_request') {
      approval.item_data.tool_name = toolName;
      approval.item_data.destructive = true;
    }
    const markup = renderToStaticMarkup(<ThreadItemRenderer item={approval} approvalActions={<button>Allow once</button>} />);
    expect(markup).toContain('Irreversible action');
    expect(markup).toContain('Allow once');
    expect(markup).not.toContain(uncertainImpact);
    expect(markup).not.toMatch(/Reversible or read-only|可撤销或只读操作/);
  });

  it.each([false, true])('shows an unconfirmed finish for typed unknown delivery without promising a retry: %s', (retryable) => {
    const failure = { ...item('error'), event_type: 'runtime_failure', item_status: 'failed', audience: 'user',
      metadata: { delivery_state: 'unknown' },
      content: 'PRIVATE_PROVIDER_ERROR', user_summary: 'Check the configuration before retrying.',
      item_data: { code: 'auth_or_permission', retryable, reason: 'provider_error', retry_reason: null },
    } as ThreadItem;
    const markup = renderToStaticMarkup(<ThreadItemRenderer item={failure} />);
    expect(markup).toContain('这次请求没有确认完成');
    expect(markup).not.toMatch(/可以重试|API Key|修复后再重试|安全重试|Check the configuration|PRIVATE_PROVIDER_ERROR/);
  });

  it.each([true, false])('explains authentication recovery independently of replay safety: %s', (retryable) => {
    const failure = { ...item('error'), event_type: 'runtime_failure', item_status: 'failed',
      audience: 'user', content: 'PRIVATE_PROVIDER_ERROR', user_summary: 'Stale temporary failure summary',
      item_data: { code: 'auth_or_permission', retryable, reason: 'provider_error', retry_reason: null },
    } as ThreadItem;
    const markup = renderToStaticMarkup(<ThreadItemRenderer item={failure} />);
    expect(markup).toContain('身份验证或权限检查失败');
    expect(markup).toContain('API Key');
    expect(markup).toContain('修复后再重试');
    expect(markup).not.toMatch(/temporarily unavailable|Stale temporary|PRIVATE_PROVIDER_ERROR/);
  });

  it('shows a settled permission decision as one plain line while retaining operator-only visibility', () => {
    const decision = { ...item('approval_decision'), audience: 'user', event_type: 'permission_resolved' } as ThreadItem;
    expect(shouldRenderThreadItemInConversation(decision, false)).toBe(true);
    expect(shouldRenderThreadItemInConversation({ ...decision, audience: 'operator' }, false)).toBe(false);
    const summaryText = (html: string) => (html.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/)?.[1] || '').replace(/<[^>]+>/g, '');
    const markup = renderToStaticMarkup(<ThreadItemRenderer item={decision} />);
    // v3 w3 (ask, r2): check the record's <summary> label directly (the fold body always contains "Not done. Nothing was changed." on deny).
    expect(summaryText(markup)).toContain('Step approved');
    expect(markup).toContain('Allowed once; the next one asks again.');
    expect(markup).not.toContain('Approval decision');
    expect(markup).not.toContain('allow_once');
    expect(markup).not.toContain('Approval required');
    const denied = { ...decision, item_data: { ...decision.item_data, action: 'deny' } } as ThreadItem;
    const deniedSummary = summaryText(renderToStaticMarkup(<ThreadItemRenderer item={denied} />));
    expect(deniedSummary).toContain('Not done');
    expect(deniedSummary).not.toContain('Step approved');
    const sessionWide = { ...decision, item_data: { ...decision.item_data, action: 'allow_session' } } as ThreadItem;
    // The conversation-wide choice is told apart in the fold's scope line now that the label reads the same.
    const sessionMarkup = renderToStaticMarkup(<ThreadItemRenderer item={sessionWide} />);
    expect(summaryText(sessionMarkup)).toContain('Step approved');
    expect(sessionMarkup).toContain('Allowed for this conversation; this same step will not ask again.');
  });
  it('keeps the source-access notice out of the conversation; operators still get a clean card', () => {
    const notice = { ...item('warning'), event_type: 'source_access_notice', item_status: 'waiting_user',
      audience: 'user', content: 'PRIVATE_CANARY', user_summary: 'PRIVATE_CANARY' } as ThreadItem;
    // The platform no longer interposes source cards in the user conversation (P3).
    expect(shouldRenderThreadItemInConversation(notice, false)).toBe(false);
    const operatorMarkup = renderToStaticMarkup(<ThreadItemRenderer item={{ ...notice, audience: 'operator' }} />);
    expect(operatorMarkup).toContain('Source access');
    expect(operatorMarkup).not.toMatch(/Runtime error|Runtime warning|task stopped|PRIVATE_CANARY|retryable/);
  });
  it('renders every discriminated variant with an explicit technical-details control', () => {
    for (const itemType of Object.keys(DATA_BY_TYPE) as ThreadItemType[]) {
      const markup = renderToStaticMarkup(<ThreadItemRenderer item={item(itemType)} onSelect={() => undefined} />);
      expect(markup).toContain(`data-thread-item-type="${itemType}"`);
      expect(markup).toContain('data-thread-item-status=');
      expect(markup).toContain('data-testid="thread-item-technical-details"');
      expect(markup).not.toContain('role="button"');
      expect(markup).not.toContain('tabindex="0"');
    }
  });

  it('renders the runtime_failure error card with the safe humanized quota message (Codex finding 1)', () => {
    // The canonical thread item produced by the session-event consumer for a
    // run-scoped runtime_failure: typed failure fields only, no assistant
    // message, no natural-language scanning.
    const failure: ThreadItem = {
      ...item('error'),
      id: 'failure-item-1',
      item_type: 'error',
      item_status: 'failed',
      event_type: 'runtime_failure',
      content: '[LLM Error] AI 模型额度或余额不足，请联系管理员检查账户余额、模型额度或切换模型。',
      user_summary: 'Model quota or balance is insufficient. Ask an administrator to check quota, or switch models and retry.',
      audience: 'user',
      item_data: { code: 'quota_exhausted', reason: 'provider_error', retryable: true, retry_reason: null },
    } as ThreadItem;

    expect(shouldRenderThreadItemInConversation(failure, false)).toBe(true);
    const markup = renderToStaticMarkup(<ThreadItemRenderer item={failure} onSelect={() => undefined} />);
    expect(markup).toContain('data-thread-item-type="error"');
    expect(markup).toContain('额度或余额不足');
    expect(markup).not.toContain('Model quota or balance');
    expect(markup).not.toContain('[LLM Error]');
    expect(markup).not.toContain('#1');
  });

  it('renders a missing-model failure as a stable localized recovery card', () => {
    const failure: ThreadItem = {
      ...item('error'),
      id: 'failure-model-missing-1',
      item_type: 'error',
      item_status: 'failed',
      event_type: 'runtime_failure',
      content: '',
      user_summary: '',
      audience: 'user',
      item_data: {
        code: 'llm_model_missing',
        reason: 'provider_error',
        retryable: false,
        retry_reason: null,
      },
    } as ThreadItem;

    expect(shouldRenderThreadItemInConversation(failure, false)).toBe(true);
    const markup = renderToStaticMarkup(<ThreadItemRenderer item={failure} onSelect={() => undefined} />);
    expect(markup).toContain('当前 Agent 尚未配置模型');
    expect(markup).toContain('权限与设置');
    expect(markup).not.toContain('llm_model_missing');
  });

  it('keeps non-blocking memory degradation out of the conversation while retaining it for operators', () => {
    const warning = {
      ...item('warning'),
      event_type: 'memory_context_degraded',
      audience: 'user',
      operator_details: null,
      user_action: null,
    } as ThreadItem;

    expect(shouldRenderThreadItemInConversation(warning, false)).toBe(false);
    expect(shouldRenderThreadItemInConversation({ ...warning, audience: 'operator' } as ThreadItem, true)).toBe(true);
  });

  it('shows the approval subject, safe impact, expiry, and action slot without raw governance data', () => {
    const approval = item('approval_request');
    const markup = renderToStaticMarkup(
      <ThreadItemRenderer item={approval} approvalActions={<button type="button">Allow once</button>} />,
    );

    expect(markup).toContain('Write file');
    expect(markup).toContain(new Date('2026-07-10T12:30:00Z').toLocaleString('en'));
    expect(markup).not.toContain('write_file');
    expect(markup).not.toContain('2026-07-10T12:30:00Z');
    expect(markup).toContain('Allow once');
    expect(markup).toContain('waiting_user');
    expect(markup).not.toContain('report.md');
    expect(markup).not.toContain('controlled_write');
    expect(markup).not.toContain('permission-7');
  });

  it('exposes selected evidence identifiers and typed detail in the inspector', () => {
    const approval = item('approval_request');
    const markup = renderToStaticMarkup(<ThreadItemInspector item={approval} onClose={() => undefined} />);

    expect(markup).toContain('data-testid="thread-item-inspector"');
    expect(markup).toContain('item-approval_request');
    expect(markup).toContain('permission-7');
    expect(markup).toContain('hive.thread_item.v1');
    expect(markup).toContain('transcript_event');
    expect(markup).toContain('aria-label=');
    expect(markup).not.toContain('<details open=""');
  });

  it('renders only user summary/action and never offers the technical inspector on user projection', () => {
    const approval = {
      ...item('approval_request'),
      audience: 'user',
      user_summary: '需要你的确认：Write final report',
      user_action: {
        kind: 'resolve_approval',
        token: 'permission-7',
        label: '确认后继续',
        impact: '可撤销或只读操作',
        details: [{ label: 'path', value: 'reports/final.md' }],
      },
      operator_details: null,
    } as ThreadItem;
    const markup = renderToStaticMarkup(
      <ThreadItemRenderer item={approval} onSelect={() => undefined} approvalActions={<button>Allow once</button>} />,
    );

    // B2: the surface sentence is localized and names the action in user
    // words; the tool id never appears and the details sit behind the
    // collapsed disclosure.
    expect(markup).toContain('This needs your approval: Write file.');
    expect(markup).toContain('reports/final.md');
    // R11f r2: approvals are cautious by default, including old write-file projections.
    expect(markup).toContain(uncertainImpact);
    expect(markup).not.toContain('可撤销或只读操作');
    expect(markup).toContain('Allow once');
    expect(markup).not.toContain('permission-7');
    expect(markup).not.toContain('controlled_write');
    expect(markup).not.toContain('write_file');
    expect(markup).not.toContain('data-testid="thread-item-technical-details"');
  });

  it('does not render an inspector payload for a user projection', () => {
    const userItem = { ...item('error'), audience: 'user', operator_details: null } as ThreadItem;
    const markup = renderToStaticMarkup(<ThreadItemInspector item={userItem} />);

    expect(markup).toContain('Technical details are available only in Operator View.');
    expect(markup).not.toContain('provider_timeout');
    expect(markup).not.toContain('item-error');
  });

  it.each([{}, { manual: true },
    { reason: 'prompt_too_long_retry', strategy: 'full_compress' },
    { reason: 'prompt_too_long_retry', strategy: 'round_group' },
  ])('hides compatibility compaction from members and keeps the operator card: %j', metadata => {
    const envelope = {
      schema: 'hive.session_event_compatibility' as const, schema_version: 1 as const,
      compatibility_status: 'needs_reconciliation' as const, reason: 'insufficient_legacy_scope',
      event_id: 'compact-event', sequence: 1, session_id: 'session-1',
      legacy_event_type: 'session_compact', legacy_item_kind: 'context_compaction',
      payload: { legacy_run_id: 'run-1', content: 'Private compaction summary',
        metadata: { item_type: 'context_compaction', original_message_count: 120, ...metadata } },
    };
    const memberItem = normalizeThreadItemPayload(compatibilityProjectionEvent(envelope))!;
    expect(memberItem.item_type).toBe('context_compaction');
    expect(memberItem.run_id).toBe('run-1');
    expect(memberItem.turn_id).toBeNull();
    expect(memberItem.user_summary).toBeTruthy();
    expect(shouldRenderThreadItemInConversation(memberItem, false)).toBe(false);
    const markup = renderToStaticMarkup(<>{shouldRenderThreadItemInConversation(memberItem, false)
      && <ThreadItemRenderer item={memberItem} />}</>);
    expect(markup).toBe('');

    const operatorItem = normalizeThreadItemPayload(compatibilityProjectionEvent({ ...envelope, audience: 'operator' }))!;
    expect(shouldRenderThreadItemInConversation(operatorItem, true)).toBe(true);
    const operatorMarkup = renderToStaticMarkup(<ThreadItemRenderer item={operatorItem} />);
    expect(operatorMarkup).toContain('thread-item-card thread-item-context_compaction');
    expect(operatorMarkup).toContain(operatorItem.user_summary);
    expect(operatorItem.metadata!.original_message_count).toBe(120);
  });

  it('keeps runtime mechanics in the status surface while preserving user actions in conversation', () => {
    const userItem = (itemType: ThreadItemType) => ({
      ...item(itemType),
      audience: 'user',
      operator_details: null,
    } as ThreadItem);

    expect(shouldRenderThreadItemInConversation(userItem('tool_call'), false)).toBe(false);
    expect(shouldRenderThreadItemInConversation(userItem('workflow_activity'), false)).toBe(false);
    expect(shouldRenderThreadItemInConversation(userItem('context_compaction'), false)).toBe(false);
    expect(shouldRenderThreadItemInConversation(userItem('event'), false)).toBe(false);
    expect(shouldRenderThreadItemInConversation(userItem('artifact'), false)).toBe(false);
    expect(shouldRenderThreadItemInConversation(userItem('approval_request'), false)).toBe(true);
    expect(shouldRenderThreadItemInConversation(userItem('warning'), false)).toBe(true);
    expect(shouldRenderThreadItemInConversation(userItem('error'), false)).toBe(true);
    expect(shouldRenderThreadItemInConversation(userItem('plan'), false)).toBe(true);
    expect(shouldRenderThreadItemInConversation(item('event'), true)).toBe(true);
  });

  it('shows the validity as a localized moment and only member-labeled argument keys in approval details', () => {
    const approval = {
      ...item('approval_request'),
      audience: 'user',
      user_action: {
        kind: 'resolve_approval',
        token: 'permission-7',
        label: '确认后继续',
        expires_at: '2026-08-01T09:05:00Z',
        impact: '可能修改内容',
        details: [
          { label: 'url', value: 'https://example.com/report' },
          { label: 'request_id', value: 'internal-req-9' },
        ],
      },
      operator_details: null,
    } as ThreadItem;
    const markup = renderToStaticMarkup(<ThreadItemRenderer item={approval} />);

    expect(markup).toContain(new Date('2026-08-01T09:05:00Z').toLocaleString('en'));
    expect(markup).not.toContain('2026-08-01T09:05:00Z');
    expect(markup).toContain('https://example.com/report');
    expect(markup).not.toContain('request_id');
    expect(markup).not.toContain('internal-req-9');
  });

  it('localizes the validity of a non-approval user action instead of the raw timestamp string', () => {
    const decision = {
      ...item('warning'),
      audience: 'user',
      user_action: {
        kind: 'review',
        label: '查看并处理',
        expires_at: '2026-08-01T09:05:00Z',
        impact: '可能修改内容',
        details: [{ label: 'file_name', value: 'summary.docx' }],
      },
      operator_details: null,
    } as ThreadItem;
    const markup = renderToStaticMarkup(<ThreadItemRenderer item={decision} />);

    expect(markup).toContain(new Date('2026-08-01T09:05:00Z').toLocaleString('en'));
    expect(markup).not.toContain('2026-08-01T09:05:00Z');
    expect(markup).toContain('summary.docx');
  });

  it('keeps member labels in the zh catalog for every key the approval details may show', () => {
    // Contract side of MEMBER_FIELD_LABELS: each allowed key must carry a
    // Chinese label, so a member never sees the raw argument key.
    const zh = zhCatalog.sessionWorkbench.threadItem.field as Record<string, string>;
    for (const key of ['command', 'cwd', 'name', 'first_task', 'recipient', 'subject', 'body',
      'path', 'filename', 'file_name', 'channel', 'target', 'query', 'url', 'title']) {
      expect(zh[key], `zh label for ${key}`).toMatch(/[\u4e00-\u9fff]/);
    }
  });
});
