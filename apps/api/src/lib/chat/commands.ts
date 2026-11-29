// How the server phrases a stored chat command, such as a built-in emote or /me, and what the search indexes keep of
// a message. A stored emote is phrased again for each reader by formatEmoteForViewer, which names each person in it
// as the browser shows them, and searchableMessageText is the text the indexes keep, with each person in it named by
// searchablePerson. The chat room and the Drive content search call these.

import { BUILT_IN_EMOTES } from '@workspace/lib/chat/built-in-emotes';
import type { ChatMessage } from '@workspace/lib/types/chat';
import type { Caller } from '@workspace/lib/types/drive-access';
import { isReference } from '@workspace/lib/types/drive-access';
import type { Reference } from '@workspace/lib/types/owner';
import { parseReference } from '@workspace/lib/types/owner';
import { EMAIL_FIND_REGEX } from '@workspace/lib/validation';
import { referenceLabel, resolveReference } from '../user/references';

// A built-in emote is stored as `$key` or `$key:<target>`; any other emote is the text a /me typed.
export function builtInEmote(content: string): { key: string; target?: string } | null {
    if (!content.startsWith('$')) return null;
    const raw = content.slice(1);
    const colonIdx = raw.indexOf(':');
    const key = colonIdx > 0 ? raw.slice(0, colonIdx) : raw;
    if (!BUILT_IN_EMOTES[key]) return null;
    return colonIdx > 0 ? { key, target: raw.slice(colonIdx + 1) } : { key };
}

// The sentence names a member by name and an address as it is, which the chat client shows as a name you can hover.
// A search index names them its own way.
export async function formatEmoteForViewer(
    content: string,
    author: Reference,
    viewer?: Caller,
    nameOf: (value: string) => Promise<string> = referenceLabel,
): Promise<string> {
    const name = await nameOf(author);
    const isViewer = (value: string) => {
        const parsed = parseReference(value);
        return viewer !== undefined && parsed !== null && isReference(parsed.ref, viewer);
    };
    if (!content.startsWith('$')) return `${name} ${content}`;

    const emote = builtInEmote(content);
    const definition = emote && BUILT_IN_EMOTES[emote.key];
    if (!emote || !definition) return `${name} does something mysterious.`;

    if (emote.target) {
        const target = await nameOf(emote.target);
        if (isViewer(author))
            return (definition.targetedFirstPerson ?? `You emote at ${target}.`).replace('{target}', target);
        if (isViewer(emote.target))
            return (definition.targetedSecondPerson ?? `${name} emotes at you.`).replace('{name}', name);
        return (definition.targetedThirdPerson ?? `${name} emotes at ${target}.`)
            .replace('{name}', name)
            .replace('{target}', target);
    }

    if (isViewer(author)) return definition.firstPerson ?? `You do something.`;
    return (definition.thirdPerson ?? `${name} does something.`).replace('{name}', name);
}

// How every search index names a person: the name of the account behind the reference with its address after it,
// so a search finds them by either. Anyone else reads as the browser shows them, such as a former member or an
// address no guest holds, and so does a failed lookup: it is logged, and the text is still indexed.
export async function searchablePerson(value: string): Promise<string> {
    try {
        const parsed = parseReference(value);
        const [account] = parsed ? await resolveReference(parsed.ref) : [];
        const name = account?.name.trim();
        return account && name ? `${name} (${account.email})` : await referenceLabel(value);
    } catch (error) {
        console.error(`Failed to look up ${value} for the search index:`, error);
        return value;
    }
}

// What every search indexes for a stored message: the text a bystander reads, each person in it named by
// searchablePerson. A built-in emote is its third-person sentence, not its key, and each address typed in a /me
// text keeps its place and gains the name before it. Whispers never get here (SEARCHABLE_MESSAGES).
export async function searchableMessageText(
    message: Pick<ChatMessage, 'type' | 'content' | 'author'>,
): Promise<string> {
    if (message.type !== 'emote') return message.content;
    if (message.content.startsWith('$')) {
        return formatEmoteForViewer(message.content, message.author, undefined, searchablePerson);
    }
    const people = await Promise.all((message.content.match(EMAIL_FIND_REGEX) ?? []).map(searchablePerson));
    const text = message.content.replace(EMAIL_FIND_REGEX, () => people.shift() ?? '');
    return `${await searchablePerson(message.author)} ${text}`;
}
