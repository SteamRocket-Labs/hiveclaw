import React from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  IconAlertTriangle,
  IconBan,
  IconCheck,
  IconBraces,
  IconChevronRight,
  IconClock,
  IconHandStop,
  IconLoader2,
} from '@tabler/icons-react';

import type { ThreadItem, ThreadItemStatus, ThreadItemType } from '../../api/domains/threadItems.generated';
import { runtimeFailurePresentation, storedFailureSentenceForMember, type RuntimeFailurePresentation } from './runtimeFailurePresentation';
import { approvalActionLabel, approvalDecisionWords, isSimpleWorkspaceRead } from './approvalActionPresentation';
import './ThreadItemWorkbench.css';
import { formatClock, ReceiptFold } from '../agent-detail/ReceiptFold';
import { assistantNameForDisplay } from '../assistant/assistantScope';
import { useAuthStore } from '../../stores';

type Detail = { label: string; value: React.ReactNode };

/** Tools whose plain summary rows come from the live arguments. Each entry
 * maps the argument keys the member must see; the keys are the tool's real
 * input_schema names (X1-r3 ruling 4); UNTRUNCATED keeps the full text on
 * the card (the fold always shows the complete arguments). */
const APPROVAL_ARGUMENT_SUMMARIES: Record<string, Array<[string, string | string[]]>> = {
  run_command: [['command', 'command'], ['cwd', ['cwd', 'workspace-dir']]],
  create_employee_from_request: [['name', 'name'], ['first_task', 'first_task']],
  send_email: [['recipient', 'to'], ['subject', 'subject'], ['body', 'body'], ['cc', 'cc'], ['attachments', 'attachments']],
  reply_email: [['recipient', 'to'], ['subject', 'subject'], ['body', 'body'], ['cc', 'cc'], ['attachments', 'attachments']],
  plaza_create_post: [['content', 'content']],
  plaza_add_comment: [['content', 'content']],
  execute_code: [['code', 'code']],
  run_skill_tool: [['name', 'skill'], ['path', 'script'], ['arguments', 'args']],
  delegate_to_agent: [['agent', 'agent_name'], ['message', 'message']],
  send_message_to_agent: [['agent', 'agent_name'], ['message', 'message']],
  send_channel_message: [['message', 'message']],
  send_feishu_message: [['recipient', ['member_name', 'user_id', 'open_id']], ['message', 'message']],
  send_web_message: [['recipient', 'username'], ['message', 'message']],
  write_file: [['path', 'path']],
  fs_write: [['path', 'path']],
  edit_file: [['path', 'path']],
  delete_file: [['path', 'path']],
};
/** Argument keys whose text is never cut on the card (X1-r2 ruling 1). */
const UNTRUNCATED_APPROVAL_FIELDS = new Set(['body', 'content']);

// Argument keys that carry a member label (sessionWorkbench.threadItem.field.*).
// Rows outside this set are internal machinery and stay off the member card;
// their values remain available to operators through the technical inspector.
const MEMBER_FIELD_LABELS = new Set([
  'command', 'cwd', 'name', 'first_task', 'recipient', 'subject', 'body',
  'path', 'filename', 'file_name', 'channel', 'target', 'query', 'url', 'title',
]);

function memberDetails(details: { label?: unknown; value?: unknown }[]): Detail[] {
  return details.flatMap((detail) => {
    const label = typeof detail.label === 'string' ? detail.label : '';
    const value = typeof detail.value === 'string' ? detail.value : '';
    return label && value && MEMBER_FIELD_LABELS.has(label) ? [{ label, value }] : [];
  });
}

const TITLES: Record<ThreadItemType, string> = {
  user_message: 'User message',
  agent_message: 'Agent message',
  reasoning: 'Reasoning',
  tool_call: 'Tool call',
  tool_result: 'Tool result',
  approval_request: 'Approval required',
  approval_decision: 'Approval decision',
  plan: 'Plan',
  workflow_activity: 'Workflow',
  subagent_activity: 'Sub-agent',
  agent_team_activity: 'Agent Team',
  peer_a2a_activity: 'A2A digital employee',
  context_compaction: 'Context compaction',
  artifact: 'Artifact',
  boundary: 'Run boundary',
  warning: 'Runtime warning',
  error: 'Runtime error',
  event: 'Runtime event',
};

function assertNever(value: never): never {
  throw new Error(`Unhandled ThreadItem renderer variant: ${String(value)}`);
}

