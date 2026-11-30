import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { agentApi } from '../api/domains/agents';
import { triggerApi } from '../api/domains/triggers';
import { useAuthStore } from '../stores';
import { useAssistantTenant, useSharedAssistantName } from './assistant/assistantScope';
import { triggerScheduleLabel } from './agent-detail/wakePolicyForm';
import { SettingsIcon } from './my-settings/settingsIcons';
import './my-settings/settingsPlace.css';
import './Connections.css';

export interface ScheduledWorkProps {
  agentId?: string;
  embedded?: boolean;
}

export default function ScheduledWork({ agentId, embedded = false }: ScheduledWorkProps = {}) {
  const { t } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const tenant = useAssistantTenant(user?.tenant_id || null);
  const assistantName = useSharedAssistantName(tenant);
  const client = useQueryClient();
  const queryKey = ['my-scheduled-work', user?.id, tenant, agentId];
  const [updatingId, setUpdatingId] = useState<string>();
  const [error, setError] = useState(false);

  const tasks = useQuery({
    queryKey,
    enabled: !!user?.id && !!tenant,
    queryFn: async () => {
      const agents = agentId ? [await agentApi.getById(agentId)] : await agentApi.list();
      const readable = agents.filter((agent) => agent.access_level !== 'operator');
      const lists = await Promise.allSettled(
        readable.map(async (agent) =>
          (await triggerApi.list(agent.id))
            .filter((task) => task.config?.created_by === user?.id)
            .map((task) => ({ ...task, agent })),
        ),
      );
      const items = lists.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
      items.sort((a, b) => Number(Boolean(b.is_enabled)) - Number(Boolean(a.is_enabled)));
      return {
        items,
        unavailable: readable.filter((_, index) => lists[index].status === 'rejected'),
      };
    },
  });

  const toggleTask = async (taskAgentId: string, taskId: string, nextEnabled: boolean) => {
    setUpdatingId(taskId);
    setError(false);
    try {
      await triggerApi.update(taskAgentId, taskId, { is_enabled: nextEnabled });
      await client.invalidateQueries({ queryKey });
    } catch {
      setError(true);
    } finally {
      setUpdatingId(undefined);
    }
  };

  return (
    <section className={embedded || agentId ? undefined : 'vault-page'}>
      {!agentId && !embedded && (
        <header className="v3-pg-title swb-header">
          <h2>{t('memberSettings.schedules')}</h2>
        </header>
      )}
      {(tasks.isError || error) && (
        <p className="v3-banner error" role="alert">
          {t('memberSettings.failed')}
        </p>
      )}
      {tasks.isPending && <p className="v3-meta">{t('common.loading')}</p>}
      {tasks.data?.unavailable.map((agent) => (
        <p className="v3-banner error" role="alert" key={agent.id}>
          {t('memberSettings.botFailed', { name: assistantName(agent.name, agent.id, agent.creator_username ?? null) })}
        </p>
      ))}
      {tasks.data?.items.length === 0 && tasks.data.unavailable.length === 0 && (
        <div className="v3-list">
          <p className="v3-li-empty">{t('memberSettings.noSchedules')}</p>
        </div>
      )}
      {tasks.data && tasks.data.items.length > 0 && (
        <div className="v3-list">
          {tasks.data.items.map((task) => {
            const schedule = triggerScheduleLabel(task, t);
            const scheduleText =
              task.type === 'webhook'
                ? t('memberSettings.onRequest')
                : schedule && schedule !== task.type
                  ? schedule
                  : t('agent.aware.scheduleUnavailable');
            const isPaused = !task.is_enabled;
            return (
              <section className={`v3-li${isPaused ? ' muted-row' : ''}`} key={task.id}>
                <span className="v3-li-ic" aria-hidden="true">
                  <SettingsIcon name="cal" />
                </span>
                <span className="v3-li-main">
                  <b>{task.display_title || task.name}</b>
                  <span>
                    {assistantName(task.agent.name, task.agent.id, task.agent.creator_username ?? null)} · {scheduleText}
                  </span>
                  {isPaused && <span className="v3-meta">{t('memberSettings.stopped')}</span>}
                </span>
                <span className="v3-li-end">
                  {task.is_enabled ? (
                    <button
                      className="btn btn-sm btn-secondary"
                      type="button"
                      disabled={!!updatingId}
                      onClick={() => void toggleTask(task.agent.id, task.id, false)}
                    >
                      {t('memberSettings.stop')}
                    </button>
                  ) : (
                    <button
                      className="btn btn-sm btn-secondary"
                      type="button"
                      disabled={!!updatingId}
                      onClick={() => void toggleTask(task.agent.id, task.id, true)}
                    >
                      {t('v3Settings.scheduled.resume', 'Resume')}
                    </button>
                  )}
                </span>
              </section>
            );
          })}
        </div>
      )}
    </section>
  );
}
