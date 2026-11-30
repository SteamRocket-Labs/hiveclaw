/**
 * Split text into the characters a reader sees: an emoji with a skin tone, a ZWJ family, a flag or a character with
 * a variation selector is one item, not several code points. Falls back to code points where the browser has no
 * Intl.Segmenter (older Safari/Firefox); a cut then can still split such a sequence, which only looks odd.
 */
const segmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

export function graphemes(text: string): string[] {
    return segmenter ? Array.from(segmenter.segment(text), (part) => part.segment) : Array.from(text);
}
