import { HTMLAttributes, ReactNode } from 'react';
import { graphemes } from '../../utils/graphemes';

export type AvatarTone = 'ink' | 1 | 2 | 3 | 4 | 5 | 6;
export type AvatarSize = 'sm' | 'md' | 'lg';
/** The twelve shapes a colleague can wear. The hexagon is not one of them: it is only the ink tone's. */
export type AvatarGlyph = 'bars' | 'scan' | 'wave' | 'diamond' | 'spark' | 'grid' | 'zap' | 'bookmark' | 'shield' | 'book' | 'eye' | 'plug';

export interface AvatarProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
    /** Stable id of the colleague (agent id). The tone and the shape are chosen from it, so they never change. */
    id: string;
    /** Display name. A colleague is drawn as a shape, so it only supplies the initial of a `person`. */
    name: string;
    size?: AvatarSize;
    /** Force a tone. 'ink' is for "我的助理" only and draws the solid hexagon. Omit to derive the tone from `id`. */
    tone?: AvatarTone;
    /** A human, not a colleague: plain disc with an ink initial, no gradient, no shape. */
    person?: boolean;
}

function idHash(id: string): number {
    let hash = 0x811c9dc5;
    for (let i = 0; i < id.length; i += 1) {
        hash ^= id.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash;
}

/** Stable tone 1..6 for an id (FNV-1a, so the same id gets the same colour on every screen and reload). */
export function avatarToneIndex(id: string): 1 | 2 | 3 | 4 | 5 | 6 {
    return ((idHash(id) % 6) + 1) as 1 | 2 | 3 | 4 | 5 | 6;
}

// Solid shapes first, then line shapes. Paths: the first six are the prototype's own (design.html GLYPH); the
// others are Lucide (ISC licence). Line shapes take their weight from `.ui-avatar svg` (primitives.css).
const SOLID = { fill: 'currentColor', stroke: 'none' } as const;
const GLYPHS: Record<AvatarGlyph, ReactNode> = {
    bars: <><rect x="4.8" y="11" width="3.6" height="8.4" rx="1.3" {...SOLID} /><rect x="10.2" y="4.6" width="3.6" height="14.8" rx="1.3" {...SOLID} /><rect x="15.6" y="8.2" width="3.6" height="11.2" rx="1.3" {...SOLID} /></>,
    diamond: <path d="M12 3.4 19.2 12 12 20.6 4.8 12z" {...SOLID} />,
    spark: <path d="M12 3c.9 5.4 3.6 8.1 9 9-5.4.9-8.1 3.6-9 9-.9-5.4-3.6-8.1-9-9 5.4-.9 8.1-3.6 9-9z" {...SOLID} />,
    grid: <><rect x="4.6" y="4.6" width="6.4" height="6.4" rx="1.8" {...SOLID} /><rect x="13" y="4.6" width="6.4" height="6.4" rx="1.8" {...SOLID} /><rect x="4.6" y="13" width="6.4" height="6.4" rx="1.8" {...SOLID} /><rect x="13" y="13" width="6.4" height="6.4" rx="1.8" {...SOLID} /></>,
    zap: <path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z" {...SOLID} />,
    bookmark: <path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z" {...SOLID} />,
    scan: <><circle cx="10.6" cy="10.6" r="5.4" strokeWidth="2.6" /><path d="M14.8 14.8 19.2 19.2" strokeWidth="2.8" /></>,
    wave: <path d="M3.4 13.6c2.7-5.2 5.6 5.2 8.6 0s5.9-5.2 8.6 0" strokeWidth="2.6" />,
    shield: <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />,
    book: <><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" /><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" /></>,
    eye: <><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" /><circle cx="12" cy="12" r="3" /></>,
    plug: <><path d="M12 22v-5" /><path d="M9 8V2" /><path d="M15 8V2" /><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" /></>,
};
const GLYPH_KEYS = Object.keys(GLYPHS) as AvatarGlyph[];
const HEX = <path d="M12 3.4l7.4 4.3v8.6L12 20.6l-7.4-4.3V7.7z" {...SOLID} />;

/** Stable shape for an id. Uses the part of the hash the tone does not, so a tone is not tied to one shape. */
export function avatarGlyph(id: string): AvatarGlyph {
    return GLYPH_KEYS[Math.floor(idHash(id) / 6) % GLYPH_KEYS.length];
}

/**
 * The first character of a name as a user sees it (a whole emoji sequence, flag or CJK character, not a piece of one),
 * skipping a system prefix like "[E2E]" and any other leading mark, so it is never "[".
 */
export function avatarInitial(name: string): string {
    const unprefixed = name.replace(/^(?:\s*(?:\[[^\]]*\]|【[^】]*】))+/, '');
    const first = graphemes(unprefixed).find((char) => /[\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(char));
    return first ? first.toLocaleUpperCase() : '?';
}

/**
 * Round identity avatar (styles/primitives.css .ui-avatar): a colleague is a shape on an identity-colour gradient,
 * "我的助理" (tone ink) the solid hexagon, a person their initial.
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
    const glyph = person ? null : tone === 'ink' ? 'hex' : avatarGlyph(id);
    return (
        <span
            className={classes.join(' ')}
            role={labelled ? 'img' : undefined}
            aria-hidden={labelled ? undefined : true}
            data-glyph={glyph ?? undefined}
            {...rest}
        >
            {glyph ? (
                <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">{glyph === 'hex' ? HEX : GLYPHS[glyph]}</svg>
            ) : avatarInitial(name)}
        </span>
    );
}
