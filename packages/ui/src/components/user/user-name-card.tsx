// A person's name in a line of text, with a hover card of who they are. Given a reference it shows what usePerson
// says, such as the actor of a history row, and "someone" until the answer comes; given an address or an id it still
// resolves through the older lookup and shows the part of the address before the @ until the name arrives.

import { usePerson, useResolvedUser } from '@workspace/lib/public';
import type { Reference } from '@workspace/lib/types/owner';
import { unresolvedLabel } from '@workspace/lib/types/owner';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '../hover-card';
import { UserItem } from './user-item';

export type UserNameCardProps = {
    reference?: Reference;
    name?: string;
    email?: string;
    userId?: string;
    className?: string;
    mailLink?: boolean;
};

export function UserNameCard({ reference, name, email, userId, className, mailLink = false }: UserNameCardProps) {
    const person = usePerson(reference);
    const { displayName, resolvedEmail } = useResolvedUser(reference ? {} : { userId, email, name });

    const localPart = (email || resolvedEmail || '').split('@')[0];
    const label = reference
        ? person.displayName || unresolvedLabel(reference)
        : displayName && displayName !== resolvedEmail
          ? displayName
          : localPart || displayName;

    return (
        <HoverCard>
            <HoverCardTrigger asChild>
                <span className={className}>{label}</span>
            </HoverCardTrigger>
            <HoverCardContent className="w-auto p-3">
                <UserItem reference={reference} userId={userId} email={email} name={name} mailLink={mailLink} />
            </HoverCardContent>
        </HoverCard>
    );
}
