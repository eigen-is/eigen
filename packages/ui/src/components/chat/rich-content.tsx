// A chat message's text as it is shown, such as in a chat or a comment thread: each mention token as "@" and the name
// of the person it names, with a card of who they are, and each web address as a link. An emote's sentence, such as
// "Anna thanks Ada.", names its people without the "@". An address in the text is
// plain text, so an old message never shows today's holder of an address it names. Tokens are read first, so the `<`
// and `>` around one are never part of a link.

import { findMentions } from '@workspace/lib/validation';
import type { ReactNode } from 'react';
import { UserNameCard } from '../user/user-name-card';

// Matches http(s) URLs, trimming trailing punctuation.
const URL_REGEX = /https?:\/\/[^\s<>'")\]]+[^\s<>'")\].,;:!?]/g;

export function RichContent({
    text,
    className,
    plainNames = false,
}: {
    text: string;
    className?: string;
    plainNames?: boolean;
}) {
    const parts: ReactNode[] = [];
    let at = 0;
    for (const mention of findMentions(text)) {
        parts.push(...linked(text.slice(at, mention.start), at));
        parts.push(
            <span key={mention.start} className="cursor-default font-medium">
                {!plainNames && '@'}
                <UserNameCard reference={mention.ref} />
            </span>,
        );
        at = mention.end;
    }
    parts.push(...linked(text.slice(at), at));
    return <p className={className}>{parts}</p>;
}

// The text between two tokens, its web addresses made links. The offset keys each part within the whole message.
function linked(text: string, offset: number): ReactNode[] {
    const parts: ReactNode[] = [];
    let at = 0;
    for (const match of text.matchAll(URL_REGEX)) {
        if (match.index > at) parts.push(text.slice(at, match.index));
        parts.push(
            <a
                key={offset + match.index}
                href={match[0]}
                target="_blank"
                rel="noopener noreferrer"
                className="text-link hover:underline break-all"
            >
                {match[0]}
            </a>,
        );
        at = match.index + match[0].length;
    }
    if (at < text.length) parts.push(text.slice(at));
    return parts;
}
