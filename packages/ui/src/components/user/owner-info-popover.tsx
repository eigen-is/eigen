// The popover an avatar or a row opens on a click: who a person is, as a row with a mail link, or a team's name
// over its members. UserAvatar and UserItem wrap themselves in it when asked for a popover, such as the owner of a
// chat or a team on a share entry.

import { usePerson } from '@workspace/lib/public';
import { useTeamMembers } from '@workspace/lib/team';
import type { Reference } from '@workspace/lib/types/owner';
import { parseOwnerId, parseReference, referenceOf, teamOwnerId } from '@workspace/lib/types/owner';
import { Popover, PopoverContent, PopoverTrigger } from '@workspace/ui/components/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@workspace/ui/components/tooltip';
import { cn } from '@workspace/ui/lib/utils';
import type { ReactNode } from 'react';
import { CollapsibleUserList } from './collapsible-user-list';
import { UserItem } from './user-item';

export type OwnerInfoPopoverProps = {
    reference?: Reference;
    name?: string;
    avatar?: string;
    email?: string;
    tooltipText?: string;
    triggerClassName?: string;
    children: ReactNode;
};

export function OwnerInfoPopover({
    reference,
    name,
    avatar,
    email,
    tooltipText,
    triggerClassName,
    children,
}: OwnerInfoPopoverProps) {
    const team = reference && parseReference(reference)?.kind === 'team' ? parseOwnerId(reference).id : null;

    const triggerButton = (
        <PopoverTrigger asChild>
            <button
                type="button"
                aria-label={team ? 'Team members' : 'User info'}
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
                {team ? (
                    <TeamMembersContent teamId={team} />
                ) : (
                    <UserItem
                        reference={reference}
                        name={name}
                        avatar={avatar}
                        email={email}
                        mailLink
                        className="px-2 py-1.5"
                    />
                )}
            </PopoverContent>
        </Popover>
    );
}

function TeamMembersContent({ teamId }: { teamId: string }) {
    const { displayName } = usePerson(teamOwnerId(teamId));
    const { data: members = [] } = useTeamMembers(teamId);

    return (
        <CollapsibleUserList
            title={displayName}
            count={members.length}
            collapseThreshold={Number.POSITIVE_INFINITY}
            summaryLines={[`${members.length} ${members.length === 1 ? 'member' : 'members'}`]}
        >
            {members.map((member) => (
                <UserItem
                    key={member.userId}
                    reference={referenceOf({ id: member.userId, email: member.email, isGuest: false })}
                />
            ))}
        </CollapsibleUserList>
    );
}
