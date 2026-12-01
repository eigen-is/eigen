// What the search indexes keep of a chat message: the text a bystander reads, with each person it names, by a
// mention token or in an emote, as their name. A name never carries the person's address, so a member's last address
// stays out of an index that outlives their account. The search indexes call these, such as a document's comment
// index and the Drive content search.

import { emoteSentence } from '@workspace/lib/chat/format-preview';
import type { ChatMessage } from '@workspace/lib/types/chat';
import type { Reference } from '@workspace/lib/types/owner';
import { personLabel } from '@workspace/lib/types/public';
import { findMentions, mentionsAsText } from '@workspace/lib/validation';
import { lookUpReference } from '../user/references';

// A chat names few people many times, so one indexing run looks each of them up once.
export function searchNames(): (ref: Reference) => Promise<string> {
    const names = new Map<Reference, Promise<string>>();
    return (ref) => {
        let name = names.get(ref);
        if (!name) {
            name = lookUpReference(ref).then(personLabel);
            names.set(ref, name);
        }
        return name;
    };
}

// A built-in emote is its third-person sentence, not its key. Whispers never get here (SEARCHABLE_MESSAGES).
export async function searchableMessageText(
    message: Pick<ChatMessage, 'type' | 'content' | 'author'>,
    nameOf: (ref: Reference) => Promise<string>,
): Promise<string> {
    const text =
        message.type === 'emote' ? emoteSentence(message.content, message.author, () => false) : message.content;
    const refs = [...new Set(findMentions(text).map((mention) => mention.ref))];
    const names = Object.fromEntries(await Promise.all(refs.map(async (ref) => [ref, await nameOf(ref)] as const)));
    return mentionsAsText(text, (ref) => names[ref]);
}
