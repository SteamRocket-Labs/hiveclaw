import { useEffect, useRef, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { SettingsIcon, type SettingsIconName } from './settingsIcons';
import './settingsPlace.css';

export type PlaceNavEntry =
  | { kind: 'link'; key: string; to: string; icon: SettingsIconName; label: string; active?: boolean }
  | { kind: 'gap'; key: string }
  | { kind: 'label'; key: string; text: string };

export interface SettingsPlaceShellProps {
  ariaLabel: string;
  backTo: string;
  backLabel: string;
  lead?: ReactNode;
  title: string;
  subtitle?: string;
  tools?: ReactNode;
  navLabel: string;
  navItems: PlaceNavEntry[];
  children: ReactNode;
}

export default function SettingsPlaceShell({
  ariaLabel,
  backTo,
  backLabel,
  lead,
  title,
  subtitle,
  tools,
  navLabel,
  navItems,
  children,
}: SettingsPlaceShellProps) {
  const navRef = useRef<HTMLElement>(null);
  const activeKey = navItems.find((item) => item.kind === 'link' && item.active)?.key;

  useEffect(() => {
    const nav = navRef.current;
    if (!nav || nav.scrollWidth <= nav.clientWidth) return;
    const current = nav.querySelector<HTMLElement>('[aria-current="page"]');
    if (!current) return;
    const target =
      current.offsetLeft - (nav.clientWidth - current.offsetWidth) / 2;
    nav.scrollLeft = Math.max(0, target);
  }, [activeKey]);

  return (
    <main className="v3-place" aria-label={ariaLabel}>
      <header className="v3-pl-head">
        <Link className="ui-icon-btn" to={backTo} aria-label={backLabel}>
          <SettingsIcon name="back" />
        </Link>
        {lead}
        <span className="v3-pl-title">
          <b>{title}</b>
          {subtitle ? <span className="v3-meta">{subtitle}</span> : null}
        </span>
        {tools ? <span className="v3-pl-tools">{tools}</span> : null}
      </header>

      <div className="v3-pl-body">
        <nav ref={navRef} className="v3-pl-nav" aria-label={navLabel}>
          {navItems.map((item) => {
            if (item.kind === 'gap') {
              return <span key={item.key} className="v3-nav-gap" aria-hidden="true" />;
            }
            if (item.kind === 'label') {
              return (
                <div key={item.key} className="v3-nav-label">
                  {item.text}
                </div>
              );
            }
            return (
              <Link
                key={item.key}
                to={item.to}
                aria-current={item.active ? 'page' : undefined}
              >
                <SettingsIcon name={item.icon} />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="v3-pl-main">
          <div className="v3-pl-col">{children}</div>
        </div>
      </div>
    </main>
  );
}
