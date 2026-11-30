import { graphemes } from './graphemes';

/**
 * One short line saying what a colleague does, for the conversation header, the hire card, the settings page and
 * the admin list.
 *
 * Backend fields (backend/app/models/agent.py, hr.py, hr_provisioning_runner.py): `role_description` holds the text
 * the colleague is briefed with. The hire flow writes the whole generated prompt there ("你是「<name>」，面向…") and
 * never writes `bio`, the model's short-text field. So this takes `bio` when it is set and otherwise presents the
 * first sentence of `role_description`. It only ever selects and trims stored text; it never writes new words.
 */
export interface DutySource {
    name?: string | null;
    role_description?: string | null;
    bio?: string | null;
}

/** Longest duty line in characters as the eye counts them (an emoji is one), counting the ellipsis. */
export const DUTY_MAX_CHARS = 40;

// "你是「名字」，" / "你是“名字”：" / "You are "name"." — a prompt addressing the colleague by its own name. The closing
// quote must be followed by a separator or the end of the sentence, so 「你是「销售」团队的…」 is left alone.
const QUOTED_SELF_ADDRESS = /^(?:你是|您是|You are)\s*(?:「[^」]*」|『[^』]*』|“[^”]*”|"[^"]*"|《[^》]*》)\s*(?:[，,、：:]\s*|(?=[。！？!?\n]|\.(?:\s|$)|$))/i;
const AFTER_SELF_ADDRESS = /^\s*[，,、：:]\s*/;
// A leading list number, bullet or Markdown heading mark is formatting, not part of the duty ("3.5" is a number).
const LEADING_MARKER = /^(?:#{1,6}\s+|[-*•]\s+|\d{1,3}[.)）]\s+|\d{1,3}、\s*)/;
const SENTENCE_STOP = /[。！？!?；;\n]|\.(?=\s|$)/g;
// A full stop after these belongs to the word, not to the end of the sentence: "Dr.", "U.S.", "e.g.".
const ABBREVIATION = /^(?:dr|mr|mrs|ms|prof|sr|jr|vs|inc|ltd|co|st|(?:[a-z]\.)+[a-z])$/i;
const TRAILING_MARKS = /[\s。.；;，,、:：]+$/;

function stripSelfAddress(text: string, name: string): string {
    const quoted = text.match(QUOTED_SELF_ADDRESS);
    if (quoted) return text.slice(quoted[0].length);
    const own = name.trim();
    if (!own) return text;
    for (const lead of ['你是', '您是', 'You are ']) {
        const address = lead + own;
        if (text.slice(0, address.length).toLowerCase() !== address.toLowerCase()) continue;
        const comma = text.slice(address.length).match(AFTER_SELF_ADDRESS);
        if (comma) return text.slice(address.length + comma[0].length);
    }
    return text;
}

function sentenceEnd(text: string): number {
    for (const stop of text.matchAll(SENTENCE_STOP)) {
        const word = text.slice(0, stop.index).match(/[A-Za-z.]+$/)?.[0] ?? '';
        if (stop[0] !== '.' || !ABBREVIATION.test(word)) return stop.index;
    }
    return -1;
}

function firstSentence(text: string): string {
    // The list endpoint cuts the stored text at 320 characters and ends it with "...": that is a cut, not a stop.
    let rest = text.replace(/\.{3,}$/, '…');
    while (rest) {
        const end = sentenceEnd(rest);
        const sentence = (end === -1 ? rest : rest.slice(0, end)).trim();
        if (sentence) return sentence;
        rest = end === -1 ? '' : rest.slice(end + 1);
    }
    return '';
}

// A long sentence is cut at its last clause break, as long as that keeps enough words to mean something; failing
// that, Latin text is cut at its last space so a word is not chopped; failing that, at the limit.
const CLAUSE_BREAK = /[，,、；;：:][^，,、；;：:]*$/;
const MIN_CLAUSE_CHARS = 10;
const WORD_CHAR = /^[A-Za-z0-9]$/;

function oneLine(text: string): string {
    const chars = graphemes(text.replace(TRAILING_MARKS, ''));
    if (chars.length <= DUTY_MAX_CHARS) return chars.join('');
    const head = chars.slice(0, DUTY_MAX_CHARS - 1).join('');
    const clause = head.search(CLAUSE_BREAK);
    const midWord = WORD_CHAR.test(chars[DUTY_MAX_CHARS - 2]) && WORD_CHAR.test(chars[DUTY_MAX_CHARS - 1]);
    const space = head.lastIndexOf(' ');
    const cut = clause >= MIN_CLAUSE_CHARS ? clause : midWord && space > 0 ? space : head.length;
    return `${head.slice(0, cut).replace(TRAILING_MARKS, '')}…`;
}

export function agentDuty(agent: DutySource): string {
    const bio = (agent.bio || '').split('\n').map((line) => line.trim()).find(Boolean);
    if (bio) return oneLine(bio.replace(/\s+/g, ' '));
    const role = (agent.role_description || '').trim().replace(LEADING_MARKER, '');
    return oneLine(firstSentence(stripSelfAddress(role, agent.name || '').replace(/[ \t]+/g, ' ')));
}
