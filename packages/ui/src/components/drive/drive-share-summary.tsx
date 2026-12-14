// A small summary of who can open a Drive item, for a place such as a Drive row's Shared column or a chat's toolbar:
// the general access's icon when the link opens the item to more than its people, then the first few people's avatars
// and a count of the rest. An item nobody else has shows an add-person icon on hover, where the caller asks. With
// onClick the summary is a button that opens Share, so the keyboard reaches it; a caller whose keyboard reaches Share
// another way, such as a row's menu key, passes a tabIndex of -1.

import { useDriveAccess } from '@workspace/lib/drive';
import type { DrivePath } from '@workspace/lib/types/drive';
import { Tooltip, TooltipContent, TooltipTrigger } from '@workspace/ui/components/tooltip';
import { UserAvatar } from '@workspace/ui/components/user/user-avatar';
import { cn, HOVER_REVEAL_CLASS } from '@workspace/ui/lib/utils';
import { UserRoundPlus } from 'lucide-react';
import { GENERAL_ACCESS } from './drive-access-list';

export type DriveShareSummaryProps = {
    path: DrivePath;
    onClick?: () => void;
    showIconOnHover?: boolean;
    ancestorBreadcrumb?: readonly DrivePath[];
    // The button's tabIndex, such as -1 to take it out of the Tab order.
    tabIndex?: number;
};

export function DriveShareSummary({
    path,
    onClick,
    showIconOnHover = true,
    ancestorBreadcrumb,
    tabIndex,
}: DriveShareSummaryProps) {
    const { allEntries } = useDriveAccess(path, undefined, ancestorBreadcrumb);

    const isPublic = path.visibility !== 'private';
    const { label, icon: AccessIcon } = GENERAL_ACCESS[path.visibility];
    const isShared = allEntries.length > 1 || isPublic;
    const avatarCount = isPublic ? 3 : 4;

    // Spans, since the summary may sit in a button. Each person overlaps the one before and a later sibling paints on
    // top, so the overlap needs no z-index; the icon stands clear, since a person over it would hide it.
    const summary = isShared ? (
        <span className="flex items-center gap-1 -my-0.5">
            {isPublic && (
                <Tooltip delayDuration={300}>
                    <TooltipTrigger asChild>
                        <span className="h-6 w-6 rounded-full flex items-center justify-center bg-muted">
                            <AccessIcon className="h-3 w-3 text-primary" />
                        </span>
                    </TooltipTrigger>
                    <TooltipContent>{label}</TooltipContent>
                </Tooltip>
            )}
            {allEntries.slice(0, avatarCount).map((access, index) => (
                <UserAvatar
                    key={access.id}
                    reference={access.id}
                    size="sm"
                    // Two neighbors can have one color, so a ring keeps them apart.
                    className={cn('ring-2 ring-background', index > 0 && '-ml-4')}
                    tooltip
                />
            ))}
            {allEntries.length > avatarCount && (
                <span className="text-xs text-muted-foreground ml-1">+{allEntries.length - avatarCount}</span>
            )}
        </span>
    ) : (
        showIconOnHover && (
            <span className={HOVER_REVEAL_CLASS}>
                <UserRoundPlus className="h-4 w-4 text-muted-foreground" />
            </span>
        )
    );

    // With nothing to show there is nothing to click, so the keyboard skips it too.
    if (!onClick || !summary) return <div className="flex items-center gap-1">{summary}</div>;

    return (
        <button
            type="button"
            aria-label="Share"
            tabIndex={tabIndex}
            className="flex items-center gap-1 cursor-pointer rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            onClick={(e) => {
                e.stopPropagation();
                onClick();
            }}
        >
            {summary}
        </button>
    );
}
