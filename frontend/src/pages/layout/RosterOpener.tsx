import { IconChevronLeft, IconLayoutSidebar } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { useShell } from './shellContext';

/**
 * The control that opens the colleague list (phones) or the side panel (one colleague, or none).
 * The conversation header and the bar above every other page share it, so a page never
 * strands the member without 资料, 新同事, 设置 or the account menu. Renders nothing when the list is docked.
 */
export default function RosterOpener({ className = '', showLabel = false }: { className?: string; showLabel?: boolean }) {
  const { t } = useTranslation();
  const shell = useShell();
  if (!shell?.rosterEntry) return null;
  return (
    <button
      type="button"
      className={`ui-icon-btn ${className} is-${shell.rosterEntry}`.replace(/\s+/g, ' ').trim()}
      onClick={(event) => shell.openRoster(event.currentTarget)}
      aria-label={shell.rosterEntry === 'list' ? t('v3Shell.backToList', 'Back to colleagues') : t('v3Shell.openMenu', 'Open sidebar')}
    >
      {shell.rosterEntry === 'list'
        ? <IconChevronLeft size={19} stroke={1.75} aria-hidden="true" />
        : <IconLayoutSidebar size={17} stroke={1.75} aria-hidden="true" />}
      {/* On a page that has its own back control, a word tells this one apart (it goes to the colleague list). */}
      {showLabel && shell.rosterEntry === 'list' && <span>{t('v3Shell.rosterLabel', 'Colleagues')}</span>}
    </button>
  );
}
