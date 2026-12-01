import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { IconDownload } from '@tabler/icons-react';

import { agentApi } from '../../api/domains/agents';
import { enterpriseApi, type AuditLog } from '../../api/domains/enterprise';
import { usersApi } from '../../api/domains/users';
import { agentNameForDisplay, pairedComputerDisplayName, pairedComputerShortName } from '../../utils/agentNameForDisplay';
import { useSharedAssistantName } from '../assistant/assistantScope';

interface WorkspaceAuditSectionProps {
  selectedTenantId: string;
}

type AuditFilter = 'all' | 'actions' | 'background' | 'handover' | 'settings';

interface CombinedAuditLog extends AuditLog {
  actor_type?: string | null;
  event_type?: string | null;
}

const BACKGROUND_ACTIONS = [
  'schedule_tick',
  'schedule_fire',
  'schedule_error',
  'heartbeat_tick',
  'heartbeat_fire',
  'heartbeat_error',
  'server_startup',
  'trigger_fired',
  'enqueue_dream_runtime_task',
  'memory.dream_queued',
  'memory_consolidation_stalled',
  'memory_resident_over_budget',
  't2_job_retry_exhausted',
  'quarantine_stale_business_task',
  'release_unused_original_draft',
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
  'ai_asset.rollback',
  'create_llm_model',
  'update_llm_model',
  'delete_llm_model',
  'update_tenant_quotas',
  'update_login_settings',
  'update_oidc_config',
  'update_agent',
  'update_agent_permissions',
  'agent.owner_action_policy.updated',
  'agent.owner_action_policy.rolled_back',
  'tenant.guard_policy.updated',
  'tenant_channel.settings_updated',
  'tenant_channel.group_routes_updated',
  'configure_feishu_channel_qr',
  'update_storage_retention',
  'update_original_retention',
  'configure_capability',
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
  const { data: agents = [] } = useQuery({
    queryKey: ['agents', selectedTenantId, 'admin-management'],
    queryFn: () => agentApi.list(selectedTenantId || undefined, { includeDeactivated: true }),
  });

  const assistantName = useSharedAssistantName(selectedTenantId || undefined);
  const localAgentIds = new Set(
    (Array.isArray(agents) ? agents : [])
      .filter((agent) => agent.agent_type === 'local_agent')
      .map((agent) => String(agent.id)),
  );
  const auditAgentDisplayName = (name: string, agentId?: string | null) => {
    if (agentId && localAgentIds.has(String(agentId))) {
      return pairedComputerDisplayName(name, t);
    }
    // Before the agent list arrives, if it fails, or for a computer the list leaves out (its owner is inactive), a host
    // name still never shows its .local suffix (v3 w5 review).
    return assistantName(agentNameForDisplay(pairedComputerShortName(name), t), agentId);
  };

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
    trigger_fired: t('enterprise.audit.scheduleRun', 'Scheduled task run'),
    trigger_created: t('enterprise.audit.scheduleCreated', 'Scheduled task created'),
    trigger_updated: t('enterprise.audit.scheduleUpdated', 'Scheduled task updated'),
    trigger_cancelled: t('enterprise.audit.scheduleCancelled', 'Scheduled task cancelled'),
    heartbeat_tick: t('enterprise.audit.periodicCheck', 'Periodic check'),
    heartbeat_fire: t('enterprise.audit.periodicRun', 'Periodic work'),
    heartbeat_error: t('enterprise.audit.periodicError', 'Periodic work failed'),
    server_startup: t('enterprise.audit.startup', 'Service started'),
    test_llm_model_completed: t('enterprise.audit.modelTest', 'Model test'),
    login: t('enterprise.audit.login', 'Member signed in'),
    'auth.login': t('enterprise.audit.login', 'Member signed in'),
    login_failed: t('enterprise.audit.loginFailed', 'Sign-in failed'),
    'auth.login_failed': t('enterprise.audit.loginFailed', 'Sign-in failed'),
    oidc_login: t('enterprise.audit.ssoLogin', 'SSO sign-in'),
    'auth.oidc_login': t('enterprise.audit.ssoLogin', 'SSO sign-in'),
    'assistant.provisioned': t('enterprise.audit.assistantCreated', 'Personal assistant created'),
    'ai_asset.create': t('enterprise.audit.assetCreated', 'Resource created'),
    'ai_asset.update': t('enterprise.audit.assetUpdated', 'Resource updated'),
    'ai_asset.revoke': t('enterprise.audit.assetRevoked', 'Resource deactivated'),
    'ai_asset.rollback': t('enterprise.audit.assetRollback', 'Resource restored to earlier version'),
    // Written by agent_ownership_service for every digital employee an offboarding hands over (G8 run: two rows read 「操作记录」).
    'ai_asset.owner_transfer': t('enterprise.audit.assetOwnerTransferred', 'Resource owner updated'),
    create_agent: t('enterprise.audit.agentCreated', 'Digital employee created'),
    'agent.created': t('enterprise.audit.agentCreated', 'Digital employee created'),
    'employee.create.policy_direct': t('enterprise.audit.agentCreated', 'Digital employee created'),
    update_agent: t('enterprise.audit.agentUpdated', 'Digital employee settings updated'),
    'agent.updated': t('enterprise.audit.agentUpdated', 'Digital employee settings updated'),
    start_agent: t('enterprise.audit.agentStarted', 'Digital employee started'),
    'agent.started': t('enterprise.audit.agentStarted', 'Digital employee started'),
    stop_agent: t('enterprise.audit.agentStopped', 'Digital employee stopped'),
    'agent.stopped': t('enterprise.audit.agentStopped', 'Digital employee stopped'),
    update_agent_permissions: t('enterprise.audit.agentPermissionsUpdated', 'Digital employee access updated'),
    'agent.permissions_updated': t('enterprise.audit.agentPermissionsUpdated', 'Digital employee access updated'),
    'agent.owner_action_policy.updated': t('enterprise.audit.actionPolicyUpdated', 'Action boundaries updated'),
    'agent.owner_action_policy.rolled_back': t('enterprise.audit.actionPolicyRolledBack', 'Previous action boundaries restored'),
    'tenant.guard_policy.updated': t('enterprise.audit.guardPolicyUpdated', 'Company action policy updated'),
    create_llm_model: t('enterprise.audit.modelCreated', 'Model added'),
    'llm_model.created': t('enterprise.audit.modelCreated', 'Model added'),
    update_llm_model: t('enterprise.audit.modelUpdated', 'Model settings updated'),
    'llm_model.updated': t('enterprise.audit.modelUpdated', 'Model settings updated'),
    delete_llm_model: t('enterprise.audit.modelDeleted', 'Model removed'),
    'llm_model.deleted': t('enterprise.audit.modelDeleted', 'Model removed'),
    update_tenant_quotas: t('enterprise.audit.quotasUpdated', 'Default usage limits updated'),
    'quotas.updated': t('enterprise.audit.quotasUpdated', 'Default usage limits updated'),
    update_login_settings: t('enterprise.audit.loginSettingsUpdated', 'Sign-in settings updated'),
    'tenant.login_settings_updated': t('enterprise.audit.loginSettingsUpdated', 'Sign-in settings updated'),
    update_oidc_config: t('enterprise.audit.ssoConfigUpdated', 'Company SSO settings updated'),
    'oidc.config_updated': t('enterprise.audit.ssoConfigUpdated', 'Company SSO settings updated'),
    'tenant_channel.settings_updated': t('enterprise.audit.channelUpdated', 'Chat app settings updated'),
    configure_feishu_channel_qr: t('enterprise.audit.channelUpdated', 'Chat app settings updated'),
    'tenant_channel.group_routes_updated': t('enterprise.audit.groupRoutesUpdated', 'Group routing settings updated'),
    feishu_shared_group_entry_updated: t('enterprise.audit.groupRoutesUpdated', 'Group routing settings updated'),
    'chat_session_collection:read': t('enterprise.audit.adminSessionAccess', 'Conversation history viewed'),
    'session.scoped_business_admin_access': t('enterprise.audit.adminSessionAccess', 'Conversation history viewed'),
    'personal_knowledge.scoped_business_admin_access': t('enterprise.audit.adminPersonalFilesAccess', 'Member files viewed by admin'),
    'agent_knowledge.scoped_business_admin_access': t('enterprise.audit.adminEmployeeFilesAccess', 'Employee files viewed by admin'),
    'resource.scoped_business_admin_access': t('enterprise.audit.adminResourceAccess', 'Company resource viewed by admin'),
    'local_agent_channel.scoped_business_admin_access': t('enterprise.audit.adminLocalChannelAccess', 'Local connection records viewed by admin'),
    'agent.operator_inspection': t('enterprise.audit.operatorInspection', 'Digital employee inspected by admin'),
    create_operator_inspection_grant: t('enterprise.audit.operatorGrantCreated', 'Inspection access granted'),
    revoke_operator_inspection_grant: t('enterprise.audit.operatorGrantRevoked', 'Inspection access revoked'),
    'approval.resolved': t('enterprise.audit.approvalResolved', 'Approval request decided'),
    'approval.resolved_via_feishu': t('enterprise.audit.approvalResolved', 'Approval request decided'),
    'approval.reviewer_granted': t('enterprise.audit.reviewerGranted', 'Approval permission granted'),
    'approval.reviewer_revoked': t('enterprise.audit.reviewerRevoked', 'Approval permission revoked'),
    'mcp.metadata.reviewed': t('enterprise.audit.connectionCapabilityReviewed', 'Connection capability reviewed'),
    'mcp.account.token_saved': t('enterprise.audit.connectionCredentialSaved', 'Connection credential saved'),
    'mcp.company_credential.authorized': t('enterprise.audit.connectionCredentialAuthorized', 'Company connection credential authorized'),
    'personal_kb.proposal.created': t('enterprise.audit.libraryProposalCreated', 'Save to personal files proposed'),
    'personal_kb.proposal.commit': t('enterprise.audit.libraryProposalCommitted', 'Saved to personal files'),
    'personal_kb.proposal.reject': t('enterprise.audit.libraryProposalRejected', 'Save to personal files declined'),
    'personal_kb.proposal.rejected_authority': t('enterprise.audit.libraryProposalRejected', 'Save to personal files declined'),
    'personal_kb.grant.upserted': t('enterprise.audit.libraryGrantUpdated', 'File access permission updated'),
    'personal_kb.document.rollback': t('enterprise.audit.libraryDocumentRollback', 'File version restored'),
    'business_team.changed': t('enterprise.audit.teamChanged', 'Team updated'),
    'organization.directory.sync': t('enterprise.audit.directorySynced', 'Directory synced'),
    update_storage_retention: t('enterprise.audit.storageRetentionUpdated', 'File retention policy updated'),
    update_original_retention: t('enterprise.audit.storageRetentionUpdated', 'File retention policy updated'),
    'storage.retention_policy_updated': t('enterprise.audit.storageRetentionUpdated', 'File retention policy updated'),
    'storage.original_retention_updated': t('enterprise.audit.storageRetentionUpdated', 'File retention policy updated'),
    'storage.original_retention_applied': t('enterprise.audit.storageRetentionApplied', 'File retention cleanup ran'),
    'storage.original_sweep_observed': t('enterprise.audit.storageRetentionApplied', 'File retention cleanup ran'),
    'storage.original_reconciled': t('enterprise.audit.storageRetentionApplied', 'File retention cleanup ran'),
    confirm_hr_creation_blueprint: t('enterprise.audit.hireConfirmed', 'New colleague plan confirmed'),
    cancel_hr_provisioning: t('enterprise.audit.hireCancelled', 'New colleague setup cancelled'),
    retry_hr_provisioning: t('enterprise.audit.hireRetried', 'New colleague setup retried'),
    abandon_hr_creation: t('enterprise.audit.hireCancelled', 'New colleague setup cancelled'),
    'collaboration:delegate': t('enterprise.audit.collaborationDelegate', 'Work delegated to colleague'),
    'session_feedback.recorded': t('enterprise.audit.feedbackRecorded', 'Reply feedback recorded'),
    workspace_file_version_restored: t('enterprise.audit.workspaceFileRestored', 'Workspace file version restored'),
    cancel_business_task: t('enterprise.audit.taskCancelled', 'Task cancelled'),
    reconcile_business_task: t('enterprise.audit.taskReconciled', 'Task status checked'),
    configure_capability: t('enterprise.audit.capabilityConfigured', 'Capability settings updated'),
    'capability.denied': t('enterprise.audit.checkBlocked', 'Action blocked by policy'),
    'governance_hook.denied': t('enterprise.audit.checkBlocked', 'Action blocked by policy'),
    'governance_hook.malformed': t('enterprise.audit.checkSkipped', 'Automatic check skipped because its setup is invalid'),
    governance_hook_skipped: t('enterprise.audit.checkSkipped', 'Automatic check skipped because its setup is invalid'),
    enqueue_dream_runtime_task: t('enterprise.audit.memoryMaintenance', 'Background memory maintenance'),
    'memory.dream_queued': t('enterprise.audit.memoryMaintenance', 'Background memory maintenance'),
    memory_consolidation_stalled: t('enterprise.audit.memoryMaintenance', 'Background memory maintenance'),
    memory_resident_over_budget: t('enterprise.audit.memoryMaintenance', 'Background memory maintenance'),
    t2_job_retry_exhausted: t('enterprise.audit.memoryMaintenance', 'Background memory maintenance'),
    legacy_company_files_exported: t('enterprise.audit.legacyFilesExported', 'Legacy company files exported'),
    'tenant:user_assigned': t('enterprise.audit.tenantMemberUpdated', 'Company membership updated'),
    'tenant:retired': t('enterprise.audit.tenantRetired', 'Company closed'),
  };

  const resolveActionTitle = (log: CombinedAuditLog): string => {
    if (actionLabels[log.action]) return actionLabels[log.action];
    if (log.event_type && actionLabels[log.event_type]) return actionLabels[log.event_type];
    const checkTarget = log.event_type || log.action;
    if (checkTarget.startsWith('automatic_check.')) {
      return t('enterprise.audit.automaticCheckUpdated', 'Automatic check updated');
    }
    if (log.action.startsWith('workflow_promotion.')) {
      return t('enterprise.audit.workflowPromotionUpdated', 'Workflow review updated');
    }
    return t('enterprise.audit.activity', 'Activity recorded');
  };

  const combinedAuditLogs: CombinedAuditLog[] = [
    ...auditLogs,
    ...(securityAuditEvents?.items || []).filter((event) => event.action !== 'deactivate_agent'
      && (event.action !== 'restore_agent' || !auditLogs.some((log) => log.action === 'agent:restored'
        && log.agent_id && log.agent_id === event.resource_id)))
      .map((event) => ({
        ...event,
        id: `security:${event.id}`,
        // actor_type 'agent' rows (dream_runtime.py:179-186, governance.py:1783-1787) carry the employee id in actor_id,
        // not a member id: keep it as agent_id so it is never looked up as a member.
        user_id: event.actor_type === 'agent' ? undefined : event.actor_id || undefined,
        actor_type: event.actor_type || undefined,
        event_type: event.event_type || undefined,
        agent_id: event.actor_type === 'agent'
          ? event.actor_id || undefined
          : event.action === 'restore_agent' ? event.resource_id || undefined : undefined,
        agent_name: typeof event.details.name === 'string' ? event.details.name : undefined,
      })),
  ].sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at));

  // Names the page already has for digital employees, from the rows that carry agent_name.
  const employeeNames = new Map<string, string>();
  for (const log of auditLogs) if (log.agent_id && log.agent_name) employeeNames.set(log.agent_id, auditAgentDisplayName(log.agent_name, log.agent_id));

  const filteredAuditLogs = combinedAuditLogs.filter((log) => {
    const isBackground = log.actor_type === 'system'
      || BACKGROUND_ACTIONS.includes(log.action)
      || (log.event_type ? BACKGROUND_ACTIONS.includes(log.event_type) : false);
    if (auditFilter === 'all') return true;
    if (auditFilter === 'background') return isBackground;
    if (auditFilter === 'actions') return !isBackground;
    if (auditFilter === 'handover') return HANDOVER_ACTIONS.includes(log.action);
    if (auditFilter === 'settings') return SETTINGS_ACTIONS.includes(log.action);
    return true;
  });

  const describeRow = (log: CombinedAuditLog) => {
    const details = log.details || {};
    const management = log.action === 'user:offboarded' || log.action === 'user:role_changed';
    const alreadyInactive = log.action === 'user:offboarded' && details.already_inactive === true;
    const failed = details.success === false || ['failed', 'error', 'denied'].includes(details.status) || log.action.endsWith('_error');
    const completed = management || details.success === true || ['completed', 'succeeded', 'success'].includes(details.status);
    const title = resolveActionTitle(log);
    const byEmployee = log.actor_type === 'agent';
    const isSystemActor = !byEmployee && (log.actor_type === 'system' || (!log.user_id && log.actor_type !== 'user'));
    const actor = byEmployee
      ? t('enterprise.audit.actor', 'By {{name}}', {
        name: employeeNames.get(log.agent_id || '') || t('enterprise.audit.digitalEmployee', 'Digital employee'),
      })
      : isSystemActor
        ? t('enterprise.audit.systemActor', 'System')
        : t('enterprise.audit.actor', 'By {{name}}', { name: userName(log.user_id) });
    // An employee that acted itself is already named in the actor line; the second line is for rows about an employee.
    const employee = log.agent_id && !byEmployee ? (log.agent_name ? auditAgentDisplayName(log.agent_name, log.agent_id) : t('enterprise.audit.unknownEmployee', 'Unknown digital employee')) : '';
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