function statusIcon(status: ThreadItemStatus, itemType: ThreadItemType): React.ReactNode {
  if (status === 'running') return <IconLoader2 className="thread-item-spinner" size={14} aria-hidden="true" />;
  // v3-cards: a request that waits for the member's decision shows a hand (design .ask), other waits a clock.
  if (status === 'waiting_user') return itemType === 'approval_request' ? <IconHandStop size={14} aria-hidden="true" /> : <IconClock size={14} aria-hidden="true" />;
  if (status === 'failed' || itemType === 'warning') return <IconAlertTriangle size={14} aria-hidden="true" />;
  if (status === 'cancelled') return <IconBan size={14} aria-hidden="true" />;
  return <IconCheck size={14} aria-hidden="true" />;
}

function detailsFor(item: ThreadItem, t: (key: string, fallback: string) => string, language: string, approvalArguments: unknown): Detail[] {
  const userAction = item.user_action;
  const expiry = (value: string) => {
    const date = new Date(value);
    const plain = date.toLocaleString(language);
    if (Number.isNaN(date.getTime())) return plain;
    const zone = new Intl.DateTimeFormat(language, { timeZoneName: 'long' }).formatToParts(date)
      .find(part => part.type === 'timeZoneName')?.value;
    return zone ? `${plain}${language.startsWith('zh') ? `（${zone}）` : ` (${zone})`}` : plain;
  };
  if (item.item_type === 'approval_request') {
    const data = item.item_data;
    const expires = userAction?.expires_at || data.expires_at;
    const args = approvalArguments && typeof approvalArguments === 'object' && !Array.isArray(approvalArguments)
      ? approvalArguments as Record<string, unknown> : null;
    const summaryMap = APPROVAL_ARGUMENT_SUMMARIES[data.tool_name || ''];
    const proposalDetails: Detail[] = [];
    if (args && summaryMap) {
      for (const [label, argKey] of summaryMap) {
        // A list reads the first present key (X1-r3 ruling 10): the Feishu
        // recipient prefers member_name, then user_id, then open_id, and the
        // working directory shows args.cwd with the workspace as fallback.
        const keys = Array.isArray(argKey) ? argKey : [argKey];
        const raw = keys.map((key) => (key === 'workspace-dir' ? 'workspace/' : args[key]))
          .find((value) => value !== undefined && value !== null && value !== '');
        const text = Array.isArray(raw) ? raw.map(String).join(', ') : raw;
        if (typeof text !== 'string' || !text) continue;
        proposalDetails.push({
          label,
          value: !UNTRUNCATED_APPROVAL_FIELDS.has(label) && text.length > 240
            ? `${text.slice(0, 240)}…`
            : text,
        });
      }
    }
    // The calm sentence only replaces the caution for an internally scoped
    // plaza post whose every non-empty argument is on the card; sends,
    // writes, deletes and creation stay cautious — their effect is outward
    // or mutating, exactly what the caution names (X1-r3 ruling 9).
    const caution = data.destructive
      ? t('sessionWorkbench.threadItem.value.destructive', 'Irreversible action')
      : data.tool_name === 'run_command' && isSimpleWorkspaceRead((args || data.arguments)?.command)
        ? t('sessionWorkbench.threadItem.value.reversible', 'Reversible or read-only')
        : data.tool_name === 'plaza_create_post' && Boolean(args)
          && Object.entries(args as Record<string, unknown>)
            .every(([key, value]) => key === 'content' || value === undefined || value === null || value === '')
          ? t('sessionWorkbench.threadItem.value.approvalProceeds', 'It runs only after you approve; the outcome returns to this conversation.')
          : t('sessionWorkbench.threadItem.value.approvalUncertain', 'This step may change content, read sensitive information or affect areas outside the workspace; review exactly what will run before approving.');
    // The action already leads the member sentence; a repeated 工具 row adds
    // internal vocabulary without new information (X1 run 14/15).
    return [
      { label: 'expires', value: expires ? expiry(expires) : null },
      { label: 'impact', value: data.tool_name === 'create_employee_from_request'
        ? `${caution} · ${t('sessionWorkbench.threadItem.value.employeePermanent', 'The employee can be deactivated, but cannot be deleted.')}`
        : caution },
      ...proposalDetails,
      ...memberDetails(userAction?.details || []).filter(
        (detail) => !proposalDetails.some((proposal) => proposal.label === detail.label),
      ),
    ];
  }
  if (userAction) {
    return [
      { label: 'impact', value: userAction.impact },
      { label: 'expires', value: userAction.expires_at
        ? expiry(userAction.expires_at) : null },
      ...memberDetails(userAction.details || []),
    ];
  }
  const localizeAgent = (value: string | null | undefined): string | null | undefined =>
    typeof value === 'string' && value ? assistantNameForDisplay(value, t('assistant.title', 'My Assistant')) : value;
  switch (item.item_type) {
    case 'user_message':
    case 'agent_message':
      return [
        { label: 'sender', value: item.item_type === 'agent_message' ? localizeAgent(item.item_data.sender_name) : item.item_data.sender_name },
        { label: 'file', value: item.item_data.file_name },
      ];
    case 'reasoning':
      return [];
    case 'tool_call':
      return [{ label: 'tool', value: item.item_data.tool_name }];
    case 'tool_result':
      return [
        { label: 'tool', value: item.item_data.tool_name },
        { label: 'result', value: item.item_data.success ? t('sessionWorkbench.threadItem.value.success', 'success') : t('sessionWorkbench.threadItem.value.failure', 'failure') },
      ];
    case 'approval_decision':
      return [{ label: 'action', value: item.item_data.action === 'allow_once' ? t('agent.chat.permission.allowOnce', 'Allow once')
        : item.item_data.action === 'allow_session' ? t('agent.chat.permission.allowSession', 'Allow for this session')
          : item.item_data.action === 'deny' ? t('agent.chat.permission.deny', 'Deny') : item.item_data.action }];
    case 'plan':
      return [{ label: 'phase', value: item.item_data.phase }];
    case 'workflow_activity':
      return [{ label: 'label', value: item.item_data.label }];
    case 'subagent_activity':
      return [{ label: 'sub-agent', value: localizeAgent(item.item_data.target_agent_name) }];
    case 'agent_team_activity':
      return [{ label: 'team member', value: localizeAgent(item.item_data.member_name || item.item_data.target_agent_name) }];
    case 'peer_a2a_activity':
      return [
        { label: 'digital employee', value: localizeAgent(item.item_data.target_agent_name) },
        { label: 'session', value: item.item_data.read_only ? 'read-only' : null },
      ];
    case 'context_compaction':
      return [];
    case 'artifact':
      return [
        { label: 'path', value: item.item_data.path },
        { label: 'action', value: item.item_data.action },
      ];
    case 'boundary':
      return [
        { label: 'phase', value: item.item_data.phase },
        { label: 'reason', value: item.item_data.reason },
      ];
    case 'warning':
    case 'error':
      // Retryability is not a member-facing label pair: the retry action
      // itself (when retry is possible) is composed by the chat surface (B2 r2).
      return [];
    case 'event':
      return [];
    default:
      return assertNever(item);
  }
}

