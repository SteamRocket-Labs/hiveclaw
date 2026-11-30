/** B2: the approval card names the action in the member's words; tool ids
 * (snake_case) stay behind the card's collapsed details disclosure. */
export type ApprovalActionLabel = {
  /** i18n key for the action phrase. */
  key: string;
  /** English fallback for locales without the key yet. */
  fallback: string;
};

const WORKSPACE_READ_FLAGS: Record<string, RegExp> = {
  ls: /^-[1aAdFhlrt]+$/,
  wc: /^-[clmwL]+$/,
  grep: /^-[EFHhcilnsvwx]+$/,
  cat: /^-[benstuvAET]+$/,
};

/** Presentation only: recognize a small, literal workspace-read syntax.
 * Shell evaluation, other commands, and unknown paths keep the cautious copy;
 * this never decides whether a command is approved or allowed to execute. */
export function isSimpleWorkspaceRead(command: unknown): boolean {
  if (typeof command !== 'string' || !/^[\w./-]+(?:[ \t]+[\w./-]+)*$/.test(command.trim())) return false;
  const [executable, ...args] = command.trim().split(/[ \t]+/);
  const flags = Object.prototype.hasOwnProperty.call(WORKSPACE_READ_FLAGS, executable) ? WORKSPACE_READ_FLAGS[executable] : null;
  if (!flags) return false;
  let operands = 0;
  let optionsEnded = false;
  for (const arg of args) {
    if (!optionsEnded && arg === '--') { optionsEnded = true; continue; }
    if (!optionsEnded && arg.startsWith('-')) {
      if (!flags.test(arg)) return false;
      continue;
    }
    // Hidden paths include .env, shell history, .ssh and credential stores.
    if (arg.startsWith('/') || arg.split('/').some(part => part !== '.' && part.startsWith('.'))) return false;
    operands += 1;
  }
  return operands >= (executable === 'grep' ? 2 : executable === 'ls' ? 0 : 1);
}

// Exact tool names only: an exact name carries a known verb. File verbs reuse
// the existing toolTitle.* keys instead of duplicates (B2 r2).
const EXACT_TOOLS: Record<string, ApprovalActionLabel> = {
  create_employee_from_request: { key: 'sessionWorkbench.approvalAction.createEmployee', fallback: 'Create a digital employee' },
  run_command: { key: 'agent.chat.disclosure.toolTitle.runCommand', fallback: 'Run command' },
  start_hr_agent_handoff: { key: 'sessionWorkbench.approvalAction.createEmployee', fallback: 'Create a digital employee' },
  send_email: { key: 'sessionWorkbench.approvalAction.sendEmail', fallback: 'Send an email' },
  reply_email: { key: 'sessionWorkbench.approvalAction.replyEmail', fallback: 'Reply to an email' },
  send_feishu_message: { key: 'sessionWorkbench.approvalAction.sendMessage', fallback: 'Send a message' },
  send_web_message: { key: 'sessionWorkbench.approvalAction.sendMessage', fallback: 'Send a message' },
  send_channel_message: { key: 'sessionWorkbench.approvalAction.sendMessage', fallback: 'Send a message' },
  send_channel_file: { key: 'sessionWorkbench.approvalAction.sendFile', fallback: 'Send a file' },
  upload_image: { key: 'sessionWorkbench.approvalAction.sendFile', fallback: 'Send a file' },
  delegate_to_agent: { key: 'agent.chat.disclosure.toolTitle.delegationStep', fallback: 'Hand to another digital employee' },
  send_message_to_agent: { key: 'agent.chat.disclosure.toolTitle.delegationStep', fallback: 'Hand to another digital employee' },
  write_file: { key: 'agent.chat.disclosure.toolTitle.writeFile', fallback: 'Write file' },
  fs_write: { key: 'agent.chat.disclosure.toolTitle.writeFile', fallback: 'Write file' },
  edit_file: { key: 'agent.chat.disclosure.toolTitle.editFile', fallback: 'Edit file' },
  delete_file: { key: 'agent.chat.disclosure.toolTitle.deleteFile', fallback: 'Delete file' },
  browser_action: { key: 'sessionWorkbench.approvalAction.browser', fallback: 'Operate a web page' },
  browser_manage: { key: 'sessionWorkbench.approvalAction.browser', fallback: 'Operate a web page' },
  plaza_create_post: { key: 'sessionWorkbench.approvalAction.plazaPost', fallback: 'Publish a post' },
  plaza_add_comment: { key: 'sessionWorkbench.approvalAction.plazaComment', fallback: 'Comment on a post' },
  feishu_doc_create: { key: 'sessionWorkbench.approvalAction.feishuDocCreate', fallback: 'Create a Feishu document' },
  feishu_doc_delete: { key: 'sessionWorkbench.approvalAction.feishuDocDelete', fallback: 'Delete a Feishu document' },
  feishu_doc_share: { key: 'sessionWorkbench.approvalAction.feishuDocShare', fallback: 'Share a Feishu document' },
  feishu_base_record_delete: { key: 'sessionWorkbench.approvalAction.feishuBaseDelete', fallback: 'Delete a Feishu Base record' },
  feishu_calendar_delete: { key: 'sessionWorkbench.approvalAction.feishuCalendarDelete', fallback: 'Delete a Feishu calendar event' },
  feishu_approval_create: { key: 'sessionWorkbench.approvalAction.feishuApprovalCreate', fallback: 'Submit a Feishu approval' },
};

