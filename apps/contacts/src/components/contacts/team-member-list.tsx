// One team's members as the contacts page's list, by name and address. A member is the person the team holds, not a
// contact card, so the rows have no menu and can't be dragged. A click opens the member's detail, by reference.

import { usePeople } from '@workspace/lib/public';
import type { MyTeam } from '@workspace/lib/types/settings';
import { EmptyState } from '@workspace/ui/components/layout/app';
import { PersonList, UserItem } from '@workspace/ui/components/user';
import { useMemo } from 'react';

export type TeamMember = MyTeam['members'][number];

type TeamMemberListProps = {
    members: readonly TeamMember[];
    activeMemberRef?: string;
    searchQuery: string;
    onRowClick: (ref: string) => void;
};

export function TeamMemberList({ members, activeMemberRef, searchQuery, onRowClick }: TeamMemberListProps) {
    const people = usePeople(useMemo(() => members.map((m) => m.ref), [members]));
    const emailOf = (m: TeamMember) => people[m.ref]?.resolvedEmail ?? '';

    return (
        <PersonList
            items={members}
            searchQuery={searchQuery}
            activeId={activeMemberRef}
            getId={(m) => m.ref}
            getName={(m) => m.name || emailOf(m)}
            getSearchFields={(m) => [m.name, emailOf(m)]}
            onRowClick={onRowClick}
            emptyState={<EmptyState message={members.length === 0 ? 'No members in this team' : 'No members found'} />}
            renderPerson={(member) => <UserItem reference={member.ref} className="flex-1" />}
        />
    );
}
