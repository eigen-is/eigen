// The card /inspect and /whoami leave in a chat, for the viewer only: who a person is, with the company and phone of
// the viewer's own card for them.

import { useContacts } from '@workspace/lib/contacts';
import { usePerson } from '@workspace/lib/public';
import { findContactByEmail } from '@workspace/lib/types/contact';
import type { Reference } from '@workspace/lib/types/owner';
import { UserItem } from '../user/user-item';

export function InspectCard({ target }: { target: Reference | undefined }) {
    const { data: contacts = [] } = useContacts();
    const { resolvedEmail } = usePerson(target);
    const contact = findContactByEmail(contacts, resolvedEmail);

    return (
        <div className="flex gap-4 p-4 rounded-lg border bg-card max-w-sm">
            <div className="shrink-0">
                <UserItem reference={target} avatar={contact?.avatar} mailLink />
            </div>
            <div className="flex-1 min-w-0 space-y-1">
                {contact?.company && (
                    <p className="text-xs text-muted-foreground">
                        {contact.jobTitle ? `${contact.jobTitle} at ` : ''}
                        {contact.company}
                    </p>
                )}
                {contact?.phone[0] && <p className="text-xs text-muted-foreground">{contact.phone[0]}</p>}
            </div>
        </div>
    );
}
