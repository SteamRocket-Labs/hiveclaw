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

/** Longest duty line in characters, counting the ellipsis. */
export const DUTY_MAX_CHARS = 40;

// "你是「名字」，" / "你是“名字”，" / "You are "name", " — a prompt addressing the colleague by its own name.
const QUOTED_SELF_ADDRESS = /^(?:你是|您是|You are)\s*(?:「[^」]*」|『[^』]*』|“[^”]*”|"[^"]*"|《[^》]*》)\s*[，,、：:]?\s*/i;
const AFTER_SELF_ADDRESS = /^\s*[，,、：:]\s*/;
// A sentence ends at 。！？；, a full stop followed by space or the end, or a line break.
const SENTENCE_END = /[。！？!?；;\n]|\.(?=\s|$)/;
const TRAILING_MARKS = /[\s。.；;，,、:：]+$/;

function stripSelfAddress(text: string, name: string): string {
    const quoted = text.match(QUOTED_SELF_ADDRESS);
    if (quoted) return text.slice(quoted[0].length);
    const own = name.trim();
    if (!own) return text;
    for (const lead of ['你是', '您是', 'You are ']) {
        if (!text.startsWith(lead + own)) continue;
        const rest = text.slice(lead.length + own.length);
        const comma = rest.match(AFTER_SELF_ADDRESS);
        if (comma) return rest.slice(comma[0].length);
    }
    return text;
}

function firstSentence(text: string): string {
    // The list endpoint cuts the stored text at 320 characters and ends it with "...": that is a cut, not a stop.
    let rest = text.replace(/\.{3,}$/, '…');
    while (rest) {
        const end = rest.search(SENTENCE_END);
        const sentence = (end === -1 ? rest : rest.slice(0, end)).trim();
        if (sentence) return sentence;
        rest = end === -1 ? '' : rest.slice(end + 1);
    }
    return '';
}

// A long sentence is cut at its last clause break, as long as that keeps enough words to mean something.
const CLAUSE_BREAK = /[，,、；;：:][^，,、；;：:]*$/;
const MIN_CLAUSE_CHARS = 10;

function oneLine(text: string): string {
    const chars = Array.from(text.replace(TRAILING_MARKS, ''));
    if (chars.length <= DUTY_MAX_CHARS) return chars.join('');
    const head = chars.slice(0, DUTY_MAX_CHARS - 1).join('');
    const clause = head.search(CLAUSE_BREAK);
    return `${(clause >= MIN_CLAUSE_CHARS ? head.slice(0, clause) : head).replace(TRAILING_MARKS, '')}…`;
}

export function agentDuty(agent: DutySource): string {
    const bio = (agent.bio || '').split('\n').map((line) => line.trim()).find(Boolean);
    if (bio) return oneLine(bio.replace(/\s+/g, ' '));
    const role = stripSelfAddress((agent.role_description || '').trim(), agent.name || '');
    return oneLine(firstSentence(role.replace(/[ \t]+/g, ' ')));
}
