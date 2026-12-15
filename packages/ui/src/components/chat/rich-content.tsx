// A chat message's text as it is shown, such as in a chat or a comment thread: each mention token as "@" and the name
// of the person it names, with a card of who they are, and each web address as a link. An emote's sentence, such as
// "Anna thanks Ada.", names its people without the "@". An email address stays plain text, so an old message never shows
// today's holder of it. Tokens are read first, so the `<` and `>` around one are never part of a link.

import { findMentions } from '@workspace/lib/validation';
import type { ReactNode } from 'react';
import { LinkedText } from '../linked-text';
import { UserNameCard } from '../user/user-name-card';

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
        parts.push(
            <LinkedText key={`text-${at}`} text={text.slice(at, mention.start)} />,
            <span key={mention.start} className="cursor-default font-medium">
                {!plainNames && '@'}
                <UserNameCard reference={mention.ref} />
            </span>,
        );
        at = mention.end;
    }
    parts.push(<LinkedText key={`text-${at}`} text={text.slice(at)} />);
    return <p className={className}>{parts}</p>;
}
