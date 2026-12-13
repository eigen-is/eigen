// A team member's page in Contacts: the shared contact detail and its toolbar, drawn from who the member is today. A
// member is not a stored card, so the card here is made up from usePerson: its id is the member's reference, and
// nothing edits, labels or deletes it, so the toolbar keeps only Send email, Start chat and Print.

import { usePerson } from '@workspace/lib/public';
import type { Contact } from '@workspace/lib/types/contact';
import type { MyTeamMember } from '@workspace/lib/types/settings';
import { ContactDetail } from './contact-detail';
import { PersonDetailToolbar } from './person-detail-toolbar';

export function TeamMemberDetailToolbar({ member }: { member: MyTeamMember }) {
    return <PersonDetailToolbar contact={memberCard(member, usePerson(member.ref))} />;
}

export function TeamMemberDetail({ member }: { member: MyTeamMember }) {
    return <ContactDetail contact={memberCard(member, usePerson(member.ref))} />;
}

export function memberCard(
    member: MyTeamMember,
    { resolvedEmail, avatarSrc }: { resolvedEmail: string; avatarSrc: string },
): Contact {
    return {
        id: member.ref,
        etag: '',
        firstName: member.name,
        lastName: '',
        email: resolvedEmail ? [resolvedEmail] : [],
        phone: [],
        avatar: avatarSrc,
    };
}
