// One row for a person or a team: the picture, the name and the address or label under it, optionally a mail link
// and a popover of who they are. Lists such as a team's members and a share dialog draw it. Given a reference it
// shows what usePerson says; given plain values, such as a contact card, it draws them as they are.

import { shownPlainPerson, usePerson } from '@workspace/lib/public';
import type { Reference } from '@workspace/lib/types/owner';
import type { PlainPerson } from '@workspace/lib/types/public';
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
    plain?: PlainPerson;
    label?: ReactNode;
    className?: string;
    mailLink?: boolean;
    popover?: boolean;
};

export function UserItem({
    reference,
    plain,
    label,
    className,
    mailLink = false,
    popover = false,
    ...props
}: UserItemProps) {
    const person = usePerson(reference);
    const { displayName, resolvedEmail, avatarSrc } = plain ? shownPlainPerson(plain) : person;

    if (!plain && person.isLoading) return <EigenLoader />;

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
            <OwnerInfoPopover reference={reference} plain={plain} triggerClassName="w-full text-left rounded">
                {row}
            </OwnerInfoPopover>
        );
    }

    return row;
}
