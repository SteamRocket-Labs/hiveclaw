/**
 * Extra /api mocks for the shell slice (e2e/v3/shell.visual.spec.ts). Call them AFTER mockMemberApp():
 * Playwright tries the most recently registered route first, so these answer their URLs and
 * everything else falls through to the shared mock.
 */

import type { Page } from '@playwright/test';
import { COLLEAGUES, SESSION_ID, TENANT_ID, USER_ID } from './mockApi';

const assistant = COLLEAGUES[0];

/** The same row shape mockApi gives the assistant; kept here so the shared file stays untouched. */
function assistantRow() {
  return {
    tenant_id: TENANT_ID,
    id: assistant.id,
    name: assistant.name,
    role_description: assistant.role,
    role_revision: 'a'.repeat(64),
    bio: '',
    status: 'idle',
    creator_id: USER_ID,
    owner_user_id: USER_ID,
    deactivated_at: null,
    is_expired: false,
    access_level: 'manage',
    is_owner: true,
    action_capabilities: {
      can_use: true,
      can_manage: true,
      can_manage_schedule: true,
      can_manage_channel: true,
      can_manage_permissions: false,
      can_transfer_ownership: false,
    },
    primary_model_id: 'model-claude',
    tokens_used_today: 0,
    tokens_used_month: 0,
    max_tokens_per_day: 500000,
    max_tokens_per_month: 10000000,
    heartbeat_enabled: false,
    heartbeat_interval_minutes: 240,
    heartbeat_active_hours: '09:00-18:00',
    timezone: 'Asia/Shanghai',
    execution_mode: 'standard',
    agent_type: 'native',
    created_at: '2026-11-29T08:00:00Z',
    last_active_at: '2026-11-29T09:00:00Z',
  };
}

/** A member with a single colleague: no sidebar (design: "只有一位同事时不显示"). */
export async function soloColleague(page: Page): Promise<void> {
  await page.route(/\/api\/agents\/?(\?.*)?$/, (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    return route.fulfill({ json: [assistantRow()] });
  });
}

/** v3 w2: a member with `count` colleagues (the first four are the shared ones), for the list-scroll and library checks. */
export function manyColleaguesRows(count: number) {
  const base = COLLEAGUES.map((c) => ({ ...assistantRow(), id: c.id, name: c.name, role_description: c.role }));
  const extra = Array.from({ length: Math.max(0, count - base.length) }, (_, i) => {
    const n = base.length + i + 1;
    return {
      ...assistantRow(),
      id: `7e57a9e7-0000-4000-8000-${String(100 + n).padStart(12, '0')}`,
      name: `同事${String(n).padStart(2, '0')}`,
      role_description: '负责一类固定的日常事务',
    };
  });
  return [...base, ...extra].slice(0, count);
}

export async function manyColleagues(page: Page, count: number): Promise<void> {
  const rows = manyColleaguesRows(count);
  await page.route(/\/api\/agents\/?(\?.*)?$/, (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    return route.fulfill({ json: rows });
  });
}

/** The conversation has no messages yet: the colleague says hello (hello-s1). */
export async function emptyConversation(page: Page): Promise<void> {
  const row = {
    id: SESSION_ID,
    title: '',
    agent_id: assistant.id,
    source_channel: 'web',
    created_at: '2026-11-29T09:00:00Z',
    updated_at: '2026-11-29T09:00:00Z',
    last_message_at: null,
    message_count: 0,
  };
  await page.route(/\/api\/agents\/[^/]+\/sessions\/[^/]+\/transcript(\?.*)?$/, (route) => route.fulfill({ json: [] }));
  // The session itself must exist, or the page shows a read-only conversation.
  await page.route(/\/api\/agents\/[^/]+\/sessions(\?.*)?$/, (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    return route.fulfill({ json: [row] });
  });
  await page.route(/\/api\/agents\/sessions\/sidebar(\?.*)?$/, (route) => route.fulfill({ json: [] }));
}

/** 在办 2 · 等你 1: three colleagues with a running or waiting latest conversation (inflight-s1). */
export async function inflightWork(page: Page): Promise<void> {
  const at = (minutesAgo: number) => new Date(Date.parse('2026-11-29T09:00:00Z') - minutesAgo * 60_000).toISOString();
  await page.route(/\/api\/agents\/sessions\/sidebar(\?.*)?$/, (route) => route.fulfill({
    json: [
      { agent_id: COLLEAGUES[0].id, session_id: SESSION_ID, last_message_at: at(2), preview: '发到公司广场前确认', state: 'waiting' },
      { agent_id: COLLEAGUES[1].id, session_id: '8e57a9e7-0000-4000-8000-000000000031', last_message_at: at(3), preview: '写本周销售周报', state: 'running' },
      { agent_id: COLLEAGUES[2].id, session_id: '8e57a9e7-0000-4000-8000-000000000032', last_message_at: at(1), preview: '复核合同付款条款', state: 'running' },
      { agent_id: COLLEAGUES[3].id, session_id: '8e57a9e7-0000-4000-8000-000000000033', last_message_at: at(60 * 26), preview: '昨天的行业新闻已经挑好了', state: null },
    ],
  }));
}
