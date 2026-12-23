// The round picture of a person or a team, such as a Drive item's owner or a mail's sender, optionally with their name
// as its tooltip, or with that and a popover of who they are. It shows what usePerson says of the reference, with the
// name and photo the caller holds, such as a mail header's name or a photo being edited, which is drawn with no
// reference.

import { usePerson } from '@workspace/lib/public';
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
    avatar?: string;
    className?: string;
    size?: 'sm' | 'md' | 'lg';
    tooltip?: boolean;
    popover?: boolean;
};

export function UserAvatar({
    reference,
    name,
    avatar,
    className,
    size = 'md',
    tooltip = false,
    popover = false,
    ...props
}: UserAvatarProps) {
    const { displayName, avatarSrc } = usePerson(reference, { name, avatar });

    const picture = (
        <Avatar className={cn(SIZE_CLASSES[size], className, 'print-exact select-none')} {...props}>
            <AvatarImage src={avatarSrc} alt={displayName} />
        </Avatar>
    );

    if (popover) {
        return (
            <OwnerInfoPopover
                reference={reference}
                name={name}
                avatar={avatar}
                tooltipText={displayName}
                triggerClassName="rounded-full"
            >
                {picture}
            </OwnerInfoPopover>
        );
    }

    if (tooltip) {
        return (
            <Tooltip delayDuration={300}>
                <TooltipTrigger asChild>{picture}</TooltipTrigger>
                <TooltipContent>{displayName}</TooltipContent>
            </Tooltip>
        );
    }

    return picture;
}
