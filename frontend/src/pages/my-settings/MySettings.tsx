import { useMemo } from 'react';
import { useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../../stores';
import SettingsPlaceShell, { type PlaceNavEntry } from './SettingsPlaceShell';
import AccountSection from './AccountSection';
import DisplaySection from './DisplaySection';
import ConnectionsSection from './ConnectionsSection';
import VaultSection from './VaultSection';
import LocalConnectSection from './LocalConnectSection';
import AlwaysAllowSection from './AlwaysAllowSection';
import ScheduledSection from './ScheduledSection';

export type MySettingsSectionId =
  | 'account'
  | 'display'
  | 'connections'
  | 'vault'
  | 'local'
  | 'always-allow'
  | 'scheduled';

const VALID_SECTIONS = new Set<MySettingsSectionId>([
  'account',
  'display',
  'connections',
  'vault',
  'local',
  'always-allow',
  'scheduled',
]);

export function resolveMySettingsSection(raw?: string): MySettingsSectionId {
  if (raw && VALID_SECTIONS.has(raw as MySettingsSectionId)) {
    return raw as MySettingsSectionId;
  }
  return 'account';
}

export default function MySettings() {
  const { t } = useTranslation();
  const { section: rawSection } = useParams<{ section?: string }>();
  const user = useAuthStore((state) => state.user);

  const activeSection = resolveMySettingsSection(rawSection);
  const isAdmin = user?.role === 'org_admin' || user?.role === 'platform_admin';

  const subtitle = useMemo(() => {
    const parts = [user?.display_name || user?.username, user?.tenant_name].filter(Boolean);
    return parts.join(' · ');
  }, [user?.display_name, user?.username, user?.tenant_name]);

  const navItems = useMemo<PlaceNavEntry[]>(() => {
    const base: PlaceNavEntry[] = [
      { kind: 'link', key: 'account', to: '/settings/account', icon: 'user', label: t('v3Settings.nav.account', '账户'), active: activeSection === 'account' },
      { kind: 'link', key: 'display', to: '/settings/display', icon: 'eye', label: t('v3Settings.nav.display', '显示'), active: activeSection === 'display' },
      { kind: 'link', key: 'connections', to: '/settings/connections', icon: 'plug', label: t('v3Settings.nav.connections', '连接'), active: activeSection === 'connections' },
      { kind: 'link', key: 'vault', to: '/settings/vault', icon: 'key', label: t('v3Settings.nav.vault', '保险箱'), active: activeSection === 'vault' },
      { kind: 'link', key: 'local', to: '/settings/local', icon: 'laptop', label: t('v3Settings.nav.local', '本机连接'), active: activeSection === 'local' },
      { kind: 'link', key: 'always-allow', to: '/settings/always-allow', icon: 'shield', label: t('v3Settings.nav.alwaysAllow', '以后都允许'), active: activeSection === 'always-allow' },
      { kind: 'link', key: 'scheduled', to: '/settings/scheduled', icon: 'cal', label: t('v3Settings.nav.scheduled', '定时任务'), active: activeSection === 'scheduled' },
    ];
    if (isAdmin) {
      base.push(
        { kind: 'gap', key: 'admin-gap' },
        { kind: 'label', key: 'admin-label', text: t('v3Settings.adminOnlyLabel', '管理员才看得到') },
        { kind: 'link', key: 'admin-console', to: '/enterprise/users', icon: 'building', label: t('v3Settings.companyConsole', '公司后台'), active: false },
      );
    }
    return base;
  }, [activeSection, isAdmin, t]);

  return (
    <SettingsPlaceShell
      ariaLabel={t('v3Settings.title', '设置')}
      backTo="/"
      backLabel={t('v3Settings.backToConversation', '回到对话')}
      title={t('v3Settings.title', '设置')}
      subtitle={subtitle}
      navLabel={t('v3Settings.navLabel', '设置分区')}
      navItems={navItems}
    >
      {activeSection === 'account' && <AccountSection />}
      {activeSection === 'display' && <DisplaySection />}
      {activeSection === 'connections' && <ConnectionsSection />}
      {activeSection === 'vault' && <VaultSection />}
      {activeSection === 'local' && <LocalConnectSection />}
      {activeSection === 'always-allow' && <AlwaysAllowSection />}
      {activeSection === 'scheduled' && <ScheduledSection />}
    </SettingsPlaceShell>
  );
}
