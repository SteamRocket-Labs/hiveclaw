import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { IconAlertCircle, IconDots } from '@tabler/icons-react';

import { agentApi, type AgentOwnerCandidate, type AgentRetirementPending } from '../../api/domains/agents';
import { enterpriseApi } from '../../api/domains/enterprise';
import {
  assistantNameForSharedDisplay, assistantRoleForDisplay, PLATFORM_ASSISTANT_ROLE, useAssistantAgentId,
} from '../assistant/assistantScope';
import { usersApi } from '../../api/domains/users';
import { requestAppConfirm, showAppToast } from '../../components/AppDialogs';
import { Avatar, Modal } from '../../components/ui';
import { isAdministratorRole } from '../../roles';
import { useAuthStore } from '../../stores';
import type { Agent } from '../../types';
import { agentDuty } from '../../utils/agentDuty';
import { pairedComputerDisplayName } from '../../utils/agentNameForDisplay';

import './WorkspaceDigitalEmployeesSection.css';

interface WorkspaceDigitalEmployeesSectionProps {
    selectedTenantId: string;
}

function formatCompactTokens(value?: number | null): string {
    const n = value ?? 0;
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
    return String(n);
}

function EmployeeUsage({ agentId }: { agentId: string }) {
    const { t } = useTranslation();
    const { data, isError } = useQuery({
        queryKey: ['agent-permissions', agentId],
        queryFn: () => agentApi.getPermissions(agentId),
    });
    if (isError) return <span>{t('workspace.digitalEmployees.usageUnavailable', 'Usage access could not be loaded')}</span>;
    if (!data) return <span>{t('common.loading', 'Loading...')}</span>;
    return <span>{data.scope_type === 'company'
        ? t('workspace.digitalEmployees.usageCompany', 'Everyone in the company')
        : data.scope_type === 'user' ? t('workspace.digitalEmployees.usageOwner', 'Owner and company administrators')
            : data.scope_type === 'department' ? t('workspace.digitalEmployees.usageDepartment', 'Owner, company administrators and authorized departments')
                : t('workspace.digitalEmployees.usageUnavailable', 'Usage access could not be loaded')}
        {data.scope_type === 'user' && data.scope_names?.length ? ` · ${data.scope_names.map((scope) => scope.name).join(', ')}` : ''}
    </span>;
}

