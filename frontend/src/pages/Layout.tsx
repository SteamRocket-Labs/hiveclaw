import { useCallback, useState, useEffect, useMemo, useRef } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '../stores';
import { agentApi } from '../api/domains/agents';
import { authApi, feishuConflictMessage } from '../api/domains/auth';
import { notificationsApi } from '../api/domains/notifications';
import { systemApi } from '../api/domains/system';
import { adminApi } from '../api/domains/admin';
import { isChineseLanguage } from '../i18n/language';
import AppSidebar, {
    COMPACT_SIDEBAR_MAX_WIDTH,
    isCompactSidebarViewport,
    visibleSidebarAgents,
} from './layout/AppSidebar';
import NotificationCenter from './layout/NotificationCenter';
import RosterOpener from './layout/RosterOpener';
import { ShellContext, type InflightItem, type ShellContextValue } from './layout/shellContext';
import { useDelegatedTasks, withDelegatedTasks } from './layout/useDelegatedTasks';
import { useSidebarConversations } from './layout/useSidebarConversations';
import { assistantNameForDisplay, assistantNameForViewer, useAssistantAgentId, wearsAssistantFace } from './assistant/assistantScope';
import { TenantFeishuIdentity } from '../components/TenantFeishuSettings';
import TenantCompanyIdentity from '../components/TenantCompanyIdentity';
import './Layout.css';