function shouldCollapse(item: ThreadItem): boolean {
  return [
    'tool_call',
    'tool_result',
    'workflow_activity',
    'subagent_activity',
    'agent_team_activity',
    'peer_a2a_activity',
    'reasoning',
    // The approval card speaks in user words on the surface; the exact tool
    // name, expiry and impact stay one disclosure away for operators (B2).
    'approval_request',
  ].includes(item.item_type);
}

function translateRuntimeFailure(t: TFunction, presentation: RuntimeFailurePresentation): string {
  switch (presentation.kind) {
    case 'persistence_error':
      return t('sessionWorkbench.threadItem.failure.persistenceError', presentation.fallback);
    case 'delivery_unknown':
      return t('sessionWorkbench.threadItem.failure.deliveryUnknown', presentation.fallback);
    case 'auth_or_permission':
      return t('sessionWorkbench.threadItem.failure.authOrPermission', presentation.fallback);
    case 'model_missing':
      return t('sessionWorkbench.threadItem.failure.modelMissing', presentation.fallback);
    case 'quota_exhausted':
      return t('sessionWorkbench.threadItem.failure.quotaExhausted', presentation.fallback);
    case 'rate_limited':
      return t('sessionWorkbench.threadItem.failure.rateLimited', presentation.fallback);
    case 'retryable':
      return t('sessionWorkbench.threadItem.failure.retryable', presentation.fallback);
    case 'unavailable':
      return t('sessionWorkbench.threadItem.failure.unavailable', presentation.fallback);
    case 'timeout':
      // R18a round 2: a transient stream timeout, not a configuration problem.
      return t('sessionWorkbench.threadItem.failure.timeout', presentation.fallback);
    case 'empty_search':
      // R18a round 2: the loop guard's plain nothing-found answer.
      return t('sessionWorkbench.threadItem.failure.emptySearch', presentation.fallback);
    case 'empty_search_summary_failed':
      return t('sessionWorkbench.threadItem.failure.emptySearchSummaryFailed', presentation.fallback);
    case 'refused_result':
      return t('sessionWorkbench.threadItem.failure.refusedResult', presentation.fallback);
    case 'terminal_task_read':
      return t('sessionWorkbench.threadItem.failure.terminalTaskRead', presentation.fallback);
    case 'running_task_read':
      return t('sessionWorkbench.threadItem.failure.runningTaskRead', presentation.fallback);
    default:
      throw new Error(`Unhandled runtime failure presentation: ${String(presentation.kind)}`);
  }
}