function EmployeeRowMenu({
    agent,
    protectedAgent,
    isOwnAssistant,
    canChangeModel,
    deactivatePending,
    onChangeModel,
    onChangeOwner,
    onDeactivate,
}: {
    agent: Agent;
    protectedAgent: boolean;
    isOwnAssistant: boolean;
    canChangeModel: boolean;
    deactivatePending: boolean;
    onChangeModel: (trigger: HTMLButtonElement | null) => void;
    onChangeOwner: (trigger: HTMLButtonElement | null) => void;
    onDeactivate: (trigger: HTMLButtonElement | null) => void;
}) {
    const { t } = useTranslation();
    const [open, setOpen] = useState(false);
    const [opensUp, setOpensUp] = useState(false);
    const hostRef = useRef<HTMLDivElement>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        if (!open) return undefined;
        const onPointerDown = (event: PointerEvent) => {
            if (hostRef.current && !hostRef.current.contains(event.target as Node)) {
                setOpen(false);
            }
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setOpen(false);
                triggerRef.current?.focus();
            }
        };
        document.addEventListener('pointerdown', onPointerDown);
        document.addEventListener('keydown', onKeyDown);
        return () => {
            document.removeEventListener('pointerdown', onPointerDown);
            document.removeEventListener('keydown', onKeyDown);
        };
    }, [open]);

    const toggle = () => {
        if (open) {
            setOpen(false);
            triggerRef.current?.focus();
            return;
        }
        const rect = triggerRef.current?.getBoundingClientRect();
        if (rect && typeof window !== 'undefined') {
            const spaceBelow = window.innerHeight - rect.bottom;
            setOpensUp(spaceBelow < 220 && rect.top > spaceBelow);
        } else {
            setOpensUp(false);
        }
        setOpen(true);
    };

    return (
        <div
            ref={hostRef}
            className="ws-employees-menu-host"
            onBlur={(event) => {
                if (open && !hostRef.current?.contains(event.relatedTarget as Node | null)) {
                    setOpen(false);
                }
            }}
        >
            <button
                ref={triggerRef}
                type="button"
                className="ui-icon-btn ws-employees-more-btn"
                aria-label={t('v3Admin.employees.moreActions', 'More')}
                aria-haspopup="menu"
                aria-expanded={open}
                onClick={toggle}
            >
                <IconDots size={17} stroke={1.75} />
            </button>
            <div
                className={`ws-employees-menu${open && opensUp ? ' is-up' : ''}`}
                role="menu"
                hidden={!open}
            >
                <Link
                    to={`/agents/${agent.id}`}
                    role="menuitem"
                    className="ws-employees-menu-item"
                    onClick={() => setOpen(false)}
                >
                    {t('employees.actions.detail', 'Detail')}
                </Link>
                {/* The existing admin session browser; the audit entry is written there, not here. */}
                {!protectedAgent && !isOwnAssistant && (
                    <Link
                        to={`/agents/${agent.id}?manage=true#chat`}
                        role="menuitem"
                        className="ws-employees-menu-item"
                        onClick={() => setOpen(false)}
                    >
                        {t('v3Admin.employees.viewConversations', 'View conversations')}
                    </Link>
                )}
                {canChangeModel && (
                    <button
                        type="button"
                        role="menuitem"
                        className="ws-employees-menu-item"
                        onClick={() => {
                            setOpen(false);
                            onChangeModel(triggerRef.current);
                        }}
                    >
                        {t('v3Admin.employees.changeModel', 'Change model')}
                    </button>
                )}
                <button
                    type="button"
                    role="menuitem"
                    className="ws-employees-menu-item"
                    onClick={() => {
                        setOpen(false);
                        onChangeOwner(triggerRef.current);
                    }}
                >
                    {t('workspace.digitalEmployees.changeOwner', 'Change owner')}
                </button>
                {!agent.deactivated_at && (protectedAgent ? (
                    <button
                        type="button"
                        role="menuitem"
                        disabled
                        className="ws-employees-menu-item ws-employees-protected"
                    >
                        {t('workspace.digitalEmployees.systemProtected', 'System protected')}
                    </button>
                ) : (
                    <button
                        type="button"
                        role="menuitem"
                        className="ws-employees-menu-item is-danger ws-employees-del"
                        onClick={() => {
                            setOpen(false);
                            onDeactivate(triggerRef.current);
                        }}
                        disabled={deactivatePending}
                    >
                        {t('workspace.digitalEmployees.deactivateEmployeeButton', 'Deactivate')}
                    </button>
                ))}
            </div>
        </div>
    );
}