/* ────── Account Settings Modal ────── */
export function AccountSettingsModal({ user, onClose }: { user: any; onClose: () => void }) {
    const { t } = useTranslation();
    const { setUser } = useAuthStore();
    const [username, setUsername] = useState(user?.username || '');
    const [email, setEmail] = useState(user?.email || '');
    const [displayName, setDisplayName] = useState(user?.display_name || '');
    const [oldPassword, setOldPassword] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [saving, setSaving] = useState(false);
    const [msg, setMsg] = useState('');
    const [msgType, setMsgType] = useState<'success' | 'error'>('success');
    const [feishuBinding, setFeishuBinding] = useState(false);
    const feishuPollRef = useRef(false);
    useEffect(() => () => { feishuPollRef.current = false; }, []);

    const showMsg = (text: string, type: 'success' | 'error' = 'success') => {
        setMsg(text); setMsgType(type); setTimeout(() => setMsg(''), 3000);
    };

    const handleSaveProfile = async () => {
        setSaving(true);
        try {
            const body: Record<string, string> = {};
            if (username !== user?.username) body.username = username;
            if (email !== user?.email) body.email = email;
            if (displayName !== user?.display_name) body.display_name = displayName;
            if (Object.keys(body).length === 0) { showMsg(t('account.noChanges'), 'error'); setSaving(false); return; }
            const updated = await authApi.updateMe(body);
            setUser(updated);
            showMsg(t('account.profileUpdated'));
        } catch (e: any) { showMsg(e.message || 'Failed', 'error'); }
        setSaving(false);
    };

    const handleChangePassword = async () => {
        if (!oldPassword || !newPassword) { showMsg(t('account.fillAllPasswordFields'), 'error'); return; }
        if (newPassword.length < 6) { showMsg(t('account.minPasswordLength'), 'error'); return; }
        if (newPassword !== confirmPassword) { showMsg(t('account.passwordsDoNotMatch'), 'error'); return; }
        setSaving(true);
        try {
            await authApi.changePassword({ old_password: oldPassword, new_password: newPassword });
            showMsg(t('account.passwordChanged'));
            setOldPassword(''); setNewPassword(''); setConfirmPassword('');
        } catch (e: any) { showMsg(e.message || 'Failed', 'error'); }
        setSaving(false);
    };

    return (
        <div className="ui-modal-overlay" onClick={onClose}>
            <div className="app-layout-account-modal" onClick={e => e.stopPropagation()}>
                <div className="app-layout-account-header">
                    <h3 className="app-layout-account-heading">{t('account.title')}</h3>
                    <button className="app-layout-account-close" onClick={onClose}>×</button>
                </div>
                {msg && <div className={`app-layout-account-msg app-layout-account-msg--${msgType}`}>{msg}</div>}
                {/* Profile */}
                <h4 className="app-layout-account-subhead">{t('account.profile')}</h4>
                <div className="app-layout-account-fields app-layout-account-fields--mb">
                    <div><label className="app-layout-account-label">{t('account.username')}</label><input className="form-input app-layout-account-input" value={username} onChange={e => setUsername(e.target.value)} /></div>
                    <div><label className="app-layout-account-label">{t('account.email')}</label><input className="form-input app-layout-account-input" type="email" value={email} onChange={e => setEmail(e.target.value)} /></div>
                    <div><label className="app-layout-account-label">{t('account.displayName')}</label><input className="form-input app-layout-account-input" value={displayName} onChange={e => setDisplayName(e.target.value)} /></div>
                    <div className="app-layout-account-actions"><button className="btn btn-primary" onClick={handleSaveProfile} disabled={saving}>{saving ? '...' : t('common.save')}</button></div>
                </div>
                <div className="app-layout-account-divider" />
                {/* Password */}
                <h4 className="app-layout-account-subhead">{t('account.changePassword')}</h4>
                <div className="app-layout-account-fields">
                    <div><label className="app-layout-account-label">{t('account.currentPassword')}</label><input className="form-input app-layout-account-input" type="password" value={oldPassword} onChange={e => setOldPassword(e.target.value)} /></div>
                    <div><label className="app-layout-account-label">{t('account.newPassword')}</label><input className="form-input app-layout-account-input" type="password" value={newPassword} onChange={e => setNewPassword(e.target.value)} placeholder={t('account.minPasswordPlaceholder')} /></div>
                    <div><label className="app-layout-account-label">{t('account.confirmNewPassword')}</label><input className="form-input app-layout-account-input" type="password" value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} /></div>
                    <div className="app-layout-account-actions"><button className="btn btn-primary" onClick={handleChangePassword} disabled={saving}>{saving ? '...' : t('account.changePassword')}</button></div>
                </div>
                <div className="app-layout-account-divider app-layout-account-divider--top" />
                {/* Feishu Bind */}
                <h4 className="app-layout-account-subhead">{t('account.feishuBind', 'Feishu Account')}</h4>
                {user?.feishu_user_id || user?.feishu_open_id ? (
                    <div className="app-layout-account-feishu-bound">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M3 4.5L10.5 8.5L14 20.5L21 6L10.5 12.5L3 4.5Z" fill="#3370FF"/><path d="M3 4.5L10.5 12.5L14 20.5L10.5 8.5L3 4.5Z" fill="#1456F0" opacity="0.7"/></svg>
                        <div className="app-layout-account-feishu-info">
                            <div className="app-layout-account-feishu-title">{t('account.feishuBound', 'Feishu account linked')}</div>
                            <div className="app-layout-account-feishu-id">{user.feishu_user_id || user.feishu_open_id}</div>
                        </div>
                    </div>
                ) : null}
                    <div>
                        <p className="app-layout-account-feishu-desc">
                            {t('account.feishuBindDesc', 'Link your Feishu account to enable Feishu login and seamless identity matching.')}
                        </p>
                        <button
                            className="btn app-layout-account-feishu-btn"
                            disabled={feishuBinding}
                            onClick={async () => {
                                setFeishuBinding(true);
                                feishuPollRef.current = true;
                                try {
                                    const { session_id, authorize_url } = await authApi.feishuBindInit();
                                    if (!feishuPollRef.current) return;
                                    const popup = window.open(authorize_url, 'feishu_bind', 'width=600,height=700,popup=yes');
                                    let attempts = 0;
                                    while (feishuPollRef.current && attempts < 120) {
                                        await new Promise(r => setTimeout(r, 1500));
                                        if (!feishuPollRef.current) break;
                                        try {
                                            const res = await authApi.feishuSsoPoll(session_id);
                                            if (!feishuPollRef.current) break;
                                            if (res.status === 'completed') {
                                                popup?.close();
                                                const updated = await authApi.getMe();
                                                if (!feishuPollRef.current) break;
                                                setUser(updated);
                                                showMsg(t('account.feishuBindSuccess', 'Feishu account linked successfully'));
                                                break;
                                            }
                                            if (res.status === 'expired' || res.status === 'error') {
                                                popup?.close();
                                                showMsg(feishuConflictMessage(res.code, t, 'account') || res.detail || t('account.feishuBindFailed', 'Failed to link Feishu'), 'error');
                                                break;
                                            }
                                        } catch { /* network blip */ }
                                        if (popup?.closed) break;
                                        attempts++;
                                    }
                                } catch (e: any) {
                                    showMsg(e.message || 'Failed', 'error');
                                } finally {
                                    feishuPollRef.current = false;
                                    setFeishuBinding(false);
                                }
                            }}
                        >
                            {feishuBinding ? <span className="login-spinner app-layout-account-spinner" /> : (
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M3 4.5L10.5 8.5L14 20.5L21 6L10.5 12.5L3 4.5Z" fill="#3370FF"/><path d="M3 4.5L10.5 12.5L14 20.5L10.5 8.5L3 4.5Z" fill="#1456F0" opacity="0.7"/></svg>
                            )}
                            {t('account.feishuBindBtn', 'Link Feishu Account')}
                        </button>
                    </div>
                <TenantFeishuIdentity onNavigate={onClose} />
                <TenantCompanyIdentity onNavigate={onClose} />
            </div>
        </div>
    );
}

