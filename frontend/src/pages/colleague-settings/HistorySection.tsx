import { lazy, Suspense, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { activityApi } from '../../api/domains/activity';
import { autonomyApi } from '../../api/domains/autonomy';
import { chatApi } from '../../api/domains/chat';
import { taskApi } from '../../api/domains/tasks';
import { triggerApi } from '../../api/domains/triggers';
import { useAuthStore } from '../../stores';
import type { Agent, Task } from '../../types';
import ScheduledWork from '../ScheduledWork';
import { SettingsIcon } from '../my-settings/settingsIcons';

const AgentBusinessTasksSection = lazy(() => import('../agent-detail/AgentBusinessTasksSection'));
const AgentActivityLogSection = lazy(() => import('../agent-detail/AgentActivityLogSection'));

// Compact count in the reader's language: 万 / 亿 in Chinese, K / M in English (never K/M inside Chinese text).
function formatTokens(n: number, locale: string): string {
  return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(n || 0);
}

function formatShortDate(value?: string | null): string {
  if (!value) return '';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '';
  const month = String(parsed.getMonth() + 1).padStart(2, '0');
  const day = String(parsed.getDate()).padStart(2, '0');
  return `${month}-${day}`;
}

// GET /agents/{id}/runtime-tasks answers at most this many, over the last 30 days (autonomy_overview.list_agent_runtime_task_views).
const HANDOFF_READ_LIMIT = 200;

interface HistorySectionProps {
  agent: Agent;
}

export default function HistorySection({ agent }: HistorySectionProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n?.language?.startsWith('zh') ? 'zh' : 'en';
  const user = useAuthStore((state) => state.user);
  const [expandedPanel, setExpandedPanel] = useState<'tasks' | 'logs' | null>(null);
  const [logFilter, setLogFilter] = useState('user');
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);

  const tasksQuery = useQuery({
    queryKey: ['agent-tasks', agent.id],
    queryFn: () => taskApi.list(agent.id),
    enabled: Boolean(agent.id),
  });

  // v3 w4: the work this colleague handed to other colleagues in the member's conversations: every delegation RuntimeTask whose parent
  // is this colleague, a first task given to a colleague it has just created included. Not the business tasks listed below.
  const handoffsQuery = useQuery({
    queryKey: ['agent-handoffs', user?.id, agent.id],
    queryFn: () => autonomyApi.listRuntimeTasks(agent.id, { taskType: 'delegation', limit: HANDOFF_READ_LIMIT }),
    enabled: Boolean(agent.id && user?.id),
  });

  const triggersQuery = useQuery({
    queryKey: ['agent-triggers-count', agent.id],
    queryFn: () => triggerApi.list(agent.id),
    enabled: Boolean(agent.id),
  });

  const sessionsQuery = useQuery({
    queryKey: ['agent-sessions-summary', agent.id],
    queryFn: () => chatApi.listSessions(agent.id),
    enabled: Boolean(agent.id),
  });

  const activityQuery = useQuery({
    queryKey: ['agent-activity-logs', agent.id],
    queryFn: () => activityApi.list(agent.id),
    enabled: Boolean(agent.id) && expandedPanel === 'logs',
  });

  const tasks = Array.isArray(tasksQuery.data) ? (tasksQuery.data as Task[]) : [];
  // Until the read has answered (or when it failed) the card shows a dash: a number it does not know would claim more than the system did.
  const handoffCount = handoffsQuery.isSuccess && Array.isArray(handoffsQuery.data)
    ? (handoffsQuery.data.length >= HANDOFF_READ_LIMIT ? `${HANDOFF_READ_LIMIT}+` : String(handoffsQuery.data.length))
    : '–';
  const triggers = Array.isArray(triggersQuery.data) ? triggersQuery.data : [];
  const ownedTriggers = agent.access_level === 'operator'
    ? []
    : triggers.filter((item: any) => item?.config?.created_by === user?.id);
  const sessions = Array.isArray(sessionsQuery.data) ? sessionsQuery.data : [];
  const activityLogs = Array.isArray(activityQuery.data) ? activityQuery.data : [];

  const monthUsed = agent.tokens_used_month || 0;
  // Runs are charged to the member who asked (quota_guard.py, invoker.py), so the only limit this page can state is the
  // viewer's own, from /auth/me. Admins are exempt from it (quota_guard.py:209); and company and colleague caps are not
  // visible here, so a missing member cap never supports "no limit".
  const memberLimit = user && user.role === 'member' && (user.quota_tokens_per_month ?? 0) > 0
    ? user.quota_tokens_per_month!
    : null;

  const taskStatusMeta = (status: string): { label: string; cls: string } => {
    if (status === 'done') return { label: t('v3Settings.colleague.history.statusDone', 'Done'), cls: 'ok' };
    if (status === 'doing') return { label: t('v3Settings.colleague.history.statusRunning', 'Running'), cls: 'line' };
    if (status === 'failed') return { label: t('v3Settings.colleague.history.statusFailed', 'Failed'), cls: 'bad' };
    if (status === 'blocked' || status === 'needs_reconciliation') {
      return { label: t('v3Settings.colleague.history.statusBlocked', 'Blocked'), cls: 'honey' };
    }
    if (status === 'cancelled') return { label: t('v3Settings.colleague.history.statusCancelled', 'Cancelled'), cls: 'line' };
    return { label: t('v3Settings.colleague.history.statusPending', 'Queued'), cls: 'line' };
  };

  return (
    <>
      <div className="v3-pg-title">
        <h2>{t('v3Settings.colleague.history.title', 'What it has done')}</h2>
        <p>{t('v3Settings.colleague.history.intro', 'Work handed to colleagues, tasks assigned to it, scheduled tasks, and usage. Open work log to inspect each step.')}</p>
      </div>

      {/* Stats */}
      <div className="v3-stats">
        <div className="v3-stat">
          <span className="v3-meta">{t('v3Settings.colleague.history.statHandoffs', 'Work handed to colleagues')}</span>
          <b>{handoffCount}</b>
          <span className="v3-meta">{t('v3Settings.colleague.history.statHandoffsSub', 'Last 30 days, started by you')}</span>
        </div>
        <div className="v3-stat">
          <span className="v3-meta">{t('v3Settings.colleague.history.statUsage', 'Monthly usage')}</span>
          <b>
            {t('v3Settings.colleague.history.usageAmount', {
              defaultValue: '{{value}} text units',
              value: formatTokens(monthUsed, locale),
            })}
          </b>
          <span className="v3-meta">
            {t('v3Settings.colleague.history.statUsageToday', {
              defaultValue: 'Today {{today}}',
              today: formatTokens(agent.tokens_used_today || 0, locale),
            })}
          </span>
          <span className="v3-meta">
            {t('v3Settings.colleague.history.usageUnitExplain', 'Counted by text read and written')}
          </span>
          {memberLimit != null && (
            <span className="v3-meta">
              {t('v3Settings.colleague.history.usageMemberLimit', {
                defaultValue: 'Your monthly allowance: {{limit}} (all work you start, combined)',
                limit: formatTokens(memberLimit, locale),
              })}
            </span>
          )}
        </div>
        <div className="v3-stat">
          <span className="v3-meta">{t('v3Settings.colleague.history.statSchedules', 'Scheduled tasks')}</span>
          <b>{ownedTriggers.length}</b>
        </div>
      </div>

      {/* 定时任务 */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.history.schedules', 'Scheduled tasks')}</h3>
        </div>
        <ScheduledWork agentId={agent.id} embedded />
      </section>

      {/* 分给它的任务 */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.history.recentTasks', 'Tasks assigned to it')}</h3>
          <span className="v3-sec-actions">
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => setExpandedPanel((cur) => (cur === 'tasks' ? null : 'tasks'))}
            >
              {expandedPanel === 'tasks'
                ? t('v3Settings.colleague.history.closePanel', 'Close')
                : t('v3Settings.colleague.history.allTasks', 'All')}
            </button>
          </span>
        </div>
        <div className="v3-list">
          {tasksQuery.isLoading ? (
            <p className="v3-li-empty">{t('common.loading', 'Loading...')}</p>
          ) : tasks.length === 0 ? (
            <p className="v3-li-empty">{t('v3Settings.colleague.history.noTasks', 'No tasks assigned to it yet.')}</p>
          ) : (
            tasks.slice(0, 6).map((task) => {
              const badge = taskStatusMeta(task.status);
              const date = formatShortDate(task.completed_at || task.updated_at || task.created_at);
              return (
                <div className="v3-li" key={task.id}>
                  <span className="v3-li-main">
                    <b>{task.title}</b>
                    {task.last_error ? (
                      <span>{task.last_error}</span>
                    ) : task.runtime_summary ? (
                      <span>{task.runtime_summary}</span>
                    ) : null}
                    {date && <span className="v3-meta">{date}</span>}
                  </span>
                  <span className="v3-li-end">
                    <span className={`v3-pill ${badge.cls}`}>{badge.label}</span>
                  </span>
                </div>
              );
            })
          )}
        </div>
        {expandedPanel === 'tasks' && (
          <div className="v3-embedded-panel">
            <Suspense fallback={<p className="v3-meta">{t('common.loading', 'Loading...')}</p>}>
              <AgentBusinessTasksSection agentId={agent.id} />
            </Suspense>
          </div>
        )}
      </section>

      {/* 对话和记录 */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.history.conversationsAndLogs', 'Conversations & logs')}</h3>
        </div>
        <div className="v3-list">
          <div className="v3-li">
            <span className="v3-li-ic" aria-hidden="true">
              <SettingsIcon name="history" />
            </span>
            <span className="v3-li-main">
              <b>{t('v3Settings.colleague.history.conversations', 'Conversations with it')}</b>
              <span>
                {t('v3Settings.colleague.history.conversationsSub', {
                  defaultValue: '{{count}} threads · Only you can see',
                  count: sessions.length,
                })}
              </span>
            </span>
            <span className="v3-li-end">
              <Link className="btn btn-sm btn-secondary" to={`/agents/${agent.id}`}>
                {t('v3Settings.colleague.history.view', 'View')}
              </Link>
            </span>
          </div>

          <div className="v3-li">
            <span className="v3-li-ic" aria-hidden="true">
              <SettingsIcon name="list" />
            </span>
            <span className="v3-li-main">
              <b>{t('v3Settings.colleague.history.workLog', 'Work log')}</b>
              <span>{t('v3Settings.colleague.history.workLogDesc', 'Tools and durations for each step. For engineers and admins.')}</span>
            </span>
            <span className="v3-li-end">
              <button
                type="button"
                className="btn btn-sm btn-secondary"
                onClick={() => setExpandedPanel((cur) => (cur === 'logs' ? null : 'logs'))}
              >
                {expandedPanel === 'logs'
                  ? t('v3Settings.colleague.history.closePanel', 'Close')
                  : t('v3Settings.colleague.history.open', 'Open')}
              </button>
            </span>
          </div>
        </div>

        {expandedPanel === 'logs' && (
          <div className="v3-embedded-panel">
            {activityQuery.isLoading ? (
              <p className="v3-meta">{t('common.loading', 'Loading...')}</p>
            ) : (
              <Suspense fallback={<p className="v3-meta">{t('common.loading', 'Loading...')}</p>}>
                <AgentActivityLogSection
                  activityLogs={activityLogs}
                  logFilter={logFilter}
                  expandedLogId={expandedLogId}
                  onFilterChange={setLogFilter}
                  onToggleExpandedLog={setExpandedLogId}
                />
              </Suspense>
            )}
          </div>
        )}
      </section>
    </>
  );
}
