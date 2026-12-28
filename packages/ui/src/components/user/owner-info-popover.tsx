// The popover a team's picture or row opens on a click: the team's name over its members. UserAvatar and UserItem wrap
// themselves in it when asked for a popover, such as the team that owns a chat or a team on a share entry.

import { usePerson } from '@workspace/lib/public';
import { useTeamMembers } from '@workspace/lib/team';
import type { Reference } from '@workspace/lib/types/owner';
import { parseOwnerId } from '@workspace/lib/types/owner';
import { Popover, PopoverContent, PopoverTrigger } from '@workspace/ui/components/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@workspace/ui/components/tooltip';
import { cn } from '@workspace/ui/lib/utils';
import type { ReactNode } from 'react';
import { CollapsibleUserList } from './collapsible-user-list';
import { UserItem } from './user-item';

export type OwnerInfoPopoverProps = {
    reference?: Reference;
    tooltipText?: string;
    triggerClassName?: string;
    children: ReactNode;
};

export function OwnerInfoPopover({ reference, tooltipText, triggerClassName, children }: OwnerInfoPopoverProps) {
    const triggerButton = (
        <PopoverTrigger asChild>
            <button
                type="button"
                // A picture alone has no text, so its tooltip is its name; a row is named by what it shows.
                aria-label={tooltipText}
                className={cn(
                    'cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    triggerClassName,
                )}
            >
                {children}
            </button>
        </PopoverTrigger>
    );

    return (
        <Popover>
            {tooltipText ? (
                <Tooltip delayDuration={300}>
                    <TooltipTrigger asChild>{triggerButton}</TooltipTrigger>
                    <TooltipContent>{tooltipText}</TooltipContent>
                </Tooltip>
            ) : (
                triggerButton
            )}
            <PopoverContent align="start" collisionPadding={8} className="w-80 p-2">
                <TeamMembersContent reference={reference} />
            </PopoverContent>
        </Popover>
    );
}

function TeamMembersContent({ reference }: { reference?: Reference }) {
    const { displayName } = usePerson(reference);
    const { data: members = [], isPending, error } = useTeamMembers(parseOwnerId(reference ?? '').id);

    return (
        <CollapsibleUserList
            title={displayName}
            count={members.length}
            collapseThreshold={Number.POSITIVE_INFINITY}
            summaryLines={
                isPending
                    ? []
                    : error && members.length === 0
                      ? ['Could not load members.']
                      : [`${members.length} ${members.length === 1 ? 'member' : 'members'}`]
            }
        >
            {members.map((member) => (
                <UserItem key={member.userId} reference={member.ref} />
            ))}
        </CollapsibleUserList>
    );
}
