import { HTMLAttributes } from 'react';

export interface CountBadgeProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
    /** How many things wait for the user. Renders nothing at 0 or below. */
    count: number;
    /** Shown as "99+" above this. */
    max?: number;
}

/**
 * Honey count badge: ONLY for things that wait for the user (pending approvals, questions).
 * Never use it for totals, unread chatter or neutral numbers; use Badge for those.
 * It is a filled shape, so it reads as a badge even without its colour.
 */
export default function CountBadge({ count, max = 99, className, ...rest }: CountBadgeProps) {
    if (!(count > 0)) return null;
    const classes = ['ui-count-badge'];
    if (className) classes.push(className);
    return (
        <span className={classes.join(' ')} {...rest}>
            {count > max ? `${max}+` : count}
        </span>
    );
}
