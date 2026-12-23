// One row for a person or a team: the picture, the name and the address or label under it, optionally a mail link
// and, for a team, a popover of its members. Lists such as a team's members, a share dialog and the contacts list draw
// it. It shows what usePerson says of the reference, with the name, photo and address the caller holds, such as a
// contact card's. While the name loads, the row stands with its picture, as tall as a row with an address.

import { usePerson } from '@workspace/lib/public';
import type { Reference } from '@workspace/lib/types/owner';
import { cn } from '@workspace/ui/lib/utils';
import type { HTMLAttributes, ReactNode } from 'react';
import { Avatar, AvatarImage } from '../avatar';
import { EigenLoader } from '../braket/eigen-loader';
import { MailComposeLink } from './mail-compose-link';
import { OwnerInfoPopover } from './owner-info-popover';

// A person list sizes its letter headers with this, so the letter centers over the avatar.
export const USER_ITEM_AVATAR_SIZE = 'size-8';

export type UserItemProps = Omit<HTMLAttributes<HTMLDivElement>, 'popover'> & {
    reference?: Reference;
    name?: string;
    avatar?: string;
    email?: string;
    label?: ReactNode;
    className?: string;
    mailLink?: boolean;
    // Opens a team's members, so only for a team.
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

    const row = (
        <div className={cn('flex min-w-0 items-center', isLoading && 'h-9', className)} {...props}>
            <Avatar className={cn(USER_ITEM_AVATAR_SIZE, 'print-exact select-none')}>
                {/* No alt: the name stands beside the picture, and a screen reader would say it twice. */}
                <AvatarImage src={avatarSrc} alt="" />
            </Avatar>

            {isLoading ? (
                <EigenLoader className="eigen-late ml-3" />
            ) : (
                <div className="ml-3 flex-1 min-w-0">
                    <p className="text-sm font-medium text-foreground truncate">{displayName}</p>
                    <div className="flex justify-between items-center gap-1 text-xs text-muted-foreground whitespace-nowrap">
                        {resolvedEmail && (resolvedEmail !== displayName || mailLink) && (
                            <span className="truncate">
                                {mailLink ? <MailComposeLink email={resolvedEmail} /> : resolvedEmail}
                            </span>
                        )}
                        {label && <span className="ml-auto max-w-3/4 shrink-0 truncate">{label}</span>}
                    </div>
                </div>
            )}
        </div>
    );

    if (popover) {
        return (
            <OwnerInfoPopover reference={reference} triggerClassName="w-full min-w-0 text-left rounded">
                {row}
            </OwnerInfoPopover>
        );
    }

    return row;
}
