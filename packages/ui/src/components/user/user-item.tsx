// One row for a person or a team: the picture, the name and the address or label under it, optionally a mail link
// and a popover of who they are. Lists such as a team's members and a share dialog draw it. Given a reference it
// shows what usePerson says, and an address with the name its own record carries, such as a guest line no stamp
// names, shows that name and asks nobody. Given an address or an id it still resolves through the older lookup.

import { usePerson, useResolvedUser } from '@workspace/lib/public';
import type { Reference } from '@workspace/lib/types/owner';
import { parseReference } from '@workspace/lib/types/owner';
import { cn } from '@workspace/ui/lib/utils';
import type { HTMLAttributes, ReactNode } from 'react';
import { Avatar, AvatarImage } from '../avatar';
import { EigenLoader } from '../braket/eigen-loader';
import { MailComposeLink } from './mail-compose-link';
import { OwnerInfoPopover } from './owner-info-popover';

// AlphabeticalList sizes its letter box with this, so the letter centers over the avatar.
export const USER_ITEM_AVATAR_SIZE = 'size-8';

export type UserItemProps = Omit<HTMLAttributes<HTMLDivElement>, 'popover'> & {
    reference?: Reference;
    name?: string;
    email?: string;
    imageUrl?: string;
    userId?: string;
    label?: ReactNode;
    className?: string;
    mailLink?: boolean;
    popover?: boolean;
};

export function UserItem({
    reference,
    name,
    email,
    imageUrl,
    userId,
    label,
    className,
    mailLink = false,
    popover = false,
    ...props
}: UserItemProps) {
    const namedAddress =
        name && reference && parseReference(reference)?.kind === 'email'
            ? { displayName: name, resolvedEmail: reference }
            : undefined;
    const person = usePerson(namedAddress ? undefined : reference);
    const resolved = useResolvedUser(reference ? {} : { userId, email, name, imageUrl });
    const { displayName, resolvedEmail, avatarSrc, isLoading } = reference ? { ...person, ...namedAddress } : resolved;

    if (isLoading) return <EigenLoader />;

    const row = (
        <div className={cn('flex min-w-0 items-center', className)} {...props}>
            <Avatar className={cn(USER_ITEM_AVATAR_SIZE, 'print-exact select-none')}>
                <AvatarImage src={avatarSrc} alt={displayName} />
            </Avatar>

            <div className="ml-3 flex-1 min-w-0">
                <p className="text-sm font-medium text-foreground truncate">{displayName}</p>
                <div className="flex justify-between items-center gap-1 text-xs text-muted-foreground whitespace-nowrap">
                    {resolvedEmail && (resolvedEmail !== displayName || mailLink) && (
                        <span className="truncate">
                            <MailComposeLink email={resolvedEmail} mailLink={mailLink} />
                        </span>
                    )}
                    {label && <span className="ml-auto">{label}</span>}
                </div>
            </div>
        </div>
    );

    if (popover) {
        return (
            <OwnerInfoPopover
                reference={reference}
                userId={userId}
                email={email}
                name={name}
                triggerClassName="w-full text-left rounded"
            >
                {row}
            </OwnerInfoPopover>
        );
    }

    return row;
}