/* ────── Version Display (runtime) ────── */
function VersionDisplay() {
    const [info, setInfo] = useState<{ version?: string; commit?: string }>({});
    useEffect(() => {
        systemApi.getVersion().then(r => setInfo({ version: r.version })).catch(() => {});
    }, []);
    if (!info.version) return null;
    return (
        <div className="app-layout-version">
            v{info.version}
            {info.commit && <span className="app-layout-version-commit"> ({info.commit})</span>}
        </div>
    );
}

export default function Layout() {
    const { t, i18n } = useTranslation();
    const navigate = useNavigate();
    const { user, logout } = useAuthStore();
    const queryClient = useQueryClient();
    const isChinese = isChineseLanguage(i18n.language);
    const [showAccountSettings, setShowAccountSettings] = useState(false);
    const [showAccountMenu, setShowAccountMenu] = useState(false);
    const accountMenuRef = useRef<HTMLDivElement>(null);
    const [showNotifications, setShowNotifications] = useState(false);
    const [notifCategory, setNotifCategory] = useState<string>('all');
    const [selectedNotification, setSelectedNotification] = useState<any | null>(null);

    // Notification polling
    const { data: unreadCount = 0 } = useQuery({
        queryKey: ['notifications-unread'],
        queryFn: async () => {
            const res = await notificationsApi.getUnreadCount().catch(() => ({ unread_count: 0 }));
            return res.unread_count || 0;
        },
        refetchInterval: 30000,
        enabled: !!user,
    });
    const { data: notifications = [], refetch: refetchNotifications } = useQuery({
        queryKey: ['notifications', notifCategory],
        queryFn: () => notificationsApi.list({
            limit: 50,
            ...(notifCategory !== 'all' ? { category: notifCategory } : {}),
        }).catch(() => []),
        enabled: !!user && showNotifications,
    });
    const markAllRead = async () => {
        await notificationsApi.markAllRead();
        queryClient.invalidateQueries({ queryKey: ['notifications-unread'] });
        queryClient.invalidateQueries({ queryKey: ['notifications'] });
    };
    const markOneRead = async (id: string) => {
        await notificationsApi.markRead(id);
        queryClient.invalidateQueries({ queryKey: ['notifications-unread'] });
        queryClient.invalidateQueries({ queryKey: ['notifications'] });
    };
    const handleNotificationClick = async (notification: any) => {
        if (!notification.is_read) {
            await markOneRead(notification.id);
        }
        if (notification.type === 'broadcast' || !notification.link) {
            setSelectedNotification(notification);
            return;
        }
        navigate(notification.link);
        setShowNotifications(false);
    };

    // The colleague list (v3). Desktop with two or more colleagues: a fixed 248px column.
    // One colleague: no sidebar; its content (资料, 新同事, 设置) opens as a panel from the header.
    // Phones: the list is its own full-screen view, reached by the header's back control.
    const location = useLocation();
    const [isCompactSidebar, setIsCompactSidebar] = useState(() => (
        typeof window !== 'undefined' && isCompactSidebarViewport(window.innerWidth)
    ));
    const [isPanelOpen, setIsPanelOpen] = useState(false);
    // The control that opened the panel; focus goes back to it when the panel is dismissed.
    const panelOpenerRef = useRef<HTMLElement | null>(null);
    const returnFocusRef = useRef(false);
    const openPanel = useCallback((opener?: HTMLElement | null) => {
        panelOpenerRef.current = opener ?? null;
        returnFocusRef.current = true;
        setIsPanelOpen(true);
    }, []);
    const closePanel = useCallback(() => setIsPanelOpen(false), []);

    useEffect(() => {
        const media = window.matchMedia(`(max-width: ${COMPACT_SIDEBAR_MAX_WIDTH}px)`);
        const syncViewport = (matches: boolean) => {
            setIsCompactSidebar(matches);
            setIsPanelOpen(false);
        };
        const handleChange = (event: MediaQueryListEvent) => syncViewport(event.matches);
        syncViewport(media.matches);
        media.addEventListener('change', handleChange);
        return () => media.removeEventListener('change', handleChange);
    }, []);

    // Choosing something in the panel (a colleague, 资料, 设置…) closes it. Going somewhere else leaves
    // focus to the new page; a dismissal (Escape, close, a click that stays on this page) gives it back.
    useEffect(() => {
        returnFocusRef.current = false;
        setIsPanelOpen(false);
    }, [location.pathname, location.search, location.hash]);

    useEffect(() => {
        if (isPanelOpen || !returnFocusRef.current) return;
        returnFocusRef.current = false;
        const opener = panelOpenerRef.current;
        panelOpenerRef.current = null;
        if (opener?.isConnected) opener.focus();
    }, [isPanelOpen]);

    // Tenant switching (platform_admin)
    const isPlatformAdmin = user?.role === 'platform_admin';
    // A platform administrator's company context comes only from the canonical
    // stored selection — never a silent default to the admin's home tenant.
    const [currentTenant, setCurrentTenant] = useState(() =>
        localStorage.getItem('current_tenant_id')
        || (isPlatformAdmin ? '' : user?.tenant_id || '')
    );
    const [tenants, setTenants] = useState<{ id: string; name: string; is_active?: boolean }[]>([]);
    // True only after the company inventory answered successfully; an
    // unanswered or failed request must not be presented as "no active
    // company" by the sidebar.
    const [companiesLoaded, setCompaniesLoaded] = useState(false);

    useEffect(() => {
        if (!isPlatformAdmin) {
            const tid = user?.tenant_id || '';
            setCurrentTenant(tid);
            if (tid) localStorage.setItem('current_tenant_id', tid);
            return;
        }
        adminApi.listCompanies().then((companies) => {
            setTenants(companies.map((c) => ({ id: c.id, name: c.name, is_active: c.is_active })));
            setCompaniesLoaded(true);
            // No silent home-tenant write here either: without a stored
            // selection the sidebar selector / company picker is the explicit
            // recovery path, and the server validates every choice.
        }).catch(() => {});
    }, [isPlatformAdmin, user?.tenant_id]);

    const switchTenant = (tenantId: string) => {
        setCurrentTenant(tenantId);
        localStorage.setItem('current_tenant_id', tenantId);
        window.dispatchEvent(new StorageEvent('storage', { key: 'current_tenant_id', newValue: tenantId }));
        queryClient.invalidateQueries({ queryKey: ['agents'] });
        queryClient.invalidateQueries({ queryKey: ['assistant'] });
    };

    // Same-window company selections (e.g. the platform-admin company picker
    // recovery) publish this exact event; follow it so the shell selector, the
    // agents query key, and the X-Tenant-Id channel never disagree. A cleared
    // selection (newValue=null, e.g. removed in another tab) clears the shell
    // the same way the initializer does — a platform admin's home tenant is
    // never revived here.
    useEffect(() => {
        if (!isPlatformAdmin) return;
        const handler = (event: StorageEvent) => {
            if (event.key !== 'current_tenant_id') return;
            const next = event.newValue || (isPlatformAdmin ? '' : user?.tenant_id || '');
            setCurrentTenant((current) => (current === next ? current : next));
        };
        window.addEventListener('storage', handler);
        return () => window.removeEventListener('storage', handler);
    }, [isPlatformAdmin, user?.tenant_id]);

    const { data: agents = [], isPending: agentsPending } = useQuery({
        queryKey: ['agents', currentTenant],
        queryFn: () => agentApi.list(currentTenant || undefined),
        staleTime: 30000,
        refetchInterval: 120000,
    });

    const visibleAgents = useMemo(() => visibleSidebarAgents(agents), [agents]);
    // Until the colleague list has loaded, assume the usual case (a list) so the page does not jump from "no sidebar" to 248px.
    const hasRoster = agentsPending || visibleAgents.length > 1;
    const panelIsOverlay = isCompactSidebar || !hasRoster;
    // "Collapsed" = the panel is not showing. A permanent desktop column never is.
    const isPanelCollapsed = panelIsOverlay && !isPanelOpen;

    // "在办 N · 等你 M": the colleagues whose latest conversation is running or waiting for the member.
    const visibleAgentIds = useMemo(() => new Set(visibleAgents.map((agent) => String(agent.id))), [visibleAgents]);
    const { data: sidebarConversations } = useSidebarConversations(user, currentTenant, visibleAgentIds);
    const assistantAgentId = useAssistantAgentId(user, currentTenant || undefined);
    const { open: openConversation, tasks: delegatedTasks } = useDelegatedTasks(user?.id);
    const inflight = useMemo<ShellContextValue['inflight']>(() => {
        let items: InflightItem[] = [];
        for (const row of sidebarConversations ?? []) {
            if (!visibleAgentIds.has(row.agent_id) || (row.state !== 'running' && row.state !== 'waiting')) continue;
            const agent = visibleAgents.find((candidate) => String(candidate.id) === row.agent_id);
            const isAssistant = wearsAssistantFace(row.agent_id, assistantAgentId, agent?.name); // v3 w8 review: the 在办 list too
            items.push({
                agentId: row.agent_id,
                agentName: isAssistant
                    ? assistantNameForDisplay(agent?.name || '', t('assistant.title')) || t('assistant.title')
                    : assistantNameForViewer({ name: agent?.name || '', agentId: row.agent_id, assistantAgentId, t }),
                isAssistant,
                sessionId: row.session_id,
                state: row.state,
                preview: row.preview,
                lastMessageAt: row.last_message_at,
            });
        }
        // The tasks the open conversation handed to colleagues: one row each, named by the live colleague name when the member has it.
        items = withDelegatedTasks(items, delegatedTasks.map((task) => ({
            agentId: task.agentId,
            // Same viewer-aware rule as every other member surface (g8w): only the viewer's own assistant is 「我的助理」.
            agentName: assistantNameForViewer({
                name: visibleAgents.find((candidate) => String(candidate.id) === task.agentId)?.name || task.agentName,
                agentId: task.agentId, assistantAgentId, t }),
            isAssistant: false,
            sessionId: '',
            taskId: task.taskId,
            childSessionId: task.childSessionId,
            state: 'running' as const,
            preview: task.label,
            lastMessageAt: task.createdAt,
        })), openConversation);
        items.sort((a, b) => Number(b.state === 'waiting') - Number(a.state === 'waiting'));
        return {
            running: items.filter((item) => item.state === 'running').length,
            waiting: items.filter((item) => item.state === 'waiting').length,
            items,
        };
    }, [sidebarConversations, visibleAgentIds, visibleAgents, assistantAgentId, delegatedTasks, openConversation, t]);
    const shell = useMemo<ShellContextValue>(() => ({
        rosterEntry: isCompactSidebar ? (hasRoster ? 'list' : 'menu') : (hasRoster ? null : 'menu'),
        openRoster: openPanel,
        inflight,
    }), [isCompactSidebar, hasRoster, inflight, openPanel]);

    const handleLogout = () => {
        logout();
        navigate('/login');
    };

    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (accountMenuRef.current && !accountMenuRef.current.contains(e.target as Node)) {
                setShowAccountMenu(false);
            }
        };
        if (showAccountMenu) document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, [showAccountMenu]);

    return (
        <ShellContext.Provider value={shell}>
        <div className={`app-layout v3-shell${hasRoster ? '' : ' no-roster'}`}>
            {!isPanelCollapsed && panelIsOverlay && (
                <div className="v3-roster-scrim" onClick={closePanel} aria-hidden="true" />
            )}
            <AppSidebar
                user={user}
                isSidebarCollapsed={isPanelCollapsed}
                onToggleSidebar={closePanel}
                overlay={panelIsOverlay}
                agents={agents}
                agentsLoading={agentsPending}
                tenants={tenants}
                companiesLoaded={companiesLoaded}
                currentTenant={currentTenant}
                onSwitchTenant={switchTenant}
                isChinese={!!isChinese}
                onOpenNotifications={() => {
                    setShowNotifications(v => !v);
                    if (!showNotifications) refetchNotifications();
                }}
                unreadCount={Number(unreadCount) || 0}
                accountMenuRef={accountMenuRef}
                showAccountMenu={showAccountMenu}
                onToggleAccountMenu={() => setShowAccountMenu(v => !v)}
                onCloseAccountMenu={() => setShowAccountMenu(false)}
                onOpenAccountSettings={() => {
                    setShowAccountSettings(true);
                    setShowAccountMenu(false);
                }}
                onLogout={() => {
                    handleLogout();
                    setShowAccountMenu(false);
                }}
                versionDisplay={<VersionDisplay />}
            />

            <NotificationCenter
                isOpen={showNotifications}
                unreadCount={Number(unreadCount) || 0}
                notifications={notifications as any[]}
                notifCategory={notifCategory}
                onSetNotifCategory={setNotifCategory}
                onMarkAllRead={markAllRead}
                onClose={() => setShowNotifications(false)}
                onNotificationClick={handleNotificationClick}
                selectedNotification={selectedNotification}
                onCloseDetail={() => setSelectedNotification(null)}
            />

            {/* While the panel is a dialog, the page behind it cannot be reached by Tab. */}
            <main className="main-content" inert={!isPanelCollapsed && panelIsOverlay}>
                {/* Pages other than a conversation have no header of their own to open the list from. */}
                <RosterOpener className="v3-shell-opener" showLabel />
                <Outlet />
            </main>

            {showAccountSettings && (
                <AccountSettingsModal
                    key={`${user?.id}:${user?.role}:${currentTenant}`}
                    user={user}
                    onClose={() => setShowAccountSettings(false)}
                />
            )}
        </div>
        </ShellContext.Provider>
    );
}
