import { lazy, Suspense, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { activityApi } from '../../api/domains/activity';
import { chatApi } from '../../api/domains/chat';
import { taskApi } from '../../api/domains/tasks';
import { triggerApi } from '../../api/domains/triggers';
import type { Agent, Task } from '../../types';
import ScheduledWork from '../ScheduledWork';
import { SettingsIcon } from '../my-settings/settingsIcons';

const AgentBusinessTasksSection = lazy(() => import('../agent-detail/AgentBusinessTasksSection'));
const AgentActivityLogSection = lazy(() => import('../agent-detail/AgentActivityLogSection'));

function formatTokens(n: number): string {
  if (!n) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function formatShortDate(value?: string | null): string {
  if (!value) return '';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '';
  const month = String(parsed.getMonth() + 1).padStart(2, '0');
  const day = String(parsed.getDate()).padStart(2, '0');
  return `${month}-${day}`;
}

interface HistorySectionProps {
  agent: Agent;
  canManage: boolean;
}

export default function HistorySection({ agent, canManage }: HistorySectionProps) {
  const { t } = useTranslation();
  const [expandedPanel, setExpandedPanel] = useState<'tasks' | 'logs' | null>(null);
  const [logFilter, setLogFilter] = useState('user');
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);

  const tasksQuery = useQuery({
    queryKey: ['agent-tasks', agent.id],
    queryFn: () => taskApi.list(agent.id),
    enabled: Boolean(agent.id),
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
    queryFn: () => activityApi.getLogs(agent.id),
    enabled: Boolean(agent.id) && expandedPanel === 'logs',
  });

  const tasks = Array.isArray(tasksQuery.data) ? (tasksQuery.data as Task[]) : [];
  const triggers = Array.isArray(triggersQuery.data) ? triggersQuery.data : [];
  const sessions = Array.isArray(sessionsQuery.data) ? sessionsQuery.data : [];
  const activityLogs = Array.isArray(activityQuery.data) ? activityQuery.data : [];

  const monthUsed = agent.tokens_used_month || 0;
  const monthCap = agent.max_tokens_per_month || 0;
  const usagePct = monthCap > 0 ? Math.min(100, Math.round((monthUsed / monthCap) * 100)) : 0;

  const taskStatusMeta = (status: string): { label: string; cls: string } => {
    if (status === 'done') return { label: t('v3Settings.colleague.history.statusDone', '完成'), cls: 'ok' };
    if (status === 'doing') return { label: t('v3Settings.colleague.history.statusRunning', '进行中'), cls: 'line' };
    if (status === 'failed') return { label: t('v3Settings.colleague.history.statusFailed', '没做完'), cls: 'bad' };
    if (status === 'blocked' || status === 'needs_reconciliation') {
      return { label: t('v3Settings.colleague.history.statusBlocked', '待处理'), cls: 'honey' };
    }
    if (status === 'cancelled') return { label: t('v3Settings.colleague.history.statusCancelled', '已取消'), cls: 'line' };
    return { label: t('v3Settings.colleague.history.statusPending', '待开始'), cls: 'line' };
  };

  return (
    <>
      <div className="v3-pg-title">
        <h2>{t('v3Settings.colleague.history.title', '它做过什么')}</h2>
        <p>{t('v3Settings.colleague.history.intro', '交出去的事、定时任务和用量。想看每一步怎么做的，打开工作记录。')}</p>
      </div>

      {/* Stats */}
      <div className="v3-stats">
        <div className="v3-stat">
          <span className="v3-meta">{t('v3Settings.colleague.history.statTasks', '交出去的事')}</span>
          <b>{tasks.length}</b>
        </div>
        <div className="v3-stat">
          <span className="v3-meta">{t('v3Settings.colleague.history.statUsage', '本月用量')}</span>
          <b>{formatTokens(monthUsed)}</b>
          {monthCap > 0 ? (
            <>
              <div className={`v3-meter${usagePct >= 85 ? ' honey' : ''}`}>
                <i style={{ width: `${usagePct}%` }} />
              </div>
              <span className="v3-meta">
                {t('v3Settings.colleague.history.statUsageCap', {
                  defaultValue: '上限 {{cap}}（管理员设）',
                  cap: formatTokens(monthCap),
                })}
              </span>
            </>
          ) : (
            <span className="v3-meta">
              {t('v3Settings.colleague.history.statUsageToday', {
                defaultValue: '今日 {{today}}',
                today: formatTokens(agent.tokens_used_today || 0),
              })}
            </span>
          )}
        </div>
        <div className="v3-stat">
          <span className="v3-meta">{t('v3Settings.colleague.history.statSchedules', '定时任务')}</span>
          <b>{triggers.length}</b>
        </div>
      </div>

      {/* 定时任务 */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.history.schedules', '定时任务')}</h3>
        </div>
        <ScheduledWork agentId={agent.id} embedded />
      </section>

      {/* 最近交出去的事 */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.history.recentTasks', '最近交出去的事')}</h3>
          <span className="v3-sec-actions">
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => setExpandedPanel((cur) => (cur === 'tasks' ? null : 'tasks'))}
            >
              {expandedPanel === 'tasks'
                ? t('v3Settings.colleague.history.closePanel', '收起')
                : t('v3Settings.colleague.history.allTasks', '全部')}
            </button>
          </span>
        </div>
        <div className="v3-list">
          {tasksQuery.isLoading ? (
            <p className="v3-li-empty">{t('common.loading', '加载中…')}</p>
          ) : tasks.length === 0 ? (
            <p className="v3-li-empty">{t('v3Settings.colleague.history.noTasks', '还没有交出去的事。')}</p>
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
            <Suspense fallback={<p className="v3-meta">{t('common.loading', '加载中…')}</p>}>
              <AgentBusinessTasksSection agentId={agent.id} agentName={agent.name} canManage={canManage} />
            </Suspense>
          </div>
        )}
      </section>

      {/* 对话和记录 */}
      <section className="v3-sec">
        <div className="v3-sec-head">
          <h3>{t('v3Settings.colleague.history.conversationsAndLogs', '对话和记录')}</h3>
        </div>
        <div className="v3-list">
          <div className="v3-li">
            <span className="v3-li-ic" aria-hidden="true">
              <SettingsIcon name="history" />
            </span>
            <span className="v3-li-main">
              <b>{t('v3Settings.colleague.history.conversations', '和它的对话')}</b>
              <span>
                {t('v3Settings.colleague.history.conversationsSub', {
                  defaultValue: '{{count}} 段 · 只有你看得到',
                  count: sessions.length,
                })}
              </span>
            </span>
            <span className="v3-li-end">
              <Link className="btn btn-sm btn-secondary" to={`/agents/${agent.id}`}>
                {t('v3Settings.colleague.history.view', '查看')}
              </Link>
            </span>
          </div>

          <div className="v3-li">
            <span className="v3-li-ic" aria-hidden="true">
              <SettingsIcon name="list" />
            </span>
            <span className="v3-li-main">
              <b>{t('v3Settings.colleague.history.workLog', '工作记录')}</b>
              <span>{t('v3Settings.colleague.history.workLogDesc', '每一步用了什么工具、花了多久。给工程师和管理员看。')}</span>
            </span>
            <span className="v3-li-end">
              <button
                type="button"
                className="btn btn-sm btn-secondary"
                onClick={() => setExpandedPanel((cur) => (cur === 'logs' ? null : 'logs'))}
              >
                {expandedPanel === 'logs'
                  ? t('v3Settings.colleague.history.closePanel', '收起')
                  : t('v3Settings.colleague.history.open', '打开')}
              </button>
            </span>
          </div>
        </div>

        {expandedPanel === 'logs' && (
          <div className="v3-embedded-panel">
            {activityQuery.isLoading ? (
              <p className="v3-meta">{t('common.loading', '加载中…')}</p>
            ) : (
              <Suspense fallback={<p className="v3-meta">{t('common.loading', '加载中…')}</p>}>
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