export default function WorkspaceDigitalEmployeesSection({ selectedTenantId }: WorkspaceDigitalEmployeesSectionProps) {
    const { t } = useTranslation();
    const queryClient = useQueryClient();
    const currentUser = useAuthStore((state) => state.user);
    const assistantAgentId = useAssistantAgentId(currentUser, selectedTenantId);
    const canManageEmployees = isAdministratorRole(currentUser?.role);
    const [ownershipAgent, setOwnershipAgent] = useState<Agent | null>(null);
    const [ownerCandidates, setOwnerCandidates] = useState<AgentOwnerCandidate[]>([]);
    const [newOwnerId, setNewOwnerId] = useState('');
    const [ownershipReason, setOwnershipReason] = useState('');
    const [ownerCandidatesLoading, setOwnerCandidatesLoading] = useState(false);
    const [modelAgent, setModelAgent] = useState<Agent | null>(null);
    const [selectedModelId, setSelectedModelId] = useState('');
    const dialogReturnFocusRef = useRef<HTMLButtonElement | null>(null);
    const dialogOpen = Boolean(modelAgent || ownershipAgent);
    const prevDialogOpenRef = useRef(false);

    useEffect(() => {
        if (prevDialogOpenRef.current && !dialogOpen) {
            const target = dialogReturnFocusRef.current;
            dialogReturnFocusRef.current = null;
            if (target?.isConnected) target.focus();
        }
        prevDialogOpenRef.current = dialogOpen;
    }, [dialogOpen]);

    const { data: hrAgent } = useQuery({
        queryKey: ['hr-agent', selectedTenantId],
        queryFn: () => agentApi.getHrAgent(),
        retry: 1,
        enabled: canManageEmployees,
    });

    const { data: agents = [], isLoading: agentsLoading } = useQuery({
        queryKey: ['agents', selectedTenantId, 'admin-management'],
        queryFn: () => agentApi.list(selectedTenantId || undefined, { includeDeactivated: true }),
        enabled: canManageEmployees,
    });

    const retirementQueryKey = ['agent-retirement-pending', selectedTenantId];
    const { data: pendingRetirements = [], isError: retirementError, refetch: reloadRetirements } = useQuery({
        queryKey: retirementQueryKey,
        queryFn: () => agentApi.listPendingRetirement(selectedTenantId || undefined),
        enabled: canManageEmployees,
        retry: false,
    });

    const { data: users = [] } = useQuery({
        queryKey: ['users', selectedTenantId, 'agent-owner-display'],
        queryFn: () => usersApi.list(selectedTenantId || undefined),
        enabled: canManageEmployees,
    });

    const { data: models = [] } = useQuery({
        queryKey: ['llm-models', selectedTenantId],
        queryFn: () => enterpriseApi.llmModels(selectedTenantId || undefined),
        enabled: canManageEmployees,
        retry: false,
    });

    const userById = new Map(users.map((user) => [user.id, user]));
    const modelById = new Map((Array.isArray(models) ? models : []).map((m) => [m.id, m]));
    const defaultModel = (Array.isArray(models) ? models : []).find((m) => m.is_default && m.enabled);
    const enabledModels = (Array.isArray(models) ? models : []).filter((m) => m.enabled);

    const isPairedComputer = (agent?: { agent_type?: string } | null) => agent?.agent_type === 'local_agent';

    const employeeName = (employee: { id: string; name: string; agent_type?: string }) => {
        const agent = agents.find((item) => item.id === employee.id);
        if (isPairedComputer(agent) || isPairedComputer(employee)) {
            return pairedComputerDisplayName(employee.name, t);
        }
        const owner = agent && userById.get(agent.owner_user_id || agent.creator_id);
        return assistantNameForSharedDisplay({
            name: employee.name, isAgent: true,
            authorAgentId: employee.id, viewerAssistantId: assistantAgentId,
            ownerName: owner?.display_name || owner?.email || null, t,
        });
    };

    const invalidateEmployeeLists = () => {
        queryClient.invalidateQueries({ queryKey: retirementQueryKey });
        queryClient.invalidateQueries({ queryKey: ['agents'] });
        queryClient.invalidateQueries({ queryKey: ['agents', selectedTenantId, 'admin-management'] });
        queryClient.invalidateQueries({ queryKey: ['enterprise-stats'] });
        queryClient.invalidateQueries({ queryKey: ['admin-pending-counts'] });
    };

    const deactivateAgentMutation = useMutation({
        mutationFn: (agentId: string) => agentApi.deactivate(agentId),
        onSuccess: () => {
            showAppToast(t('workspace.digitalEmployees.employeeDeactivated', 'Digital employee deactivated. Its files, memory and conversations are kept.'), 'success');
        },
        onError: (error: any) => {
            showAppToast(
                error?.data?.code === 'agent_retirement_pending'
                    ? t('workspace.digitalEmployees.retirementPending', 'Deactivated; external work is not yet confirmed. Review it in its original work; ending local tracking does not confirm that the external runner stopped. Files are retained.')
                    : error?.message || t('workspace.digitalEmployees.employeeDeactivateFailed', 'Failed to deactivate digital employee.'),
                'error',
            );
        },
        onSettled: invalidateEmployeeLists,
    });

    const restoreAgentMutation = useMutation({
        mutationFn: (agentId: string) => agentApi.restore(agentId),
        onSuccess: () => {
            showAppToast(t('workspace.digitalEmployees.employeeRestored', 'Digital employee restored. Scheduled tasks stay off until their owner turns each one back on.'), 'success');
        },
        onError: (error: any) => {
            showAppToast(
                error?.data?.code === 'agent_restore_work_pending'
                    ? t('workspace.digitalEmployees.restoreWorkPending', 'Outward work is not yet confirmed. Review the recall, then restore.')
                    : error?.message || t('workspace.digitalEmployees.employeeRestoreFailed', 'Failed to restore digital employee.'),
                'error',
            );
        },
        onSettled: invalidateEmployeeLists,
    });

    const transferOwnerMutation = useMutation({
        mutationFn: ({ agent, ownerId, reason }: { agent: Agent; ownerId: string; reason: string }) =>
            agentApi.transferOwnership(agent.id, {
                new_owner_id: ownerId,
                expected_owner_id: agent.owner_user_id || agent.creator_id,
                reason,
                request_id: globalThis.crypto?.randomUUID?.() || `handover-${Date.now()}`,
            }),
        onSuccess: async (receipt, { agent }) => {
            await queryClient.invalidateQueries({ queryKey: ['agent-permissions', agent.id] });
            await queryClient.invalidateQueries({ queryKey: ['agents'] });
            await queryClient.invalidateQueries({ queryKey: ['agents', selectedTenantId, 'admin-management'] });
            await queryClient.invalidateQueries({ queryKey: ['admin-pending-counts'] });
            setOwnershipAgent(null);
            setOwnerCandidates([]);
            setNewOwnerId('');
            setOwnershipReason('');
            showAppToast(
                t('workspace.digitalEmployees.ownerChanged', 'Owner changed to {{name}}.', { name: receipt.new_owner }),
                'success',
            );
        },
        onError: (error: any) => {
            showAppToast(
                error?.message || t('workspace.digitalEmployees.ownerChangeFailed', 'Failed to change owner.'),
                'error',
            );
        },
    });

    const changeModelMutation = useMutation({
        mutationFn: ({ agentId, modelId }: { agentId: string; modelId: string }) =>
            agentApi.update(agentId, { primary_model_id: modelId || undefined }),
        onSuccess: () => {
            invalidateEmployeeLists();
            setModelAgent(null);
            showAppToast(t('v3Admin.employees.modelUpdated', 'Model updated'), 'success');
        },
        onError: (error: any) => {
            showAppToast(error?.message || t('v3Admin.employees.modelUpdateFailed', 'Failed to update model'), 'error');
        },
    });

    const endTrackingMutation = useMutation({
        mutationFn: (employee: AgentRetirementPending) => agentApi.endRetirementTracking(employee.id, {
            request_id: crypto.randomUUID(),
            expected_user_id: currentUser!.id,
            expected_tenant_id: selectedTenantId,
            expected_tracking_version: employee.tracking_version!,
            external_execution_remains_unknown: true,
        }),
        onSuccess: () => showAppToast(t('workspace.digitalEmployees.trackingEnded', 'Local tracking ended. External execution is still unknown. Retirement can now be reviewed again.'), 'success'),
        onError: (error: any) => showAppToast(error?.message || t('workspace.digitalEmployees.trackingChanged', 'The work or requester changed. Review the refreshed status before deciding again.'), 'error'),
        onSettled: () => {
            queryClient.invalidateQueries({ queryKey: retirementQueryKey });
            queryClient.invalidateQueries({ queryKey: ['admin-pending-counts'] });
        },
    });

    const endInactiveTracking = async (employee: AgentRetirementPending) => {
        if (!currentUser || !employee.tracking_version) return;
        if (await requestAppConfirm({
            title: t('workspace.digitalEmployees.endInactiveTracking', 'End tracking for inactive requesters'),
            message: t('workspace.digitalEmployees.endInactiveTrackingConfirm', 'End local tracking of {{count}} unresolved requests for {{name}} whose original requesters are inactive? External execution remains unknown. This records your management decision without transferring private work or credentials. Retry retirement separately after reviewing the result.',
                { count: employee.inactive_requester_work_count, name: employeeName(employee) }),
            confirmLabel: t('workspace.digitalEmployees.endInactiveTracking', 'End tracking for inactive requesters'),
            danger: true,
        })) endTrackingMutation.mutate(employee);
    };

    const isSystemProtectedAgent = (agent: Agent) => agent.id === hrAgent?.id || agent.name === '__system_hr__';

    const handleDeactivateAgent = async (agent: Agent, trigger: HTMLButtonElement | null = null) => {
        if (isSystemProtectedAgent(agent)) return;
        const confirmed = await requestAppConfirm({
            title: t('workspace.digitalEmployees.deactivateEmployeeTitle', 'Deactivate digital employee'),
            message: t(
                'workspace.digitalEmployees.deactivateEmployeeConfirm',
                'Deactivate {{name}}? It stops taking new work and in-flight work is withdrawn. Files, memory and conversations are kept, and it can be restored later. Scheduled tasks stay off after restore until their owner re-enables them.',
                { name: employeeName(agent) },
            ),
            confirmLabel: t('workspace.digitalEmployees.deactivateEmployeeButton', 'Deactivate'),
            danger: true,
        });
        const restoreFocus = () => {
            if (trigger?.isConnected) trigger.focus();
        };
        if (confirmed) {
            deactivateAgentMutation.mutate(agent.id);
        }
        restoreFocus();
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
            window.requestAnimationFrame(restoreFocus);
        }
    };

    const openOwnershipModal = async (agent: Agent, trigger: HTMLButtonElement | null = null) => {
        dialogReturnFocusRef.current = trigger;
        setOwnershipAgent(agent);
        setNewOwnerId('');
        setOwnershipReason('');
        setOwnerCandidates([]);
        setOwnerCandidatesLoading(true);
        try {
            const candidates = await agentApi.getOwnerCandidates(agent.id);
            setOwnerCandidates(candidates);
            if (candidates.length === 1) setNewOwnerId(candidates[0].id);
        } catch (error: any) {
            setOwnershipAgent(null);
            showAppToast(
                error?.message || t('workspace.digitalEmployees.ownerCandidatesFailed', 'Failed to load eligible owners.'),
                'error',
            );
        } finally {
            setOwnerCandidatesLoading(false);
        }
    };

    const submitOwnershipTransfer = async () => {
        if (!ownershipAgent || !newOwnerId || !ownershipReason.trim()) return;
        await transferOwnerMutation.mutateAsync({
            agent: ownershipAgent,
            ownerId: newOwnerId,
            reason: ownershipReason.trim(),
        });
    };

    const openModelModal = (agent: Agent, trigger: HTMLButtonElement | null = null) => {
        dialogReturnFocusRef.current = trigger;
        setModelAgent(agent);
        setSelectedModelId(agent.primary_model_id || defaultModel?.id || '');
    };

    if (!canManageEmployees) {
        return (
            <div className="v3a-sec">
                <div className="v3a-pg-title">
                    <h2>{t('workspace.digitalEmployees.title', 'Digital Employee Management')}</h2>
                    <p>{t('workspace.digitalEmployees.adminOnly', 'Only company administrators can manage digital employees here.')}</p>
                </div>
            </div>
        );
    }

    return (
        <div className="v3a-sec" style={{ gap: 18 }}>
            <div className="ws-employees-head">
                <div className="v3a-pg-title">
                    <h2>{t('workspace.digitalEmployees.title', 'Digital Employee Management')}</h2>
                    <p>{t('workspace.digitalEmployees.description', 'Company admins can review and deactivate tenant digital employees from this governed backend surface.')}</p>
                </div>
                <Link className="btn btn-primary btn-sm ws-employees-create" to="/">
                    {t('nav.newDigitalEmployee', 'New digital employee')}
                </Link>
            </div>

            {retirementError && (
                <div className="v3a-callout-row" role="alert">
                    <span className="v3a-callout-icon"><IconAlertCircle size={17} stroke={1.75} /></span>
                    <span className="v3a-callout-body">
                        {t('workspace.digitalEmployees.retirementLoadFailed', 'Pending retirement could not be loaded.')}
                    </span>
                    <button type="button" className="btn btn-sm" onClick={() => void reloadRetirements()}>
                        {t('common.retry', 'Retry')}
                    </button>
                </div>
            )}

            {pendingRetirements.length > 0 && (
                <section className="v3a-callout-row ws-employees-recall" aria-label={t('workspace.digitalEmployees.deactivatedTitle', 'Deactivated digital employees')}>
                    <span className="v3a-callout-icon"><IconAlertCircle size={17} stroke={1.75} /></span>
                    <div className="v3a-callout-body">
                        <b>{t('workspace.digitalEmployees.deactivatedTitle', 'Deactivated digital employees')}</b>
                        <p className="ws-employees-recall-desc">
                            {t('workspace.digitalEmployees.deactivatedDesc', 'Deactivated employees keep their files, memory and conversations. Unconfirmed external work stays listed for review; ending local tracking does not confirm that the external runner stopped.')}
                        </p>
                        <ul className="ws-employees-recall-list">
                            {pendingRetirements.map((employee) => (
                                <li key={employee.id} className="ws-employees-recall-item">
                                    <Link to={`/agents/${employee.id}`} className="ws-employees-deactivated-link">
                                        {employeeName(employee)}
                                    </Link>
                                    {!!employee.remote_work_count && (
                                        <span className="v3a-meta">
                                            {t('workspace.digitalEmployees.unconfirmedRemoteWork', '{{count}} unconfirmed external task(s)', { count: employee.remote_work_count })}
                                        </span>
                                    )}
                                    {!!employee.local_work_count && (
                                        <span className="v3a-meta">
                                            {t('workspace.digitalEmployees.unconfirmedLocalWork', '{{count}} unconfirmed delegation(s)', { count: employee.local_work_count })}
                                        </span>
                                    )}
                                    <span className="ws-employees-recall-btns">
                                        {(!!employee.remote_work_count || !!employee.local_work_count) && (
                                            <button
                                                type="button"
                                                className="btn btn-sm"
                                                disabled={deactivateAgentMutation.isPending}
                                                onClick={() => deactivateAgentMutation.mutate(employee.id)}
                                            >
                                                {t('workspace.digitalEmployees.retryDeactivateButton', 'Retry deactivation')}
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            className="btn btn-sm"
                                            disabled={restoreAgentMutation.isPending}
                                            onClick={() => restoreAgentMutation.mutate(employee.id)}
                                        >
                                            {t('workspace.digitalEmployees.restoreEmployeeButton', 'Restore')}
                                        </button>
                                        {!!employee.inactive_requester_work_count && employee.tracking_version && (
                                            <button
                                                type="button"
                                                className="btn btn-sm"
                                                disabled={endTrackingMutation.isPending}
                                                onClick={() => void endInactiveTracking(employee)}
                                            >
                                                {t('workspace.digitalEmployees.endInactiveTracking', 'End tracking for inactive requesters')}
                                            </button>
                                        )}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    </div>
                </section>
            )}

            {agentsLoading ? (
                <div className="ws-employees-loading">{t('common.loading', 'Loading...')}</div>
            ) : (
                <div className="v3a-table-wrap ws-employees-table-wrap">
                    <table className="ui-table ws-employees-table">
                        <thead>
                            <tr>
                                <th>{t('workspace.digitalEmployees.employeeName', 'Employee')}</th>
                                <th>{t('workspace.digitalEmployees.employeeOwner', 'Owner')}</th>
                                <th>{t('workspace.digitalEmployees.employeeUsage', 'Who can use it')}</th>
                                <th>{t('v3Admin.employees.colModel', 'Model')}</th>
                                <th>{t('v3Admin.employees.colMonthTokens', 'This month')}</th>
                                <th>{t('workspace.digitalEmployees.employeeStatus', 'Status')}</th>
                                <th></th>
                            </tr>
                        </thead>
                        <tbody>
                            {(agents as Agent[]).map((agent) => {
                                const protectedAgent = isSystemProtectedAgent(agent);
                                const ownerId = agent.owner_user_id || agent.creator_id;
                                const owner = userById.get(ownerId);
                                const resolvedName = employeeName(agent);
                                const modelLabel = (agent.primary_model_id && modelById.get(agent.primary_model_id)?.label)
                                    || t('v3Admin.employees.companyDefaultModel', 'Company default');
                                const isOwnAssistant = String(agent.id) === String(assistantAgentId || '');
                                return (
                                    <tr key={agent.id}>
                                        <td>
                                            <span className="v3a-person">
                                                <Avatar
                                                    id={agent.id}
                                                    name={resolvedName}
                                                    tone={isOwnAssistant ? 'ink' : undefined}
                                                    size="sm"
                                                />
                                                <span className="ws-employees-name-stack">
                                                    <b className="ws-employees-name" title={resolvedName}>{resolvedName}</b>
                                                    <span className="v3a-meta ws-employees-role">
                                                        {isPairedComputer(agent)
                                                            ? ((owner?.display_name || owner?.email)
                                                                ? t('workspace.digitalEmployees.pairedComputerOwnerRole', "{{owner}}'s paired computer", { owner: owner?.display_name || owner?.email })
                                                                : t('workspace.digitalEmployees.pairedComputerRole', 'Paired computer'))
                                                            : isOwnAssistant
                                                                ? assistantRoleForDisplay(agent.role_description || '', t('assistant.role', 'The user\'s assistant')) || t('employees.noRole', 'No role description yet')
                                                                : agent.role_description === PLATFORM_ASSISTANT_ROLE
                                                                    ? t('assistant.memberRole', 'A member\'s personal assistant')
                                                                    : agentDuty(agent) || t('employees.noRole', 'No role description yet')}
                                                    </span>
                                                </span>
                                            </span>
                                        </td>
                                        <td>
                                            <div className="ws-employees-owner-name">
                                                {owner?.display_name || owner?.email || t('workspace.digitalEmployees.ownerUnknown', 'Unknown user')}
                                            </div>
                                            {owner?.email && <div className="v3a-meta">{owner.email}</div>}
                                        </td>
                                        <td><EmployeeUsage agentId={agent.id} /></td>
                                        <td><span className="v3a-meta">{agent.deactivated_at ? '—' : modelLabel}</span></td>
                                        <td><span className="v3a-meta">{formatCompactTokens(agent.tokens_used_month)}</span></td>
                                        <td>
                                            {agent.deactivated_at ? (
                                                <span className="v3a-pill-line">
                                                    {t('workspace.digitalEmployees.inactive', 'Deactivated')}
                                                </span>
                                            ) : (
                                                <span className="ui-chip ui-chip-success">
                                                    {t('workspace.digitalEmployees.active', 'Active')}
                                                </span>
                                            )}
                                        </td>
                                        <td>
                                            <div className="ws-employees-actions">
                                                {agent.deactivated_at && (
                                                    <button
                                                        type="button"
                                                        className="btn btn-ghost btn-sm"
                                                        disabled={restoreAgentMutation.isPending}
                                                        onClick={() => restoreAgentMutation.mutate(agent.id)}
                                                    >
                                                        {t('workspace.digitalEmployees.restoreEmployeeButton', 'Restore')}
                                                    </button>
                                                )}
                                                <EmployeeRowMenu
                                                    agent={agent}
                                                    protectedAgent={protectedAgent}
                                                    isOwnAssistant={isOwnAssistant}
                                                    canChangeModel={!agent.deactivated_at && enabledModels.length > 0}
                                                    deactivatePending={deactivateAgentMutation.isPending}
                                                    onChangeModel={(trigger) => openModelModal(agent, trigger)}
                                                    onChangeOwner={(trigger) => void openOwnershipModal(agent, trigger)}
                                                    onDeactivate={(trigger) => void handleDeactivateAgent(agent, trigger)}
                                                />
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                    {(agents as Agent[]).length === 0 && (
                        <div className="v3a-li-empty">
                            {t('workspace.digitalEmployees.noEmployees', 'No digital employees found.')}
                        </div>
                    )}
                </div>
            )}

            <p className="v3a-meta">
                {t('v3Admin.employees.footerNote', 'Digital employees created by members also appear in this table.')}
            </p>
            <p className="v3a-meta">
                {t('v3Admin.employees.conversationsAuditNote', 'View conversations lists this colleague’s conversations with everyone. Viewing is recorded in the audit log.')}
            </p>

            <Modal
                open={Boolean(modelAgent)}
                onClose={() => { if (!changeModelMutation.isPending) setModelAgent(null); }}
                title={t('v3Admin.employees.changeModelTitle', 'Change digital employee model')}
                width={460}
                footer={(
                    <>
                        <button type="button" className="btn btn-sm" onClick={() => setModelAgent(null)} disabled={changeModelMutation.isPending}>
                            {t('common.cancel', 'Cancel')}
                        </button>
                        <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={!modelAgent || !selectedModelId || changeModelMutation.isPending}
                            onClick={() => modelAgent && changeModelMutation.mutate({ agentId: modelAgent.id, modelId: selectedModelId })}
                        >
                            {changeModelMutation.isPending ? t('common.saving', 'Saving...') : t('common.save', 'Save')}
                        </button>
                    </>
                )}
            >
                <div className="ws-employees-owner-modal">
                    <p className="ws-employees-owner-note">
                        {t('v3Admin.employees.changeModelDesc', 'Choose the model this digital employee uses. Its owner can also change it in colleague settings.')}
                    </p>
                    <div className="form-group">
                        <label className="form-label" htmlFor="agent-model-select">
                            {t('v3Admin.employees.selectModel', 'Select model')}
                        </label>
                        <select
                            id="agent-model-select"
                            className="ui-select"
                            style={{ width: '100%', height: 36 }}
                            value={selectedModelId}
                            onChange={(event) => setSelectedModelId(event.target.value)}
                        >
                            {enabledModels.map((model) => (
                                <option key={model.id} value={model.id}>
                                    {model.label}{model.is_default ? ` (${t('v3Admin.models.defaultTag', 'Default')})` : ''}
                                </option>
                            ))}
                        </select>
                    </div>
                </div>
            </Modal>

            <Modal
                open={Boolean(ownershipAgent)}
                onClose={() => {
                    if (!transferOwnerMutation.isPending) setOwnershipAgent(null);
                }}
                title={t('workspace.digitalEmployees.changeOwnerTitle', 'Change digital employee owner')}
                width={520}
                footer={(
                    <>
                        <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => setOwnershipAgent(null)}
                            disabled={transferOwnerMutation.isPending}
                        >
                            {t('common.cancel', 'Cancel')}
                        </button>
                        <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => void submitOwnershipTransfer()}
                            disabled={
                                ownerCandidatesLoading
                                || !newOwnerId
                                || !ownershipReason.trim()
                                || transferOwnerMutation.isPending
                            }
                        >
                            {transferOwnerMutation.isPending
                                ? t('common.loading', 'Saving...')
                                : t('workspace.digitalEmployees.confirmOwnerChange', 'Confirm transfer')}
                        </button>
                    </>
                )}
            >
                <div className="ws-employees-owner-modal">
                    <p className="ws-employees-owner-note">
                        {t(
                            'workspace.digitalEmployees.changeOwnerNote',
                            'Only current responsibility changes. Creator and sponsor history remain unchanged.',
                        )}
                    </p>
                    <div className="form-group">
                        <label className="form-label" htmlFor="agent-owner-candidate">
                            {t('workspace.digitalEmployees.newOwner', 'New owner')}
                        </label>
                        <select
                            id="agent-owner-candidate"
                            className="form-input"
                            value={newOwnerId}
                            onChange={(event) => setNewOwnerId(event.target.value)}
                            disabled={ownerCandidatesLoading || transferOwnerMutation.isPending}
                        >
                            <option value="">
                                {ownerCandidatesLoading
                                    ? t('common.loading', 'Loading...')
                                    : t('workspace.digitalEmployees.selectOwner', 'Select an active company member')}
                            </option>
                            {ownerCandidates.map((candidate) => (
                                <option key={candidate.id} value={candidate.id}>
                                    {candidate.display_name} · {candidate.email}
                                </option>
                            ))}
                        </select>
                    </div>
                    <div className="form-group">
                        <label className="form-label" htmlFor="agent-owner-reason">
                            {t('workspace.digitalEmployees.ownerChangeReason', 'Reason')}
                        </label>
                        <textarea
                            id="agent-owner-reason"
                            className="form-input ws-employees-owner-reason"
                            value={ownershipReason}
                            onChange={(event) => setOwnershipReason(event.target.value)}
                            maxLength={500}
                            placeholder={t(
                                'workspace.digitalEmployees.ownerChangeReasonPlaceholder',
                                'Explain why responsibility is being transferred',
                            )}
                        />
                    </div>
                    {!ownerCandidatesLoading && ownerCandidates.length === 0 && (
                        <div className="ws-employees-owner-empty">
                            {t('workspace.digitalEmployees.noOwnerCandidates', 'No other active company member is eligible.')}
                        </div>
                    )}
                </div>
            </Modal>
        </div>
    );
}
