// One team's members as the contacts page's list, by name and address. A member is the person the team holds, not a
// contact card, so the rows have no menu and can't be dragged. A click opens the member's detail, by reference.

import type { MyTeamMember } from '@workspace/lib/types/settings';
import { EmptyState } from '@workspace/ui/components/layout/app';
import { PersonList, UserItem } from '@workspace/ui/components/user';

// Defined once, so the list sorts the members again only when they or the search change, as the contacts list does.
const nameOf = (member: MyTeamMember) => member.name || member.email;
const searchFieldsOf = (member: MyTeamMember) => [member.name, member.email];

type TeamMemberListProps = {
    members: readonly MyTeamMember[];
    activeMemberRef?: string;
    searchQuery: string;
    onRowClick: (ref: string) => void;
};

export function TeamMemberList({ members, activeMemberRef, searchQuery, onRowClick }: TeamMemberListProps) {
    return (
        <PersonList
            items={members}
            searchQuery={searchQuery}
            activeId={activeMemberRef}
            getId={(member) => member.ref}
            getName={nameOf}
            getSearchFields={searchFieldsOf}
            onRowClick={onRowClick}
            emptyState={<EmptyState message={members.length === 0 ? 'No members in this team' : 'No members found'} />}
            renderPerson={(member) => <UserItem reference={member.ref} className="flex-1" />}
        />
    );
}
