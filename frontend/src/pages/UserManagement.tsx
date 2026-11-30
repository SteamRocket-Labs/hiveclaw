/**
 * User Management — tenant member roles, quotas, identity bindings, and offboarding.
 */
import { Fragment, useContext, useEffect, useState } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { IconAlertCircle, IconArrowRight, IconHistory, IconLock, IconSearch } from '@tabler/icons-react';

import {
    usersApi,
    type ManagedUser,
    type UserOffboardingPreview,
} from '../api/domains/users';
import { externalPrincipalsApi, type ExternalPrincipal } from '../api/domains/externalPrincipals';
import { requestAppConfirm } from '../components/AppDialogs';
import { Modal } from '../components/ui';
import { useAuthStore } from '../stores';
import { assistantNameForSharedDisplay } from './assistant/assistantScope';
import ExternalPrincipalBindingsPanel from './ExternalPrincipalBindingsPanel';

import './UserManagement.css';

const PAGE_SIZE = 15;

const requestId = (prefix: string) => globalThis.crypto?.randomUUID?.() || `${prefix}-${Date.now()}`;

function initialOf(name: string): string {
    const trimmed = name.trim();
    return trimmed ? trimmed.slice(0, 1).toUpperCase() : '?';
}

function formatCompactTokens(value: number): string {
    if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
    if (value >= 1_000) return `${(value / 1_000).toFixed(0)}K`;
    return String(value);
}

