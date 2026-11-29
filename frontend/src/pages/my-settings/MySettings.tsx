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
      { kind: 'link', key: 'account', to: '/settings/account', icon: 'user', label: t('v3Settings.nav.account', 'Account'), active: activeSection === 'account' },
      { kind: 'link', key: 'display', to: '/settings/display', icon: 'eye', label: t('v3Settings.nav.display', 'Display'), active: activeSection === 'display' },
      { kind: 'link', key: 'connections', to: '/settings/connections', icon: 'plug', label: t('v3Settings.nav.connections', 'Connections'), active: activeSection === 'connections' },
      { kind: 'link', key: 'vault', to: '/settings/vault', icon: 'key', label: t('v3Settings.nav.vault', 'Vault'), active: activeSection === 'vault' },
      { kind: 'link', key: 'local', to: '/settings/local', icon: 'laptop', label: t('v3Settings.nav.local', 'Local connection'), active: activeSection === 'local' },
      { kind: 'link', key: 'always-allow', to: '/settings/always-allow', icon: 'shield', label: t('v3Settings.nav.alwaysAllow', 'Always allow'), active: activeSection === 'always-allow' },
      { kind: 'link', key: 'scheduled', to: '/settings/scheduled', icon: 'cal', label: t('v3Settings.nav.scheduled', 'Scheduled tasks'), active: activeSection === 'scheduled' },
    ];
    if (isAdmin) {
      base.push(
        { kind: 'gap', key: 'admin-gap' },
        { kind: 'label', key: 'admin-label', text: t('v3Settings.adminOnlyLabel', 'Admins only') },
        { kind: 'link', key: 'admin-console', to: '/enterprise/users', icon: 'building', label: t('v3Settings.companyConsole', 'Company console'), active: false },
      );
    }
    return base;
  }, [activeSection, isAdmin, t]);

  return (
    <SettingsPlaceShell
      ariaLabel={t('v3Settings.title', 'Settings')}
      backTo="/"
      backLabel={t('v3Settings.backToConversation', 'Back to conversation')}
      title={t('v3Settings.title', 'Settings')}
      subtitle={subtitle}
      navLabel={t('v3Settings.navLabel', 'Settings sections')}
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
