import { KeyboardEvent, ReactNode, useId, useRef } from 'react';
import CountBadge from './CountBadge';

export interface TabItem<T extends string> {
    value: T;
    label: ReactNode;
    /** Pending items waiting for the user; shown as a honey CountBadge, hidden at 0. */
    count?: number;
    disabled?: boolean;
}

export interface TabsProps<T extends string> {
    items: TabItem<T>[];
    value: T;
    onChange: (value: T) => void;
    'aria-label'?: string;
    className?: string;
    /** The active panel. Rendered in a role=tabpanel wired to its tab; omit to render your own panel. */
    children?: ReactNode;
    panelClassName?: string;
}

/**
 * Segmented tabs: role=tablist/tab/tabpanel, roving tabindex,
 * Left/Right/Home/End move and select (automatic activation).
 */
export default function Tabs<T extends string>({
    items,
    value,
    onChange,
    'aria-label': ariaLabel,
    className,
    children,
    panelClassName,
}: TabsProps<T>) {
    const base = useId();
    const listRef = useRef<HTMLDivElement>(null);
    const tabId = (v: string) => `${base}-tab-${v}`;
    const panelId = `${base}-panel`;
    const enabled = items.filter((item) => !item.disabled);

    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        const at = enabled.findIndex((item) => item.value === value);
        let next = -1;
        if (event.key === 'ArrowRight') next = (at + 1) % enabled.length;
        else if (event.key === 'ArrowLeft') next = (at - 1 + enabled.length) % enabled.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = enabled.length - 1;
        if (next < 0 || enabled.length === 0) return;
        event.preventDefault();
        const target = enabled[next];
        onChange(target.value);
        listRef.current?.querySelector<HTMLElement>(`[id="${tabId(target.value)}"]`)?.focus();
    };

    const classes = ['ui-tabs'];
    if (className) classes.push(className);
    const hasPanel = children !== undefined && children !== null;
    return (
        <>
            <div ref={listRef} className={classes.join(' ')} role="tablist" aria-label={ariaLabel} onKeyDown={onKeyDown}>
                {items.map((item) => {
                    const selected = item.value === value;
                    return (
                        <button
                            key={item.value}
                            id={tabId(item.value)}
                            type="button"
                            role="tab"
                            className="ui-tab"
                            aria-selected={selected}
                            aria-controls={hasPanel && selected ? panelId : undefined}
                            tabIndex={selected ? 0 : -1}
                            disabled={item.disabled}
                            onClick={() => onChange(item.value)}
                        >
                            {item.label}
                            {item.count !== undefined && <CountBadge count={item.count} />}
                        </button>
                    );
                })}
            </div>
            {hasPanel && (
                <div
                    id={panelId}
                    role="tabpanel"
                    aria-labelledby={tabId(value)}
                    tabIndex={0}
                    className={['ui-tabpanel', panelClassName].filter(Boolean).join(' ')}
                >
                    {children}
                </div>
            )}
        </>
    );
}
