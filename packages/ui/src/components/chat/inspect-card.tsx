// The card /inspect and /whoami leave in a chat: who a person is, with the photo, company and phone of the viewer's own
// card for them. A typed address is drawn as usePerson shows an address, never as whoever holds it; /whoami names the
// viewer.

import { useContacts } from '@workspace/lib/contacts';
import { findContactByEmail } from '@workspace/lib/types/contact';
import { emailReference, parseReference } from '@workspace/lib/types/owner';
import { UserItem } from '@workspace/ui/components/user/user-item';

export function InspectCard({ target }: { target: string }) {
    const { data: contacts = [] } = useContacts();
    const contact = findContactByEmail(contacts, target);

    return (
        <div className="flex gap-4 p-4 rounded-lg border bg-card max-w-sm">
            <div className="shrink-0">
                <UserItem
                    reference={parseReference(target)?.ref ?? emailReference(target)}
                    avatar={contact?.avatar}
                    mailLink={true}
                />
            </div>
            <div className="flex-1 min-w-0 space-y-1">
                {contact?.company && (
                    <p className="text-xs text-muted-foreground">
                        {contact.jobTitle ? `${contact.jobTitle} at ` : ''}
                        {contact.company}
                    </p>
                )}
                {contact?.phone && contact.phone.length > 0 && contact.phone[0] && (
                    <p className="text-xs text-muted-foreground">{contact.phone[0]}</p>
                )}
            </div>
        </div>
    );
}
