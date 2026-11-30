// The round picture of a person or a team, with their name as its tooltip or a popover of who they are. Given a
// reference it shows what usePerson says, such as a Drive item's owner. Given plain values, such as a contact card or
// a typed address, it draws them as they are and asks no one.

import { shownPlainPerson, usePerson } from '@workspace/lib/public';
import type { Reference } from '@workspace/lib/types/owner';
import type { PlainPerson } from '@workspace/lib/types/public';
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
    plain?: PlainPerson;
    className?: string;
    size?: 'sm' | 'md' | 'lg';
    tooltip?: boolean;
    popover?: boolean;
};

export function UserAvatar({
    reference,
    plain,
    className,
    size = 'md',
    tooltip = false,
    popover = false,
    ...props
}: UserAvatarProps) {
    const person = usePerson(reference);
    const { displayName, avatarSrc } = plain ? shownPlainPerson(plain) : person;

    const avatar = (
        <Avatar className={cn(SIZE_CLASSES[size], className, 'print-exact select-none')} {...props}>
            <AvatarImage src={avatarSrc} alt={displayName} />
        </Avatar>
    );

    if (popover) {
        return (
            <OwnerInfoPopover
                reference={reference}
                plain={plain}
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