export default function UserManagement() {
    const { t } = useTranslation();
    const queryClient = useContext(QueryClientContext);
    const { user: currentUser, setUser } = useAuthStore();
    const [users, setUsers] = useState<ManagedUser[]>([]);
    const [loading, setLoading] = useState(true);
    const [editingUserId, setEditingUserId] = useState<string | null>(null);
    const [editForm, setEditForm] = useState({ quota_tokens_per_day: '', quota_tokens_per_month: '' });
    const [saving, setSaving] = useState(false);
    const [toast, setToast] = useState('');
    const [changingRoleUserId, setChangingRoleUserId] = useState<string | null>(null);
    const [externalPrincipals, setExternalPrincipals] = useState<ExternalPrincipal[]>([]);
    const [externalPrincipalsLoading, setExternalPrincipalsLoading] = useState(true);
    const [busyExternalPrincipalId, setBusyExternalPrincipalId] = useState<string | null>(null);
    const [searchQuery, setSearchQuery] = useState('');
    const [page, setPage] = useState(1);
    const [offboardingTarget, setOffboardingTarget] = useState<ManagedUser | null>(null);
    const [offboardingPreview, setOffboardingPreview] = useState<UserOffboardingPreview | null>(null);
    const [offboardingBusy, setOffboardingBusy] = useState(false);
    const [successorUserId, setSuccessorUserId] = useState('');
    const [offboardingReason, setOffboardingReason] = useState('');
    const [offboardingRequestId, setOffboardingRequestId] = useState('');
    const currentPreview = offboardingPreview?.user_id === offboardingTarget?.id
        && (offboardingPreview?.successor_user_id || '') === successorUserId ? offboardingPreview : null;

    const selectedTenantId = () => localStorage.getItem('current_tenant_id') || '';

    const notify = (message: string, error: boolean | 'retryable' = false) => {
        setToast(`${error === 'retryable' ? '⏳' : error ? '❌' : '✅'} ${message}`);
        window.setTimeout(() => setToast(''), error ? 4000 : 2400);
    };

    const loadUsers = async () => {
        setLoading(true);
        try {
            setUsers(await usersApi.list(selectedTenantId() || undefined));
        } catch (error: any) {
            notify(error?.message || t('userManagement.loadFailed', 'Failed to load members.'), true);
        } finally {
            setLoading(false);
        }
    };

    const loadExternalPrincipals = async () => {
        setExternalPrincipalsLoading(true);
        try {
            setExternalPrincipals(await externalPrincipalsApi.list({ tenantId: selectedTenantId() }));
        } catch (error) {
            console.error('Failed to load external principals', error);
        } finally {
            setExternalPrincipalsLoading(false);
        }
    };

    useEffect(() => {
        void loadUsers();
        void loadExternalPrincipals();
    }, []);

    const handleExternalPrincipalUnlink = async (principalId: string) => {
        const confirmed = await requestAppConfirm({
            title: t('userManagement.externalPrincipalUnlinkTitle', 'Unlink external identity'),
            message: t(
                'userManagement.externalPrincipalUnlinkConfirm',
                'The external sender will immediately lose the linked member authority. Continue?',
            ),
            confirmLabel: t('userManagement.externalPrincipalUnlink', 'Unlink'),
        });
        if (!confirmed) return;
        setBusyExternalPrincipalId(principalId);
        try {
            await externalPrincipalsApi.unlink(
                principalId,
                'Explicit tenant-admin unlink from user management',
                selectedTenantId(),
            );
            notify(t('userManagement.externalPrincipalUnlinked', 'External identity unlinked'));
            await loadExternalPrincipals();
        } catch (error: any) {
            notify(error?.message || t('userManagement.externalPrincipalUnlinkFailed', 'Failed to unlink identity.'), true);
        } finally {
            setBusyExternalPrincipalId(null);
        }
    };

    const startEdit = (user: ManagedUser) => {
        setEditingUserId(user.id);
        setEditForm({
            quota_tokens_per_day: user.quota_tokens_per_day == null ? '' : String(user.quota_tokens_per_day),
            quota_tokens_per_month: user.quota_tokens_per_month == null ? '' : String(user.quota_tokens_per_month),
        });
    };

    const handleSave = async () => {
        if (!editingUserId) return;
        setSaving(true);
        try {
            await usersApi.updateQuota(editingUserId, {
                quota_tokens_per_day: editForm.quota_tokens_per_day === '' ? null : Number(editForm.quota_tokens_per_day),
                quota_tokens_per_month: editForm.quota_tokens_per_month === '' ? null : Number(editForm.quota_tokens_per_month),
            });
            notify(t('userManagement.quotaUpdated', 'Quota updated'));
            setEditingUserId(null);
            await loadUsers();
        } catch (error: any) {
            notify(error?.message || t('userManagement.quotaUpdateFailed', 'Failed to update quota.'), true);
        } finally {
            setSaving(false);
        }
    };

    const handleRoleChange = async (userId: string, newRole: string) => {
        setChangingRoleUserId(userId);
        try {
            await usersApi.updateRole(userId, newRole, selectedTenantId() || undefined);
            notify(t('userManagement.roleUpdated', 'Role updated'));
            if (userId === currentUser?.id) setUser({ ...currentUser, role: newRole as any });
            await loadUsers();
        } catch (error: any) {
            notify(error?.message || t('userManagement.roleUpdateFailed', 'Failed to update role.'), true);
        } finally {
            setChangingRoleUserId(null);
        }
    };

    useEffect(() => {
        if (!offboardingTarget || (offboardingPreview && (!successorUserId || currentPreview))) return;
        let current = true;
        void usersApi.previewOffboarding(offboardingTarget.id, selectedTenantId() || undefined, successorUserId || undefined)
            .then((preview) => {
                if (!current || preview.user_id !== offboardingTarget.id
                    || (successorUserId && preview.successor_user_id !== successorUserId)) return;
                setOffboardingPreview(preview);
                if (!successorUserId) setSuccessorUserId(preview.successor_user_id || preview.eligible_successors[0]?.id || '');
            })
            .catch((error) => {
                if (current) {
                    setOffboardingTarget(null);
                    notify(error?.message || t('userManagement.offboardingPreviewFailed', 'Failed to load offboarding impact.'), true);
                }
            });
        return () => { current = false; };
    }, [offboardingTarget, successorUserId, offboardingPreview]);

    const openOffboarding = (user: ManagedUser) => {
        setOffboardingTarget(user);
        setOffboardingPreview(null);
        setSuccessorUserId('');
        setOffboardingReason('');
        setOffboardingRequestId(requestId('offboard'));
    };

    const submitOffboarding = async () => {
        if (
            !offboardingTarget
            || !currentPreview
            || !successorUserId
            || !offboardingReason.trim()
            || !offboardingRequestId
        ) return;
        setOffboardingBusy(true);
        try {
            const receipt = await usersApi.offboard(
                offboardingTarget.id,
                {
                    successor_user_id: successorUserId,
                    expected_agent_ids: currentPreview.owned_agents.map((agent) => agent.id),
                    reason: offboardingReason.trim(),
                    request_id: offboardingRequestId,
                },
                selectedTenantId() || undefined,
            );
            notify(t(
                'userManagement.offboardingComplete',
                'Member deactivated and {{count}} digital employee(s) transferred.',
                { count: receipt.transferred_agent_count },
            ));
            setOffboardingTarget(null);
            setOffboardingPreview(null);
            setOffboardingRequestId('');
            void queryClient?.invalidateQueries({ queryKey: ['admin-pending-counts'] });
            await Promise.all([loadUsers(), loadExternalPrincipals()]);
        } catch (error: any) {
            const retryable = error?.status === 409 && error?.data?.code === 'offboarding_knowledge_processing'
                && error?.data?.retryable === true;
            notify(error?.message || t('userManagement.offboardingFailed', 'Failed to deactivate member.'), retryable ? 'retryable' : true);
        } finally {
            setOffboardingBusy(false);
        }
    };

    const quotaText = (used: number, limit?: number | null) =>
        `${formatCompactTokens(used)} / ${limit == null ? '∞' : formatCompactTokens(limit)}`;

    const filtered = searchQuery.trim()
        ? users.filter((user) => {
            const query = searchQuery.toLowerCase();
            return user.username.toLowerCase().includes(query)
                || (user.display_name || '').toLowerCase().includes(query)
                || (user.email || '').toLowerCase().includes(query);
        })
        : users;

    // Show members needing offboarding handover first, then active members by join date
    const sorted = [...filtered].sort((left, right) => {
        const leftNeedsHandover = !left.is_active && left.agents_count > 0 ? 1 : 0;
        const rightNeedsHandover = !right.is_active && right.agents_count > 0 ? 1 : 0;
        if (leftNeedsHandover !== rightNeedsHandover) return rightNeedsHandover - leftNeedsHandover;
        const a = left.created_at ? new Date(left.created_at).getTime() : 0;
        const b = right.created_at ? new Date(right.created_at).getTime() : 0;
        return b - a;
    });

    const activeUsersCount = users.filter((user) => user.is_active).length;
    const inactiveUsersCount = users.length - activeUsersCount;
    const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
    const paged = sorted.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

    const selectedSuccessor = offboardingPreview?.eligible_successors.find((item) => item.id === successorUserId);
    const targetName = offboardingTarget?.display_name || offboardingTarget?.username || '';

    return (
        <div className="user-mgmt-v3">
            {toast && (
                <div role="status" className="user-mgmt-toast" style={{ background: toast.startsWith('✅') ? 'var(--success)' : toast.startsWith('⏳') ? 'var(--warning)' : 'var(--error)' }}>
                    {toast}
                </div>
            )}

            {loading ? (
                <div className="user-mgmt-center-msg">{t('common.loading')}...</div>
            ) : (
                <div className="v3a-sec" style={{ gap: 12 }}>
                    <div className="v3a-tab-tools">
                        <label className="v3a-search">
                            <IconSearch size={15} stroke={1.75} style={{ color: 'var(--muted)', flex: 'none' }} />
                            <input
                                type="text"
                                placeholder={t('v3Admin.users.searchPlaceholder', 'Find people: name, handle, email')}
                                aria-label={t('v3Admin.users.searchPlaceholder', 'Find people: name, handle, email')}
                                value={searchQuery}
                                onChange={(event) => { setSearchQuery(event.target.value); setPage(1); }}
                            />
                        </label>
                        <span className="v3a-meta">
                            {searchQuery
                                ? t('userManagement.userCount', { filtered: filtered.length, total: users.length })
                                : inactiveUsersCount > 0
                                    ? t('v3Admin.users.totalWithInactive', '{{total}} members ({{active}} active, {{inactive}} inactive)', {
                                        total: users.length,
                                        active: activeUsersCount,
                                        inactive: inactiveUsersCount,
                                    })
                                    : t('v3Admin.users.totalCount', '{{count}} active members', { count: users.length })}
                        </span>
                    </div>

                    <div className="v3a-table-wrap">
                        <table className="ui-table">
                            <thead>
                                <tr>
                                    <th>{t('v3Admin.users.colName', 'Name')}</th>
                                    <th>{t('v3Admin.users.colRole', 'Role')}</th>
                                    <th>{t('v3Admin.users.colLogin', 'Sign-in')}</th>
                                    <th>{t('v3Admin.users.colAgents', 'Employees')}</th>
                                    <th>{t('v3Admin.users.colUsage', 'This month')}</th>
                                    <th></th>
                                </tr>
                            </thead>
                            <tbody>
                                {paged.map((user) => {
                                    const displayName = user.display_name || user.username;
                                    const needsHandover = !user.is_active && user.agents_count > 0;
                                    const canOffboard = (user.is_active || user.agents_count > 0)
                                        && user.role !== 'platform_admin'
                                        && user.id !== currentUser?.id;
                                    return (
                                        <Fragment key={user.id}>
                                            <tr className={user.is_active ? undefined : 'user-mgmt-tr-inactive'}>
                                                <td>
                                                    <span className="v3a-person">
                                                        <span className="v3a-pav" aria-hidden="true">{initialOf(displayName)}</span>
                                                        <span className="user-mgmt-name-stack">
                                                            <b>{displayName}</b>
                                                            <span className="v3a-meta">{user.email || `@${user.username}`}</span>
                                                        </span>
                                                        {needsHandover && (
                                                            <span className="ui-chip ui-chip-warning">
                                                                {t('v3Admin.users.pendingHandover', 'Inactive · Handover needed')}
                                                            </span>
                                                        )}
                                                        {!user.is_active && !needsHandover && (
                                                            <span className="v3a-pill-line">
                                                                {t('userManagement.statusInactive', 'Inactive')}
                                                            </span>
                                                        )}
                                                    </span>
                                                </td>
                                                <td>
                                                    {currentUser?.role && ['platform_admin', 'org_admin'].includes(currentUser.role) && user.role !== 'platform_admin' ? (
                                                        <select
                                                            className="ui-select user-mgmt-role-select"
                                                            aria-label={`${displayName} ${t('v3Admin.users.colRole', 'Role')}`}
                                                            value={user.role}
                                                            disabled={!user.is_active || changingRoleUserId === user.id}
                                                            onChange={(event) => {
                                                                const newRole = event.target.value;
                                                                const roleName = newRole === 'org_admin' ? t('userManagement.roleAdmin') : t('userManagement.roleMember');
                                                                void requestAppConfirm({
                                                                    title: t('userManagement.confirmRoleChangeTitle', 'Change role'),
                                                                    message: t('userManagement.confirmRoleChange', { name: displayName, role: roleName }),
                                                                    confirmLabel: t('common.confirm', 'Confirm'),
                                                                }).then((confirmed) => {
                                                                    if (confirmed) void handleRoleChange(user.id, newRole);
                                                                });
                                                            }}
                                                        >
                                                            <option value="member">{t('userManagement.roleMember')}</option>
                                                            <option value="org_admin">{t('userManagement.roleAdmin')}</option>
                                                        </select>
                                                    ) : (
                                                        <span className="user-mgmt-role-text">
                                                            {user.role === 'platform_admin' ? t('userManagement.rolePlatformAdmin')
                                                                : user.role === 'org_admin' ? t('userManagement.roleAdmin') : t('userManagement.roleMember')}
                                                        </span>
                                                    )}
                                                </td>
                                                <td>
                                                    <span className="v3a-meta">
                                                        {user.source === 'feishu' ? t('userManagement.sourceFeishu') : t('userManagement.sourceRegistered')}
                                                    </span>
                                                </td>
                                                <td>
                                                    <span className="user-mgmt-number">{user.agents_count}</span>
                                                </td>
                                                <td>
                                                    <span className="user-mgmt-quota-value">
                                                        {quotaText(user.tokens_used_month, user.quota_tokens_per_month)}
                                                    </span>
                                                </td>
                                                <td>
                                                    <div className="user-mgmt-actions">
                                                        {user.is_active && (
                                                            <button
                                                                type="button"
                                                                className="btn btn-ghost btn-sm"
                                                                onClick={() => editingUserId === user.id ? setEditingUserId(null) : startEdit(user)}
                                                            >
                                                                {editingUserId === user.id ? t('common.cancel') : t('common.edit')}
                                                            </button>
                                                        )}
                                                        {canOffboard && (
                                                            <button
                                                                type="button"
                                                                className={`btn btn-sm ${needsHandover ? '' : 'btn-ghost'}`}
                                                                onClick={() => void openOffboarding(user)}
                                                            >
                                                                {user.is_active
                                                                    ? t('userManagement.deactivateMember', 'Deactivate')
                                                                    : t('userManagement.resolveOffboarding', 'Resolve ownership')}
                                                            </button>
                                                        )}
                                                    </div>
                                                </td>
                                            </tr>

                                            {editingUserId === user.id && (
                                                <tr className="user-mgmt-edit-row">
                                                    <td colSpan={6}>
                                                        <div className="user-mgmt-edit-form">
                                                            <div className="user-mgmt-edit-grid">
                                                                <div className="form-group">
                                                                    <label className="form-label user-mgmt-edit-label">{t('userManagement.dailyTokenLimit', 'Daily token limit')}</label>
                                                                    <input
                                                                        className="form-input"
                                                                        type="number"
                                                                        min={0}
                                                                        value={editForm.quota_tokens_per_day}
                                                                        placeholder={t('userManagement.unlimited', 'Unlimited')}
                                                                        onChange={(event) => setEditForm({ ...editForm, quota_tokens_per_day: event.target.value })}
                                                                    />
                                                                </div>
                                                                <div className="form-group">
                                                                    <label className="form-label user-mgmt-edit-label">{t('userManagement.monthlyTokenLimit', 'Monthly token limit')}</label>
                                                                    <input
                                                                        className="form-input"
                                                                        type="number"
                                                                        min={0}
                                                                        value={editForm.quota_tokens_per_month}
                                                                        placeholder={t('userManagement.unlimited', 'Unlimited')}
                                                                        onChange={(event) => setEditForm({ ...editForm, quota_tokens_per_month: event.target.value })}
                                                                    />
                                                                </div>
                                                            </div>
                                                            <div className="user-mgmt-edit-actions">
                                                                <button type="button" className="btn btn-sm" onClick={() => setEditingUserId(null)}>{t('common.cancel')}</button>
                                                                <button type="button" className="btn btn-primary btn-sm" onClick={() => void handleSave()} disabled={saving}>
                                                                    {saving ? t('common.loading') : t('common.save', 'Save')}
                                                                </button>
                                                            </div>
                                                        </div>
                                                    </td>
                                                </tr>
                                            )}
                                        </Fragment>
                                    );
                                })}
                            </tbody>
                        </table>
                        {users.length === 0 && <div className="v3a-li-empty">{t('common.noData')}</div>}
                    </div>

                    {totalPages > 1 && (
                        <div className="user-mgmt-pagination">
                            <button type="button" className="btn btn-sm" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>
                                ‹ {t('userManagement.prev')}
                            </button>
                            {Array.from({ length: totalPages }, (_, index) => index + 1).map((value) => (
                                <button
                                    key={value}
                                    type="button"
                                    className={`btn btn-sm ${value === page ? 'btn-primary' : ''}`}
                                    onClick={() => setPage(value)}
                                >
                                    {value}
                                </button>
                            ))}
                            <button type="button" className="btn btn-sm" disabled={page >= totalPages} onClick={() => setPage((value) => value + 1)}>
                                {t('userManagement.next')} ›
                            </button>
                        </div>
                    )}
                </div>
            )}

            {currentUser?.role && ['platform_admin', 'org_admin'].includes(currentUser.role) && externalPrincipals.length > 0 && (
                <ExternalPrincipalBindingsPanel
                    principals={externalPrincipals}
                    users={users}
                    loading={externalPrincipalsLoading}
                    busyPrincipalId={busyExternalPrincipalId}
                    onUnlink={handleExternalPrincipalUnlink}
                />
            )}

            <Modal
                open={Boolean(offboardingTarget)}
                onClose={() => { if (!offboardingBusy) setOffboardingTarget(null); }}
                title={t('v3Admin.users.offboardTitle', 'Offboarding handover for {{name}}', { name: targetName })}
                width={540}
                footer={(
                    <>
                        <button type="button" className="btn btn-sm" onClick={() => setOffboardingTarget(null)} disabled={offboardingBusy}>
                            {t('common.cancel', 'Cancel')}
                        </button>
                        <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            onClick={() => void submitOffboarding()}
                            disabled={
                                offboardingBusy
                                || !currentPreview
                                || currentPreview.blockers.length > 0
                                || !successorUserId
                                || !offboardingReason.trim()
                            }
                        >
                            {offboardingBusy ? t('common.loading', 'Working...') : t('userManagement.confirmDeactivate', 'Transfer and deactivate')}
                        </button>
                    </>
                )}
            >
                {!offboardingPreview ? (
                    <div className="user-mgmt-offboard-loading">{t('common.loading', 'Loading impact...')}</div>
                ) : (
                    <div className="user-mgmt-offboard-modal">
                        {currentPreview && currentPreview.blockers.length > 0 && (
                            <div className="v3a-callout-row">
                                <span className="v3a-callout-icon"><IconAlertCircle size={17} stroke={1.75} /></span>
                                <span className="v3a-callout-body">
                                    <b>{t('v3Admin.users.offboardBlockerLead', 'Review first')}</b>
                                    {' · '}
                                    <span>{currentPreview.blockers.join(' · ')}</span>
                                </span>
                                <button
                                    type="button"
                                    className="btn btn-sm"
                                    disabled={offboardingBusy}
                                    onClick={() => setOffboardingPreview(null)}
                                >
                                    {t('userManagement.recheckPreview', 'Check again')}
                                </button>
                            </div>
                        )}

                        {successorUserId && currentPreview && currentPreview.handover.work.length > 0 && currentPreview.blockers.length === 0 && (
                            <div className="v3a-callout-row">
                                <span className="v3a-callout-icon"><IconAlertCircle size={17} stroke={1.75} /></span>
                                <div className="v3a-callout-body">
                                    <b>{t('v3Admin.users.offboardBlockerLead', 'Review first')}</b>
                                    {' · '}
                                    <span>{t('userManagement.handoverWork', 'Unfinished work')}</span>
                                    <ul className="user-mgmt-offboard-ul">
                                        {currentPreview.handover.work.map((item) => (
                                            <li key={item.id}>{item.title}</li>
                                        ))}
                                    </ul>
                                </div>
                            </div>
                        )}

                        <div className="form-group">
                            <label className="form-label" htmlFor="offboarding-successor">
                                {t('userManagement.successorAdmin', 'Receiving member')}
                            </label>
                            <select
                                id="offboarding-successor"
                                className="ui-select user-mgmt-successor-select"
                                value={successorUserId}
                                onChange={(event) => setSuccessorUserId(event.target.value)}
                            >
                                <option value="">{t('userManagement.selectSuccessor', 'Select an active company member')}</option>
                                {offboardingPreview.eligible_successors.map((successor) => (
                                    <option key={successor.id} value={successor.id}>
                                        {successor.display_name}{successor.email ? ` · ${successor.email}` : ''}
                                    </option>
                                ))}
                            </select>
                        </div>

                        <div className="v3a-list">
                            {successorUserId && currentPreview && (
                                <div className="v3a-li top">
                                    <span className="v3a-li-ic" aria-hidden="true"><IconArrowRight size={16} stroke={1.75} /></span>
                                    <div className="v3a-li-main">
                                        <b>
                                            {t('v3Admin.users.offboardHandoverTitle', 'Hand over to {{name}}', {
                                                name: selectedSuccessor?.display_name || t('userManagement.successorAdmin', 'Receiving member'),
                                            })}
                                        </b>
                                        <span>
                                            {t(
                                                'userManagement.offboardingSummary',
                                                '{{name}} will be unable to sign in. {{count}} digital employee(s) will move to the selected member.',
                                                { name: targetName, count: currentPreview.owned_agents.length },
                                            )}
                                        </span>
                                        {currentPreview.owned_agents.length > 0 && (
                                            <div className="user-mgmt-offboard-chips">
                                                {currentPreview.owned_agents.map((agent) => (
                                                    <span key={agent.id} className="ui-chip">
                                                        {assistantNameForSharedDisplay({
                                                            name: agent.name,
                                                            isAgent: true,
                                                            authorAgentId: agent.id,
                                                            ownerName: targetName,
                                                            t,
                                                        })}
                                                    </span>
                                                ))}
                                            </div>
                                        )}
                                        {currentPreview.handover.knowledge.length > 0 && (
                                            <ul className="user-mgmt-offboard-ul">
                                                {currentPreview.handover.knowledge.map((item) => (
                                                    <li key={item.id}>
                                                        {item.merged
                                                            ? <><span>{item.title}</span> · <small>{t('handover.merged', 'Merged into the successor’s existing document')}</small></>
                                                            : item.title}
                                                    </li>
                                                ))}
                                            </ul>
                                        )}
                                        {currentPreview.handover.triggers.length > 0 && (
                                            <div>
                                                <span className="v3a-meta">
                                                    {t('userManagement.handoverSchedules', 'Schedules to review before resuming')}
                                                </span>
                                                <ul className="user-mgmt-offboard-ul">
                                                    {currentPreview.handover.triggers.map((tr) => (
                                                        <li key={tr.id}>{tr.name}</li>
                                                    ))}
                                                </ul>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            )}

                            <div className="v3a-li top">
                                <span className="v3a-li-ic" aria-hidden="true"><IconLock size={16} stroke={1.75} /></span>
                                <div className="v3a-li-main">
                                    <b>{t('v3Admin.users.offboardRevokeTitle', 'Revoked, never transferred')}</b>
                                    <span>{t('userManagement.handoverCredentials', 'Personal connections and tool keys are revoked and are not passed to the receiving member.')}</span>
                                    <span className="v3a-meta">
                                        {offboardingPreview.revocations.agent_permissions + offboardingPreview.revocations.resource_permissions} {t('userManagement.directPermissions', 'direct permissions')}
                                        {' · '}
                                        {offboardingPreview.revocations.knowledge_grants} {t('userManagement.knowledgeGrants', 'knowledge grants')}
                                        {' · '}
                                        {offboardingPreview.revocations.refresh_tokens} {t('userManagement.loginSessions', 'refresh tokens')}
                                        {' · '}
                                        {offboardingPreview.revocations.external_principals + offboardingPreview.revocations.local_bridge_connections} {t('userManagement.identityBindings', 'identity bindings')}
                                        {' · '}
                                        {offboardingPreview.revocations.runtime_tasks + offboardingPreview.revocations.pending_approvals} {t('userManagement.inFlightAuthority', 'in-flight tasks and approvals')}
                                    </span>
                                </div>
                            </div>

                            <div className="v3a-li top">
                                <span className="v3a-li-ic" aria-hidden="true"><IconHistory size={16} stroke={1.75} /></span>
                                <div className="v3a-li-main">
                                    <b>{t('v3Admin.users.offboardHistoryTitle', 'Conversations between {{name}} and digital employees', { name: targetName })}</b>
                                    <span>{t('v3Admin.users.offboardHistoryDesc', 'Retained as company records and hidden from the receiver by default')}</span>
                                    <span className="v3a-meta">
                                        {t(
                                            'userManagement.offboardingRecovery',
                                            'History and personal data are preserved. Restoring the account will not restore old Agent ownership or revoked grants.',
                                        )}
                                    </span>
                                </div>
                            </div>
                        </div>

                        <div className="form-group">
                            <label className="form-label" htmlFor="offboarding-reason">{t('userManagement.offboardingReason', 'Reason')}</label>
                            <textarea
                                id="offboarding-reason"
                                className="form-input user-mgmt-offboard-reason"
                                maxLength={500}
                                value={offboardingReason}
                                onChange={(event) => setOffboardingReason(event.target.value)}
                                placeholder={t('userManagement.offboardingReasonPlaceholder', 'Record why this member is being deactivated')}
                            />
                        </div>
                    </div>
                )}
            </Modal>
        </div>
    );
}
