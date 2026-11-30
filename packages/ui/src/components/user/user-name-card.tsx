// A person's name in a line of text, with a hover card of who they are, such as the actor of a history row or the
// author of a message. It shows what usePerson says of the reference, and "someone" until the answer comes.

import { usePerson } from '@workspace/lib/public';
import type { Reference } from '@workspace/lib/types/owner';
import { unresolvedLabel } from '@workspace/lib/types/owner';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '../hover-card';
import { UserItem } from './user-item';

export type UserNameCardProps = {
    reference: Reference;
    className?: string;
};

export function UserNameCard({ reference, className }: UserNameCardProps) {
    const { displayName } = usePerson(reference);

    return (
        <HoverCard>
            <HoverCardTrigger asChild>
                <span className={className}>{displayName || unresolvedLabel(reference)}</span>
            </HoverCardTrigger>
            <HoverCardContent className="w-auto p-3">
                <UserItem reference={reference} />
            </HoverCardContent>
        </HoverCard>
    );
}