export interface ThreadItemRendererProps {
  item: ThreadItem;
  selected?: boolean;
  onSelect?: (item: ThreadItem) => void;
  approvalActions?: React.ReactNode;
  /** The full permission-request arguments. The approver must be able to
   * read the whole proposal (recipients, subject, body) before deciding:
   * they render inside the card's single 详情 disclosure (B2 r3), with the
   * same requester access rule the resolve actions use. */
  approvalArguments?: unknown;
  actions?: React.ReactNode;
}

/**
 * One Chinese (locale) sentence naming the action in the member's words,
 * quoting the target (for example a digital employee's name) when the item's
 * safe argument details carry it. Raw tool ids and raw JSON never surface.
 */
function approvalSentence(item: ThreadItem, t: TFunction): string {
  const data = item.item_data as { tool_display_name?: string | null; tool_name?: string | null };
  const action = approvalActionLabel(data.tool_display_name || data.tool_name, t);
  const target = (item.user_action?.details || []).find(
    (detail) => typeof detail?.value === 'string'
      && ['name', 'title', 'recipient', 'target'].includes(String(detail?.label || '')),
  );
  return target
    ? t('sessionWorkbench.threadItem.permissionNeededWithTarget', 'This needs your approval: {{tool}} “{{name}}”.', { tool: action, name: target.value })
    : t('sessionWorkbench.threadItem.permissionNeeded', 'This needs your approval: {{tool}}.', { tool: action });
}

const USER_CONVERSATION_ITEM_TYPES = new Set<ThreadItemType>(['approval_request', 'warning', 'error', 'plan']);
const NON_BLOCKING_STATUS_EVENTS = new Set(['memory_context_degraded']);

export function shouldRenderThreadItemInConversation(item: ThreadItem, operatorView: boolean): boolean {
  if (!operatorView && item.item_type === 'approval_request'
    && (item.metadata?.approval_id || (item.event_type === 'permission_request'
      && !item.metadata?.permission_request_id && !item.user_action?.token))) return false;
  if (!operatorView && item.metadata?.runtime_action_from_result_integration === true
    && item.metadata?.notification_source === 'approval') return false;
  if (operatorView && item.audience === 'operator') return true;
  if (item.audience === 'operator') return false;
  if (NON_BLOCKING_STATUS_EVENTS.has(item.event_type)) return false;
  // The platform does not interpose source-access cards in the conversation
  // (product definition P3): when the model truly cannot answer within its
  // authorized evidence, it says so itself. Operators still see the raw item.
  if (item.event_type === 'source_access_notice') return false;
  // Run-phase boundary changes are internal state, not timeline cards: the
  // approval card and the run status already own what the member sees (B2 r2).
  if (item.item_type === 'boundary') return false;
  if (item.item_type === 'approval_decision' && item.event_type === 'permission_resolved') return true;
  if (USER_CONVERSATION_ITEM_TYPES.has(item.item_type)) return true;
  return Boolean(item.user_action && item.user_action.kind !== 'open_artifact');
}

