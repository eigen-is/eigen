// One row for a person or a team: the picture, the name and the address or label under it, optionally a mail link
// and a popover of who they are. Lists such as a team's members, a share dialog and the contacts list draw it. It shows
// what usePerson says of the reference, with the name, photo and address the caller holds, such as a contact card's.

import { usePerson } from '@workspace/lib/public';
import type { Reference } from '@workspace/lib/types/owner';
import { referenceKind } from '@workspace/lib/types/owner';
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
    avatar?: string;
    email?: string;
    label?: ReactNode;
    className?: string;
    mailLink?: boolean;
    popover?: boolean;
};

export function UserItem({
    reference,
    name,
    avatar,
    email,
    label,
    className,
    mailLink = false,
    popover = false,
    ...props
}: UserItemProps) {
    const { displayName, resolvedEmail, avatarSrc, isLoading } = usePerson(reference, { name, avatar, email });

    // An address shows the caller's name, or itself, until the lookup answers, so a list of thousands draws at once
    // instead of an animated loader per row; a member's or a team's name has nothing to show before it.
    if (isLoading && !(reference && referenceKind(reference) === 'email')) return <EigenLoader />;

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
                name={name}
                avatar={avatar}
                email={email}
                triggerClassName="w-full text-left rounded"
            >
                {row}
            </OwnerInfoPopover>
        );
    }

    return row;
}
