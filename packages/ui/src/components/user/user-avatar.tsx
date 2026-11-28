// The round picture of a person or a team, with their name as its tooltip or a popover of who they are. Given a
// reference it shows what usePerson says, such as a Drive item's owner; given an address or an id it still resolves
// through the older lookup, for the callers that hold an address.

import { usePerson, useResolvedUser } from '@workspace/lib/public';
import type { Reference } from '@workspace/lib/types/owner';
import { cn } from '@workspace/ui/lib/utils';
import type { HTMLAttributes } from 'react';
import { Avatar, AvatarImage } from '../avatar';
import { Tooltip, TooltipContent, TooltipTrigger } from '../tooltip';
import { OwnerInfoPopover } from './owner-info-popover';

const SIZE_CLASSES = {
    sm: 'h-6 w-6',
    md: 'h-8 w-8',
    lg: 'h-10 w-10',
};

export type UserAvatarProps = Omit<HTMLAttributes<HTMLDivElement>, 'popover'> & {
    reference?: Reference;
    name?: string;
    email?: string;
    imageUrl?: string;
    userId?: string;
    className?: string;
    size?: 'sm' | 'md' | 'lg';
    tooltip?: boolean;
    popover?: boolean;
};

export function UserAvatar({
    reference,
    name,
    email,
    imageUrl,
    userId,
    className,
    size = 'md',
    tooltip = false,
    popover = false,
    ...props
}: UserAvatarProps) {
    const person = usePerson(reference);
    const resolved = useResolvedUser(reference ? {} : { userId, email, name, imageUrl });
    const { displayName, avatarSrc } = reference ? person : resolved;

    const avatar = (
        <Avatar className={cn(SIZE_CLASSES[size], className, 'print-exact select-none')} {...props}>
            <AvatarImage src={avatarSrc} alt={displayName} />
        </Avatar>
    );

    if (popover) {
        return (
            <OwnerInfoPopover
                reference={reference}
                userId={userId}
                email={email}
                name={name}
                tooltipText={tooltip ? displayName : undefined}
                triggerClassName="rounded-full"
            >
                {avatar}
            </OwnerInfoPopover>
        );
    }

    if (tooltip) {
        return (
            <Tooltip delayDuration={300}>
                <TooltipTrigger asChild>{avatar}</TooltipTrigger>
                <TooltipContent>{displayName}</TooltipContent>
            </Tooltip>
        );
    }

    return avatar;
}
