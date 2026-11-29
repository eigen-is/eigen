// How a stored chat message reads, for a chat and its previews alike. emoteSentence phrases an emote, such as
// `$wave:<reference>` or a /me text, for one reader with its people as mention tokens: the server writes it into the
// messages a chat lists, and formatChatPreview into a preview, such as the bell's, a toast or a history row, which
// names the actor already. A preview shows each token as the name its caller has looked up; it looks nobody up.

import type { Reference } from '../../types/owner';
import { parseReference } from '../../types/owner';
import { findMentions, formatMention, mentionsAsText } from '../../validation';
import { BUILT_IN_EMOTES } from './built-in-emotes';

type FormatChatPreviewOpts = {
    nameOf: (ref: Reference) => string | undefined;
    viewer?: Reference;
};

// A built-in emote is stored as `$key` or `$key:<target>`; any other emote is the text a /me typed.
export function builtInEmote(content: string): { key: string; target?: string } | null {
    if (!content.startsWith('$')) return null;
    const raw = content.slice(1);
    const colonIdx = raw.indexOf(':');
    const key = colonIdx > 0 ? raw.slice(0, colonIdx) : raw;
    if (!BUILT_IN_EMOTES[key]) return null;
    return colonIdx > 0 ? { key, target: raw.slice(colonIdx + 1) } : { key };
}

// With no author the sentence leaves the actor out. An old emote's target may be an address as it was typed, which
// is no reference and stays as typed.
export function emoteSentence(
    content: string,
    author: Reference | null,
    isViewer: (ref: Reference) => boolean,
): string {
    const actor = author && formatMention(author);
    const emote = builtInEmote(content);
    if (!emote) {
        const action = content.startsWith('$') ? 'does something mysterious.' : content;
        return actor ? `${actor} ${action}` : action;
    }
    const definition = BUILT_IN_EMOTES[emote.key];
    const ownEmote = author !== null && isViewer(author);
    // A guest's address may hold `$&`, which a replacement string reads as a pattern, so a person goes in by function.
    const withActor = (sentence: string) =>
        actor
            ? sentence.replace('{name}', () => actor)
            : sentence.replace("{name}'s", 'their').replace('{name} ', '').replace('{name}', '');

    if (emote.target === undefined) {
        if (ownEmote) return definition.firstPerson ?? 'You do something.';
        return withActor(definition.thirdPerson ?? '{name} does something.');
    }
    const parsed = parseReference(emote.target);
    const target = parsed ? formatMention(parsed.ref) : emote.target;
    if (ownEmote) return (definition.targetedFirstPerson ?? 'You emote at {target}.').replace('{target}', () => target);
    if (parsed && isViewer(parsed.ref)) return withActor(definition.targetedSecondPerson ?? '{name} emotes at you.');
    return withActor(
        (definition.targetedThirdPerson ?? '{name} emotes at {target}.').replace('{target}', () => target),
    );
}

// A token whose name has not come yet reads as someone, and an address names itself.
export function formatChatPreview(text: string, opts: FormatChatPreviewOpts): string {
    return mentionsAsText(
        withTokens(text, opts.viewer),
        (ref) => opts.nameOf(ref) ?? (parseReference(ref)?.kind === 'email' ? ref : 'someone'),
    );
}

// The people a preview names, for its caller to look up first.
export function peopleInChatPreview(text: string): Reference[] {
    return findMentions(withTokens(text, undefined)).map((mention) => mention.ref);
}

// Only a built-in emote is the wire form; a message that merely starts with `$`, such as "$5 for coffee", stays text.
function withTokens(text: string, viewer: Reference | undefined): string {
    return builtInEmote(text) ? emoteSentence(text, null, (ref) => ref === viewer) : text;
}
