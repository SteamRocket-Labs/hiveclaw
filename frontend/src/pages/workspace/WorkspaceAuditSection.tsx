import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { IconDownload } from '@tabler/icons-react';

import { enterpriseApi, type AuditLog } from '../../api/domains/enterprise';
import { usersApi } from '../../api/domains/users';

interface WorkspaceAuditSectionProps {
  selectedTenantId: string;
}

type AuditFilter = 'all' | 'actions' | 'background' | 'handover' | 'settings';
const BACKGROUND_ACTIONS = [
  'schedule_tick',
  'schedule_fire',
  'schedule_error',
  'heartbeat_tick',
  'heartbeat_fire',
  'heartbeat_error',
  'server_startup',
];
const HANDOVER_ACTIONS = [
  'user:offboarded',
  'agent:handover',
  'agent:retirement_requested',
  'agent:restored',
  'restore_agent',
  'agent:retirement_tracking_ended',
  'agent:retirement_work_withdrawal',
];
const SETTINGS_ACTIONS = [
  'user:role_changed',
  'test_llm_model_completed',
  'ai_asset.create',
  'ai_asset.update',
  'ai_asset.revoke',
];

function csvEscape(value: string): string {
  if (/[",\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export default function WorkspaceAuditSection({ selectedTenantId }: WorkspaceAuditSectionProps) {
  const { t } = useTranslation();
  const [auditFilter, setAuditFilter] = useState<AuditFilter>('all');
  const { data: auditLogs = [] } = useQuery({
    queryKey: ['audit-logs', selectedTenantId],
    queryFn: () => enterpriseApi.getAuditLogs(`limit=200${selectedTenantId ? `&tenant_id=${selectedTenantId}` : ''}`),
  });
  const { data: securityAuditEvents } = useQuery({
    queryKey: ['security-audit-events', selectedTenantId],
    queryFn: () => enterpriseApi.getSecurityAuditEvents(selectedTenantId),
  });
  const { data: users = [] } = useQuery({
    queryKey: ['users', selectedTenantId, 'audit-display'],
    queryFn: () => usersApi.list(selectedTenantId || undefined),
  });

  const userName = (id: unknown) => users.find((user) => user.id === id)?.display_name
    || users.find((user) => user.id === id)?.email || t('enterprise.audit.unknownMember', 'Unknown member');
  const roleName = (role: unknown) => role === 'org_admin'
    ? t('userManagement.roleAdmin', 'Company administrator') : role === 'member'
      ? t('userManagement.roleMember', 'Member') : t('enterprise.audit.unknownRole', 'Unknown role');

  const actionLabels: Record<string, string> = {
    'user:offboarded': t('enterprise.audit.offboarded', 'Member offboarded'),
    'user:role_changed': t('enterprise.audit.roleChanged', 'Role changed'),
    'agent:handover': t('enterprise.audit.agentHandover', 'Digital employee owner changed'),
    'agent:retirement_requested': t('enterprise.audit.agentDeactivated', 'Digital employee deactivated'),
    'agent:restored': t('enterprise.audit.agentRestored', 'Digital employee restored'),
    restore_agent: t('enterprise.audit.agentRestored', 'Digital employee restored'),
    'agent:retirement_tracking_ended': t('enterprise.audit.agentTrackingEnded', 'Digital employee task tracking ended'),
    'agent:retirement_work_withdrawal': t('enterprise.audit.agentWorkWithdrawn', 'Digital employee work withdrawn'),
    schedule_tick: t('enterprise.audit.scheduleCheck', 'Scheduled task check'),
    schedule_fire: t('enterprise.audit.scheduleRun', 'Scheduled task run'),
    schedule_error: t('enterprise.audit.scheduleError', 'Scheduled task failed'),
    heartbeat_tick: t('enterprise.audit.periodicCheck', 'Periodic check'),
    heartbeat_fire: t('enterprise.audit.periodicRun', 'Periodic work'),
    heartbeat_error: t('enterprise.audit.periodicError', 'Periodic work failed'),
    server_startup: t('enterprise.audit.startup', 'Service started'),
    test_llm_model_completed: t('enterprise.audit.modelTest', 'Model test'),
    login: t('enterprise.audit.login', 'Member signed in'),
    'assistant.provisioned': t('enterprise.audit.assistantCreated', 'Personal assistant created'),
    'ai_asset.create': t('enterprise.audit.assetCreated', 'Resource created'),
    'ai_asset.update': t('enterprise.audit.assetUpdated', 'Resource updated'),
    'ai_asset.revoke': t('enterprise.audit.assetRevoked', 'Resource deactivated'),
  };

  const combinedAuditLogs: AuditLog[] = [
    ...auditLogs,
    ...(securityAuditEvents?.items || []).filter((event) => event.action !== 'deactivate_agent'
      && (event.action !== 'restore_agent' || !auditLogs.some((log) => log.action === 'agent:restored'
        && log.agent_id && log.agent_id === event.resource_id)))
      .map((event) => ({
        ...event,
        id: `security:${event.id}`,
        user_id: event.actor_id || undefined,
        agent_id: event.action === 'restore_agent' ? event.resource_id || undefined : undefined,
        agent_name: typeof event.details.name === 'string' ? event.details.name : undefined,
      })),
  ].sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at));

  const filteredAuditLogs = combinedAuditLogs.filter((log) => {
    if (auditFilter === 'all') return true;
    if (auditFilter === 'background') return BACKGROUND_ACTIONS.includes(log.action);
    if (auditFilter === 'actions') return !BACKGROUND_ACTIONS.includes(log.action);
    if (auditFilter === 'handover') return HANDOVER_ACTIONS.includes(log.action);
    if (auditFilter === 'settings') return SETTINGS_ACTIONS.includes(log.action);
    return true;
  });

  const describeRow = (log: AuditLog) => {
    const details = log.details || {};
    const management = log.action === 'user:offboarded' || log.action === 'user:role_changed';
    const alreadyInactive = log.action === 'user:offboarded' && details.already_inactive === true;
    const failed = details.success === false || ['failed', 'error', 'denied'].includes(details.status) || log.action.endsWith('_error');
    const completed = management || details.success === true || ['completed', 'succeeded', 'success'].includes(details.status);
    const title = actionLabels[log.action] || t('enterprise.audit.activity', 'Activity recorded');
    const actor = t('enterprise.audit.actor', 'By {{name}}', { name: userName(log.user_id) });
    const employee = log.agent_id ? (log.agent_name || t('enterprise.audit.unknownEmployee', 'Unknown digital employee')) : '';
    let detailText = '';
    if (log.action === 'user:offboarded') {
      detailText = alreadyInactive
        ? t('enterprise.audit.alreadyInactiveResult', '{{member}} was already inactive before this offboarding.', {
          member: userName(details.target_user_id),
        })
        : t('enterprise.audit.offboardingResult', '{{member}} left; company work handed to {{successor}}.', {
          member: userName(details.target_user_id),
          successor: userName(details.successor_user_id),
        });
    } else if (log.action === 'user:role_changed') {
      detailText = `${userName(details.target_user_id)} · ${roleName(details.from_role)} → ${roleName(details.to_role)}`;
    } else {
      detailText = [details.provider, details.model].filter((value) => typeof value === 'string').join(' · ');
    }
    const resultLabel = alreadyInactive
      ? t('enterprise.audit.alreadyInactive', 'Already inactive')
      : failed
        ? t('enterprise.audit.failed', 'Failed')
        : completed
          ? t('enterprise.audit.completed', 'Completed')
          : t('enterprise.audit.recorded', 'Recorded');
    const resultTone: 'ok' | 'bad' | 'line' = alreadyInactive ? 'line' : failed ? 'bad' : completed ? 'ok' : 'line';
    return { title, actor, employee, detailText, resultLabel, resultTone };
  };

  const handleExportCsv = () => {
    const header = [
      t('v3Admin.audit.colTime', 'Time'),
      t('v3Admin.audit.colActor', 'Who'),
      t('v3Admin.audit.colAction', 'What happened'),
      t('v3Admin.audit.colResult', 'Result'),
    ];
    const rows = filteredAuditLogs.map((log) => {
      const info = describeRow(log);
      const who = [info.actor, info.employee].filter(Boolean).join(' · ');
      const what = [info.title, info.detailText].filter(Boolean).join(' · ');
      return [new Date(log.created_at).toISOString(), who, what, info.resultLabel].map(csvEscape).join(',');
    });
    const csv = [header.map(csvEscape).join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `hiveclaw-audit-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const filterButtons: Array<[AuditFilter, string]> = [
    ['all', t('enterprise.audit.filterAll', 'All')],
    ['actions', t('enterprise.audit.filterActions', 'Actions')],
    ['handover', t('v3Admin.audit.filterHandover', 'Handover & Offboarding')],
    ['settings', t('v3Admin.audit.filterSettings', 'Settings')],
    ['background', t('enterprise.audit.filterBackground', 'Background')],
  ];

  return (
    <div className="v3a-sec" style={{ gap: 18 }}>
      <div className="v3a-pg-title">
        <h2>{t('v3Admin.audit.title', 'Audit Log')}</h2>
        <p>{t('v3Admin.audit.subtitle', 'Who asked which digital employee to do what, who viewed conversations, and who changed settings. Append-only.')}</p>
      </div>

      <div className="v3a-tab-row">
        <div className="ui-segmented" role="group" aria-label={t('v3Admin.audit.title', 'Audit Log')}>
          {filterButtons.map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`ui-segmented-item${auditFilter === key ? ' active' : ''}`}
              aria-pressed={auditFilter === key}
              onClick={() => setAuditFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span className="v3a-meta">{t('enterprise.audit.records', { count: filteredAuditLogs.length })}</span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={filteredAuditLogs.length === 0}
            onClick={handleExportCsv}
          >
            <IconDownload size={14} stroke={1.75} />
            {t('v3Admin.audit.exportCsv', 'Export current list')}
          </button>
        </div>
      </div>

      <div className="v3a-table-wrap">
        <table className="ui-table">
          <thead>
            <tr>
              <th>{t('v3Admin.audit.colTime', 'Time')}</th>
              <th>{t('v3Admin.audit.colActor', 'Who')}</th>
              <th>{t('v3Admin.audit.colAction', 'What happened')}</th>
              <th>{t('v3Admin.audit.colResult', 'Result')}</th>
            </tr>
          </thead>
          <tbody>
            {filteredAuditLogs.map((log) => {
              const info = describeRow(log);
              return (
                <tr key={log.id}>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <time dateTime={log.created_at} className="v3a-meta">
                      {new Date(log.created_at).toLocaleString()}
                    </time>
                  </td>
                  <td>
                    <div style={{ display: 'grid', gap: 1 }}>
                      <span style={{ color: 'var(--ink)' }}>{info.actor}</span>
                      {info.employee && <span className="v3a-meta">{info.employee}</span>}
                    </div>
                  </td>
                  <td>
                    <div style={{ display: 'grid', gap: 1 }}>
                      <b style={{ fontWeight: 500, color: 'var(--ink)' }}>{info.title}</b>
                      {info.detailText && <span className="v3a-meta">{info.detailText}</span>}
                    </div>
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {info.resultTone === 'ok' ? (
                      <span className="ui-chip ui-chip-success">{info.resultLabel}</span>
                    ) : info.resultTone === 'bad' ? (
                      <span className="ui-chip ui-chip-error">{info.resultLabel}</span>
                    ) : (
                      <span className="v3a-pill-line">{info.resultLabel}</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {filteredAuditLogs.length === 0 && (
          <div className="v3a-li-empty">{t('common.noData', 'No data')}</div>
        )}
      </div>
    </div>
  );
}
