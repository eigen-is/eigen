// The people a comment can be assigned to, or filtered by, as a searchable list: the members of the document's
// share, with Me, Unassigned and, for a filter, Anyone pinned above. Pickers such as AssigneePicker and the comment
// filter render it, in a popover or inside a menu's submenu.

import { useMyReference } from '@workspace/lib/auth';
import type { CommentAssigneeFilter } from '@workspace/lib/comments';
import { usePeople } from '@workspace/lib/public';
import type { EffectiveMember } from '@workspace/lib/types/drive-access';
import type { Reference } from '@workspace/lib/types/owner';
import { textMatcher } from '@workspace/lib/types/search';
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@workspace/ui/components/command';
import { Check, CircleSlash, Users } from 'lucide-react';
import type { ReactNode } from 'react';
import { MemberAvatar } from './member-avatar';

// Pinned rows live outside cmdk's list so they never get filtered, hence they can't reuse
// CommandItem's data-[selected] styling.
const memberRowClassName =
    'relative flex w-full cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none hover:bg-accent hover:text-accent-foreground';

// The Me and Unassigned rows an assignee picker pins above the list. Me shows only for someone signed in.
export function PinnedAssigneeRows({
    selected,
    onSelect,
    meLabel,
}: {
    selected: Reference | null;
    onSelect: (ref: Reference | null) => void;
    meLabel: string;
}) {
    const me = useMyReference();
    return (
        <div className="p-1">
            {me && (
                <button type="button" className={memberRowClassName} onClick={() => onSelect(me)}>
                    <MemberAvatar reference={me} />
                    <span className="flex-1 truncate text-left">{meLabel}</span>
                    {selected === me && <Check className="h-4 w-4 shrink-0" />}
                </button>
            )}
            <button type="button" className={memberRowClassName} onClick={() => onSelect(null)}>
                <CircleSlash className="h-4 w-4 text-muted-foreground" />
                <span className="flex-1 truncate text-left">Unassigned</span>
                {selected === null && <Check className="h-4 w-4 shrink-0" />}
            </button>
        </div>
    );
}

// The Anyone, Me and Unassigned rows the comment filter pins above the list.
export function PinnedAssigneeFilterRows({
    assignee,
    onSelect,
}: {
    assignee: CommentAssigneeFilter;
    onSelect: (a: CommentAssigneeFilter) => void;
}) {
    const me = useMyReference();
    return (
        <div className="p-1">
            <button type="button" className={memberRowClassName} onClick={() => onSelect('all')}>
                <Users className="h-4 w-4 text-muted-foreground" />
                <span className="flex-1 truncate text-left">Anyone</span>
                {assignee === 'all' && <Check className="h-4 w-4 shrink-0" />}
            </button>
            {me && (
                <button type="button" className={memberRowClassName} onClick={() => onSelect('me')}>
                    <MemberAvatar reference={me} />
                    <span className="flex-1 truncate text-left">Me</span>
                    {assignee === 'me' && <Check className="h-4 w-4 shrink-0" />}
                </button>
            )}
            <button type="button" className={memberRowClassName} onClick={() => onSelect('unassigned')}>
                <CircleSlash className="h-4 w-4 text-muted-foreground" />
                <span className="flex-1 truncate text-left">Unassigned</span>
                {assignee === 'unassigned' && <Check className="h-4 w-4 shrink-0" />}
            </button>
        </div>
    );
}

// These keys only move the caret in the person search. Through, the arrows would close a submenu around the list or
// move to the next bar menu, and Home and End would make cmdk select the first or last person.
const CARET_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'Home', 'End']);

type MemberCommandListProps = {
    members: readonly EffectiveMember[];
    selected: Reference | null;
    onSelect: (ref: Reference) => void;
    header: ReactNode;
};

// The header pins the current user as a "Me" row, so their named row is left out here.
export function MemberCommandList({ members, selected, onSelect, header }: MemberCommandListProps) {
    const me = useMyReference();
    const listed = members.filter((m) => m.ref !== me);
    const people = usePeople(listed.map((m) => m.ref));
    const showSearch = listed.length > 8;
    return (
        <Command filter={(person, typed) => (textMatcher(typed)(person) ? 1 : 0)}>
            {showSearch && (
                <CommandInput
                    placeholder="Find person…"
                    onKeyDown={(event) => {
                        if (CARET_KEYS.has(event.key)) event.stopPropagation();
                    }}
                />
            )}
            {header}
            <CommandList className="max-h-56 px-1 pb-1">
                {/* The pinned rows sit in the header, so an empty list is normal: only a search miss gets the message. */}
                {listed.length > 0 && <CommandEmpty>No people found.</CommandEmpty>}
                {listed.map((m) => {
                    const { displayName = '', resolvedEmail = '' } = people[m.ref] ?? {};
                    return (
                        <CommandItem
                            key={m.ref}
                            value={`${displayName} ${resolvedEmail}`}
                            onSelect={() => onSelect(m.ref)}
                        >
                            <MemberAvatar reference={m.ref} />
                            <span className="flex-1 truncate">{displayName}</span>
                            {selected === m.ref && <Check className="h-4 w-4 shrink-0" />}
                        </CommandItem>
                    );
                })}
            </CommandList>
            {showSearch && (
                <div className="border-t px-2 py-1 text-2xs text-muted-foreground">{listed.length} people</div>
            )}
        </Command>
    );
}
