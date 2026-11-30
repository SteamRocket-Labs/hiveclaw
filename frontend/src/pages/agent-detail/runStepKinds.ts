// How a run step is classified, shared by the process block (what the opened list draws) and the reducer (what the
// summary line counts), so the two read the same steps.
import type { RunStepPresentation, RunStepSnapshot } from './chatDisclosureReducer';

export function getRunStepPresentation(step: RunStepSnapshot): RunStepPresentation {
  if (step.presentation) return step.presentation;
  if (step.status === 'failed' || step.status === 'blocked' || step.status === 'cancelled') return 'surface';
  if (
    step.kind === 'reasoning'
    || step.kind === 'commentary'
    || step.kind === 'prose'
    || step.kind === 'compaction'
  ) return 'process';
  if (step.kind === 'tool' || step.kind === 'search' || step.kind === 'file') return 'tool_history';
  return 'surface';
}

/** The original tool id kept in the step's details (operators' evidence). */
export function toolNameOf(step: RunStepSnapshot): string | null {
  const details = step.details;
  if (!details || typeof details !== 'object' || Array.isArray(details)) return null;
  const toolName = (details as { toolName?: unknown; name?: unknown }).toolName
    || (details as { name?: unknown }).name;
  return typeof toolName === 'string' && toolName.trim() ? toolName : null;
}

/** The platform's own bookkeeping: looking up tools, loading skills or memory, reading the clock, noting
 * a finding in the work ledger. None of it is work done for the member, so it is never shown as a step
 * and never counted (v3 w4: "查看时间。已返回结果" and "处理请求。已返回结果" read as vague work). */
const INTERNAL_TOOL_NAMES = new Set([
  'load_skill',
  'tool_search',
  'discover_resources',
  'search_clawhub',
  'list_mcp_tools',
  'inspect_mcp_tool',
  'mcp_auth_status',
  'read_ledger',
  'get_goal',
  'get_current_time',
  'record_finding',
]);
const INTERNAL_TITLES = new Set(['Load skill', 'Loading tools']);

export function isInternalStep(step: RunStepSnapshot): boolean {
  const name = (toolNameOf(step) || '').toLowerCase();
  if (name) return INTERNAL_TOOL_NAMES.has(name);
  return step.kind === 'tool' && INTERNAL_TITLES.has(step.title);
}

export function isNarration(step: RunStepSnapshot): boolean {
  return step.kind === 'reasoning' || step.kind === 'commentary' || step.kind === 'prose';
}

/** A model's words between calls (not a runtime notice): shown on the live line, never as a finished step. */
export function isNarrationStep(step: RunStepSnapshot): boolean {
  return isNarration(step) && getRunStepPresentation(step) !== 'surface';
}


/** A step that sits between actions without being one: a colleague's own call, the platform's bookkeeping, or the
 * model's words between calls. It neither shows as a step nor splits a group of like actions. */
export function isBetweenActions(step: RunStepSnapshot): boolean {
  return getRunStepPresentation(step) === 'external' || isInternalStep(step) || isNarrationStep(step);
}