export function ThreadItemRenderer({
  item,
  selected = false,
  onSelect,
  approvalActions,
  approvalArguments,
  actions,
}: ThreadItemRendererProps) {
  const { t, i18n } = useTranslation();
  const viewerId = useAuthStore((state) => state.user?.id);
  const [showArguments, setShowArguments] = React.useState(false);
  const sourceNotice = item.event_type === 'source_access_notice';
  const details = sourceNotice ? [] : detailsFor(item, t, i18n.language, approvalArguments).filter((detail) => detail.value !== null && detail.value !== undefined && detail.value !== '');
  // v3: a runtime failure reads "didn't finish", not "runtime error" (design .fail).
  const title = sourceNotice ? t('agent.chat.sourceAccess', 'Source access')
    : item.item_type === 'error' && item.event_type === 'runtime_failure' ? t('v3Cards.failure.title', 'This did not finish')
    : t(`sessionWorkbench.threadItem.type.${item.item_type}`, TITLES[item.item_type]);
  const status = sourceNotice ? t('agent.chat.sourceUnavailable', 'Unavailable')
    : t(`sessionWorkbench.threadItem.status.${item.item_status}`, item.item_status);
  const runtimeFailure = item.item_type === 'error' && (item.event_type === 'runtime_failure' || item.item_data.code === 'repeated_empty_search')
    ? runtimeFailurePresentation(item.item_data.code, item.item_data.retryable === true, item.metadata?.delivery_state, item.item_data.reason, item.content)
    : null;
  const visibleContent = sourceNotice
    ? t('agent.chat.groupSourcesUnavailable', 'Some source content is unavailable to you. Request access or refresh this conversation.')
    : runtimeFailure
    ? translateRuntimeFailure(t, runtimeFailure)
    : item.metadata?.runtime_action_from_result_integration === true && item.event_type === 'runtime_action_blocked'
    ? item.metadata?.notification_source === 'approval' && item.metadata?.status === 'blocked'
      ? t('approvalExecution.declined', 'Approval declined')
      : t('approvalExecution.needs_reconciliation', 'Needs admin attention')
    : item.metadata?.runtime_action_from_result_integration === true && item.event_type === 'runtime_action_failed'
    ? t('approvalExecution.failed', 'Failed')
    // A request-less member permission keeps the backend's projected sentence.
    : item.item_type === 'approval_request'
      && (item.audience === 'operator' || item.item_data.permission_request_id !== 'unknown')
    ? approvalSentence(item, t)
    : item.item_type === 'error' ? storedFailureSentenceForMember(item.user_summary || item.content, t)
    : item.user_summary || item.content;
  // The fold is the card's only complete view of the arguments; every tool
  // that can ask for approval keeps it (X1-r2 ruling 1).
  const argumentsBody = item.item_type === 'approval_request' && approvalArguments != null && (
    <>
      <button type="button" className="btn btn-secondary" aria-expanded={showArguments} onClick={() => setShowArguments(!showArguments)}>
        <IconChevronRight size={13} aria-hidden="true" style={{ transform: showArguments ? 'rotate(90deg)' : undefined }} />
        {t('agent.chat.permission.fullArguments', 'See exactly what will run')}
      </button>
      {showArguments && <pre
        className="thread-item-arguments"
        aria-label={t('agent.chat.permission.actionDetails', 'Action details')}
        style={{ maxHeight: '240px', overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
      >{JSON.stringify(approvalArguments, null, 2)}</pre>}
    </>
  );
  // What goes out, quoted on the waiting card itself (design .ask-preview): the approval's own `content` row, the text of a
  // plaza post or comment, the same row the fold lists, never chat text. An email's or a message's recipients and text stay
  // behind the fold (B2 r3). A glance, not the full text: blank lines go, or the clamp can end on an empty line with only its ellipsis.
  const quoted = item.item_type === 'approval_request' ? details.find((detail) => detail.label === 'content')?.value : undefined;
  const preview = typeof quoted === 'string' ? quoted.trim().replace(/\n\s*\n+/g, '\n') : '';
  const detailBody = details.length > 0 && (
    <dl className="thread-item-details">
      {details.map((detail) => (
        <React.Fragment key={detail.label}>
          <dt>{t(`sessionWorkbench.threadItem.field.${detail.label}`, detail.label)}</dt>
          <dd>{detail.value}</dd>
        </React.Fragment>
      ))}
    </dl>
  );

  if (item.item_type === 'approval_decision' && (item.event_type === 'permission_resolved' || item.event_type === 'session_permission_expired')) {
    // A settled permission decision collapses to one plain line (product
    // definition P3) instead of a full decision card. v3: the line is a
    // past-tense receipt that opens to what was decided and when.
    const action = item.item_data.action;
    const clock = formatClock(item.created_at, i18n.language);
    // The backend clears approver_id in the member's view, so "you" is only written when it is known to be the viewer.
    const byYou = Boolean(item.item_data.approver_id && viewerId && item.item_data.approver_id === viewerId);
    // v3 w3 (r2): the decision event is written before the tool executes (session_tool_runtime.py:1683-1705), so an
    // approved record states what the member decided (已同意发出 / 已同意运行), never a tool outcome it cannot know.
    // A refused record states that the action was not taken (没有发 · 你选了先别发). An expired/cancelled request with
    // no decision reads 没有处理 · 已过期 with its time (never 批准于). An item without tool metadata reads neutral.
    const words = approvalDecisionWords({ tool_name: item.metadata?.tool_name, risk_class: item.metadata?.risk_class }, t);
    const approved = action === 'allow_once' || action === 'allow_session';
    const denied = action === 'deny';
    const expired = !approved && !denied;
    const label = approved ? words.done
      : denied
        ? (byYou
          ? `${words.notDone} · ${t('v3Cards.approval.youChose', 'you chose {{choice}}', { choice: words.deny })}`
          : words.notDone)
        : t('v3Cards.approval.expired', 'Not handled · expired');
    // v3 w3 (r3): when the label already states the decision (approved, refused by you, or expired), the time part is
    // only the clock so the decision is never said twice. Only a refusal whose label does not say who refused keeps 拒绝于.
    const when = clock
      ? (denied && !byYou
        ? t('v3Cards.approval.declinedAt', 'Declined at {{time}}', { time: clock })
        : clock)
      : '';
    const scope = action === 'allow_session'
      // v3 w3: the backend's session grant matches the exact tool and input (governance.py _has_exact_session_grant), so
      // "the same kind of step" claimed more than the system does.
      ? t('v3Cards.approval.scopeSession', 'Allowed for this conversation; this same step will not ask again.')
      : action === 'allow_once'
        ? t('v3Cards.approval.scopeOnce', 'Allowed once; the next one asks again.')
        : expired
          ? t('v3Cards.approval.scopeExpired', 'No decision came in time. Nothing was changed.')
          : t('v3Cards.approval.scopeDeny', 'Not done. Nothing was changed.');
    const reason = typeof item.item_data.decision_reason === 'string' ? item.item_data.decision_reason.trim() : '';
    return <ReceiptFold tone={approved ? 'ok' : 'no'} label={label} time={when}>
      <p>{scope}</p>
      {reason && <p>{reason}</p>}
    </ReceiptFold>;
  }

  if (runtimeFailure?.kind === 'running_task_read') {
    return <p role="status" className="thread-item-content">{visibleContent}</p>;
  }

  return (
    <article
      className={`thread-item-card thread-item-${item.item_type}${selected ? ' is-selected' : ''}`}
      data-thread-item-type={item.item_type}
      data-thread-item-status={item.item_status}
      data-selected={selected || undefined}
      aria-label={`${title}: ${status}`}
      aria-current={selected ? 'true' : undefined}
    >
      <header className="thread-item-header">
        <span className="thread-item-status-icon" data-status={item.item_status}>{statusIcon(item.item_status, item.item_type)}</span>
        <strong>{title}</strong>
        <span className="thread-item-status-text">{status}</span>
        {item.audience === 'operator' ? <span className="thread-item-sequence">#{item.sequence}</span> : null}
        {onSelect && item.audience === 'operator' && item.operator_details ? (
          <button
            type="button"
            data-testid="thread-item-technical-details"
            className="thread-item-technical-details"
            aria-label={t('sessionWorkbench.threadItem.inspectTechnicalDetails', 'Inspect technical details')}
            aria-pressed={selected}
            onClick={() => onSelect(item)}
          >
            <IconBraces size={13} aria-hidden="true" />
          </button>
        ) : null}
      </header>
      {visibleContent && <div className="thread-item-content">{visibleContent}</div>}
      {approvalActions && preview && <blockquote className="thread-item-preview" data-testid="approval-preview">
        <p className="thread-item-preview-text">{preview}</p>
      </blockquote>}
      {(detailBody || argumentsBody) && (shouldCollapse(item) ? (
        <details className="thread-item-disclosure">
          <summary>
            <IconChevronRight size={13} aria-hidden="true" />
            {t('sessionWorkbench.threadItem.details', 'Details')}
          </summary>
          {detailBody}
          {argumentsBody}
        </details>
      ) : (
        <>
          {detailBody}
          {argumentsBody}
        </>
      ))}
      {item.item_type === 'approval_request' && approvalActions && (
        <div className="thread-item-actions" aria-label={t('sessionWorkbench.threadItem.approvalActions', 'Approval actions')}>
          {approvalActions}
        </div>
      )}
      {actions && <div className="thread-item-actions">{actions}</div>}
    </article>
  );
}
