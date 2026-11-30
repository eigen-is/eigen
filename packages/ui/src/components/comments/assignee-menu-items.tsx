// The Assign to submenu of a comment or a board's card: "Me", Unassigned, then the members who can read the
// document. The comment menu draws it.

import { usePeople } from '@workspace/lib/public';
import type { EffectiveMember } from '@workspace/lib/types/drive-access';
import type { Reference } from '@workspace/lib/types/owner';
import { CircleSlash, UserPlus } from 'lucide-react';
import { ChoiceMenuSub } from '../dropdown-menu';
import { MemberAvatar } from './member-avatar';

type AssigneeMenuItemsProps = {
    members: readonly EffectiveMember[];
    me: Reference;
    assignee: Reference | null;
    onAssign: (ref: Reference | null) => void;
};

// Real menu items, not a cmdk list, so arrow keys reach them and the mobile drill-in page stays navigable. Radix's
// typeahead is the search.
export function AssigneeMenuItems({ members, me, assignee, onAssign }: AssigneeMenuItemsProps) {
    // The current user is pinned as a "Me" row, so drop their named row below.
    const listed = members.filter((m) => m.ref !== me);
    const people = usePeople(listed.map((m) => m.ref));
    return (
        <ChoiceMenuSub<Reference | null>
            trigger={
                <>
                    <UserPlus className="h-4 w-4" /> Assign to
                </>
            }
            contentClassName="max-w-64"
            value={assignee}
            options={[
                {
                    value: me,
                    label: (
                        <>
                            <MemberAvatar reference={me} />
                            <span className="truncate">Me</span>
                        </>
                    ),
                },
                {
                    value: null,
                    label: (
                        <>
                            <CircleSlash className="h-4 w-4 text-muted-foreground" />
                            <span className="truncate">Unassigned</span>
                        </>
                    ),
                },
                ...listed.map((m) => ({
                    value: m.ref,
                    label: (
                        <>
                            <MemberAvatar reference={m.ref} />
                            <span className="truncate">{people[m.ref]?.displayName}</span>
                        </>
                    ),
                })),
            ]}
            onChange={onAssign}
        />
    );
}
