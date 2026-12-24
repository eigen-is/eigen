// The comment filter as menu rows, for every menu that filters comments, such as the one on Stickies' bar and a comment
// panel's filter button: who a comment is assigned to, its color and its status, each a submenu whose row names the
// choice that is on, and Clear filters. The filter state is the caller's useCommentFilter.

import type { useCommentFilter } from '@workspace/lib/comments';
import { COMMENT_STATUS_FILTERS, COMMENT_STATUS_LABELS } from '@workspace/lib/comments';
import { EIGEN_STICKIES_COLORS, softMark } from '@workspace/lib/constants/colors';
import { usePerson } from '@workspace/lib/public';
import type { EffectiveMember } from '@workspace/lib/types/drive-access';
import type { Reference } from '@workspace/lib/types/owner';
import { CircleDot, FilterX, Palette, Users } from 'lucide-react';
import type { ReactNode } from 'react';
import {
    ChoiceMenuSub,
    DropdownMenuCheckboxItem,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
} from '../dropdown-menu';
import { MemberCommandList, PinnedAssigneeFilterRows } from './member-command-list';

type CommentFilterMenuItemsProps = {
    filter: ReturnType<typeof useCommentFilter>;
    members: readonly EffectiveMember[];
    // The assignee rows are command-list buttons, which Radix doesn't close the menu on.
    onClose?: () => void;
};

const ASSIGNEE_LABELS = { me: 'Me', unassigned: 'Unassigned' };

function PersonName({ reference }: { reference: Reference }) {
    return usePerson(reference).displayName;
}

// What a submenu's row has on, at its right before the chevron.
function CurrentChoice({ children }: { children: ReactNode }) {
    return (
        <span className="flex flex-1 justify-end text-muted-foreground">
            <span className="max-w-32 truncate">{children}</span>
        </span>
    );
}

export function CommentFilterMenuItems({ filter, members, onClose }: CommentFilterMenuItemsProps) {
    const { assignee, colors, status } = filter.filter;
    const memberSelected = typeof assignee === 'object' ? assignee.ref : null;

    return (
        <>
            <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                    <Users className="h-4 w-4" /> Assigned to
                    {assignee !== 'all' && (
                        <CurrentChoice>
                            {typeof assignee === 'object' ? (
                                <PersonName reference={assignee.ref} />
                            ) : (
                                ASSIGNEE_LABELS[assignee]
                            )}
                        </CurrentChoice>
                    )}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-64 p-0">
                    <MemberCommandList
                        members={members}
                        selected={memberSelected}
                        onSelect={(ref) => {
                            filter.setAssignee({ ref });
                            onClose?.();
                        }}
                        header={
                            <PinnedAssigneeFilterRows
                                assignee={assignee}
                                onSelect={(a) => {
                                    filter.setAssignee(a);
                                    onClose?.();
                                }}
                            />
                        }
                    />
                </DropdownMenuSubContent>
            </DropdownMenuSub>

            <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                    <Palette className="h-4 w-4" /> Color
                    {colors && <CurrentChoice>{colors.size}</CurrentChoice>}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                    {EIGEN_STICKIES_COLORS[0].map((c) => (
                        <DropdownMenuCheckboxItem
                            key={c.value}
                            checked={colors?.has(c.value) ?? false}
                            // Stay open: colors are a multi-toggle.
                            onSelect={(e) => e.preventDefault()}
                            onCheckedChange={() => filter.toggleColor(c.value)}
                        >
                            <span
                                className="size-4 rounded-full shrink-0 border border-border/50"
                                style={{ backgroundColor: softMark(c.value) }}
                            />
                            {c.name}
                        </DropdownMenuCheckboxItem>
                    ))}
                </DropdownMenuSubContent>
            </DropdownMenuSub>

            <ChoiceMenuSub
                trigger={
                    <>
                        <CircleDot className="h-4 w-4" /> Status
                        {status !== 'all' && <CurrentChoice>{COMMENT_STATUS_LABELS[status]}</CurrentChoice>}
                    </>
                }
                value={status}
                options={COMMENT_STATUS_FILTERS.map((s) => ({
                    value: s,
                    label: COMMENT_STATUS_LABELS[s],
                }))}
                onChange={filter.setStatus}
            />

            {filter.isActive && (
                <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={() => filter.clear()}>
                        <FilterX className="h-4 w-4" /> Clear filters
                    </DropdownMenuItem>
                </>
            )}
        </>
    );
}
