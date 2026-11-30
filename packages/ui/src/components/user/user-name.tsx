// A person's name in a line of text with their address after it, such as the creator of an event on a shared
// calendar, as usePerson shows the reference.

import { usePerson } from '@workspace/lib/public';
import type { Reference } from '@workspace/lib/types/owner';
import type { HTMLAttributes } from 'react';

export type UserNameProps = HTMLAttributes<HTMLSpanElement> & {
    reference: Reference;
};

export function UserName({ reference, ...props }: UserNameProps) {
    const { displayName, resolvedEmail, isLoading } = usePerson(reference);

    if (isLoading) return <span />;

    return (
        <span {...props}>
            {displayName}
            {resolvedEmail && resolvedEmail !== displayName && ` (${resolvedEmail})`}
        </span>
    );
}
