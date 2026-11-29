import { HTMLAttributes } from 'react';

export type AvatarTone = 'ink' | 1 | 2 | 3 | 4 | 5 | 6;
export type AvatarSize = 'sm' | 'md' | 'lg';

export interface AvatarProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
    /** Stable id of the colleague (agent id). The tone is chosen from it, so it never changes. */
    id: string;
    /** Display name; the avatar shows its first character. */
    name: string;
    size?: AvatarSize;
    /** Force a tone. 'ink' is for "我的助理" only. Omit to derive the tone from `id`. */
    tone?: AvatarTone;
    /** A human, not a colleague: plain disc with an ink initial, no gradient. */
    person?: boolean;
}

/** Stable tone 1..6 for an id (FNV-1a, so the same id gets the same colour on every screen and reload). */
export function avatarToneIndex(id: string): 1 | 2 | 3 | 4 | 5 | 6 {
    let hash = 0x811c9dc5;
    for (let i = 0; i < id.length; i += 1) {
        hash ^= id.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return ((hash % 6) + 1) as 1 | 2 | 3 | 4 | 5 | 6;
}

/** First character of the name as a user sees it (a whole emoji or CJK character, not half a surrogate pair). */
export function avatarInitial(name: string): string {
    const first = Array.from(name.trim())[0];
    return first ? first.toLocaleUpperCase() : '?';
}

/**
 * Round identity avatar (styles/primitives.css .ui-avatar).
 * Decorative by default (aria-hidden): put the name next to it as text. Pass `aria-label` to expose it.
 */
export default function Avatar({
    id,
    name,
    size = 'md',
    tone,
    person = false,
    className,
    ...rest
}: AvatarProps) {
    const classes = ['ui-avatar'];
    if (size !== 'md') classes.push(`ui-avatar-${size}`);
    if (person) classes.push('ui-avatar-person');
    else if (tone === 'ink') classes.push('ui-avatar-ink');
    else classes.push(`ui-avatar-t${tone ?? avatarToneIndex(id)}`);
    if (className) classes.push(className);
    const labelled = rest['aria-label'] !== undefined;
    return (
        <span
            className={classes.join(' ')}
            role={labelled ? 'img' : undefined}
            aria-hidden={labelled ? undefined : true}
            {...rest}
        >
            {avatarInitial(name)}
        </span>
    );
}
