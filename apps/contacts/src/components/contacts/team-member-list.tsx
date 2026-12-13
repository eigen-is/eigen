// One team's members as the contacts page's list, by name and address. A member is the person the team holds, not a
// contact card, so the rows can't be dragged and their menu has only Send email and Start chat. Your own row has no
// menu. A click opens the member's detail, by reference.

import { useAuth } from '@workspace/lib/auth';
import type { MyTeamMember } from '@workspace/lib/types/settings';
import { EmptyState } from '@workspace/ui/components/layout/app';
import { PersonList, UserItem } from '@workspace/ui/components/user';
import { useContactMenu } from './contact-menu';
import { memberCard } from './team-member-detail';

// Defined once, so the list sorts the members again only when they change, as the contacts list does.
const nameOf = (member: MyTeamMember) => member.name || member.email;
const searchFieldsOf = (member: MyTeamMember) => [member.name, member.email];

type TeamMemberListProps = {
    members: readonly MyTeamMember[];
    activeMemberRef?: string;
    searchQuery: string;
    onRowClick: (ref: string) => void;
};

export function TeamMemberList({ members, activeMemberRef, searchQuery, onRowClick }: TeamMemberListProps) {
    const { user } = useAuth();
    const contactMenu = useContactMenu();

    return (
        <>
            <PersonList
                items={members}
                searchQuery={searchQuery}
                activeId={activeMemberRef}
                getId={(member) => member.ref}
                getName={nameOf}
                getSearchFields={searchFieldsOf}
                onRowClick={onRowClick}
                emptyState={
                    <EmptyState message={members.length === 0 ? 'No members in this team' : 'No members found'} />
                }
                renderPerson={(member) => <UserItem reference={member.ref} className="flex-1" />}
                hasMenu={(member) => member.ref !== user?.id}
                renderMenuItems={(pressed, close) =>
                    contactMenu.renderItems(
                        pressed.map((member) => memberCard(member, { resolvedEmail: member.email, avatarSrc: '' })),
                        close,
                        {},
                    )
                }
            />
            {contactMenu.dialogs}
        </>
    );
}