// Unmapped tools in a family never guess a verb: the neutral phrase names the
// surface, and the exact-name table above carries every known verb (B2 r2:
// a delete or share must never read as an edit).
const PREFIX_TOOLS: Array<[prefix: string, ApprovalActionLabel]> = [
  ['feishu_doc', { key: 'sessionWorkbench.approvalAction.feishuDoc', fallback: 'Use Feishu documents' }],
  ['feishu_sheet', { key: 'sessionWorkbench.approvalAction.feishuSheet', fallback: 'Use Feishu spreadsheets' }],
  ['feishu_base', { key: 'sessionWorkbench.approvalAction.feishuBase', fallback: 'Use Feishu Base' }],
  ['feishu_calendar', { key: 'sessionWorkbench.approvalAction.feishuCalendar', fallback: 'Use Feishu calendars' }],
  ['feishu_task', { key: 'sessionWorkbench.approvalAction.feishuTask', fallback: 'Use Feishu tasks' }],
  ['feishu_approval', { key: 'sessionWorkbench.approvalAction.feishuApproval', fallback: 'Handle Feishu approvals' }],
];

/** The known-action presentation for a tool id, or null when the tool name
 * alone says nothing safe (callers fall back to a generic phrase). */
export function approvalActionFor(toolName: string | null | undefined): ApprovalActionLabel | null {
  const name = String(toolName || '').trim();
  return (Object.prototype.hasOwnProperty.call(EXACT_TOOLS, name) ? EXACT_TOOLS[name] : null)
    ?? PREFIX_TOOLS.find(([prefix]) => name.startsWith(prefix))?.[1]
    ?? null;
}

export function approvalActionLabel(
  toolName: string | null | undefined,
  t: (key: string, fallback: string) => string,
): string {
  const known = approvalActionFor(toolName);
  if (known) return t(known.key, known.fallback);
  return t('sessionWorkbench.approvalAction.generic', 'An externally visible action');
}

// v3 w3: the three choices on the waiting card and the line on the decided record say the action, not a permission
// (发出 / 先别发, not 本次允许 / 拒绝). One lookup from tool name to wording serves both, so they never disagree.
// The tool is read by exact backend name; any other tool gets the neutral set. A delete is recognised by the request's
// own risk_class too, because a command that deletes is flagged by the backend, not by its name.
const DECISION_FAMILY_BY_TOOL: Record<string, string> = {
  plaza_create_post: 'plazaPost',
  plaza_add_comment: 'plazaComment',
  send_email: 'email',
  reply_email: 'email',
  send_feishu_message: 'message',
  send_web_message: 'message',
  send_channel_message: 'message',
  write_file: 'writeFile',
  fs_write: 'writeFile',
  edit_file: 'writeFile',
  run_command: 'runCommand',
  delete_file: 'delete',
  feishu_doc_delete: 'delete',
  feishu_base_record_delete: 'delete',
  feishu_calendar_delete: 'delete',
};

// English fallbacks, in the order: allow, allowSession, deny, done, notDone. The keys are
// v3Cards.approval.words.<family>.<field>. allowSession says "the same <thing>": the backend's session grant matches the
// exact tool and the exact input (governance.py _has_exact_session_grant), so it must not read as a standing rule.
// A delete is once only (the backend refuses a conversation-wide grant for a destructive tool), so the card never shows
// allowSession for it (onceOnly below) and its slot only repeats allow to keep the table whole.
const DECISION_WORDS_EN: Record<string, [string, string, string, string, string]> = {
  plazaPost: ['Post it', 'Post it; this conversation will not ask again about this same post', 'Hold off', 'Approved posting', 'Not posted'],
  plazaComment: ['Post the comment', 'Post it; this conversation will not ask again about this same comment', 'Hold off', 'Approved posting', 'Not posted'],
  email: ['Send the email', 'Send it; this conversation will not ask again about this same email', 'Hold off', 'Approved sending', 'Not sent'],
  message: ['Send the message', 'Send it; this conversation will not ask again about this same message', 'Hold off', 'Approved sending', 'Not sent'],
  writeFile: ['Change the file', 'Change it; this conversation will not ask again about this same change', 'Hold off', 'Approved change', 'Not changed'],
  runCommand: ['Run it', 'Run it; this conversation will not ask again about this same command', 'Hold off', 'Approved running', 'Not run'],
  delete: ['Delete', 'Delete', 'Hold off', 'Approved deletion', 'Not deleted'],
  neutral: ['Approve this step', 'Approve; this conversation will not ask again about this same step', 'Hold off', 'Step approved', 'Not done'],
};
const DECISION_FIELDS = ['allow', 'allowSession', 'deny', 'done', 'notDone'] as const;

export type ApprovalDecisionWords = Record<(typeof DECISION_FIELDS)[number], string> & { onceOnly: boolean };

export function approvalDecisionWords(
  request: { tool_name?: unknown; risk_class?: unknown } | null | undefined,
  t: (key: string, fallback: string) => string,
): ApprovalDecisionWords {
  const tool = typeof request?.tool_name === 'string' ? request.tool_name.trim() : '';
  const family = request?.risk_class === 'destructive_delete' ? 'delete'
    : (Object.prototype.hasOwnProperty.call(DECISION_FAMILY_BY_TOOL, tool) ? DECISION_FAMILY_BY_TOOL[tool] : 'neutral');
  return {
    ...Object.fromEntries(DECISION_FIELDS.map((field, index) => [
      field, t(`v3Cards.approval.words.${family}.${field}`, DECISION_WORDS_EN[family][index]),
    ])),
    onceOnly: family === 'delete',
  } as ApprovalDecisionWords;
}
