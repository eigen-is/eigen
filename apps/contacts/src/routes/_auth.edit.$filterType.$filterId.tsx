// The page that edits one contact: ContactEdit's form over the live address book. It leaves for the list when the
// contact is gone, and stays with the reason when the book failed to load.

import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useContacts, useUpdateContact } from '@workspace/lib/contacts';
import type { CreateContactInput } from '@workspace/lib/types/contact';
import { LoadStatus, SettingsPage } from '@workspace/ui/components/layout/app';
import { useEffect } from 'react';
import { ContactEdit } from '../components/contacts/contact-edit';

export const Route = createFileRoute('/_auth/edit/$filterType/$filterId')({
    component: EditContactRoute,
    validateSearch: (search: Record<string, unknown>) => ({
        contactId: typeof search.contactId === 'string' ? search.contactId : '',
    }),
});

function EditContactRoute() {
    const { filterType, filterId } = Route.useParams();
    const { contactId } = Route.useSearch();
    const navigate = useNavigate();

    const { data: contacts, error } = useContacts();
    const contact = contacts?.find((c) => c.id === contactId);
    const updateContactMutation = useUpdateContact();

    // A contactId with no contact, such as one deleted elsewhere, redirects from an effect, because navigate() can't run
    // while rendering.
    useEffect(() => {
        if (contacts && !contact) {
            navigate({ to: '/$filterType/$filterId', params: { filterType, filterId }, search: {} });
        }
    }, [contacts, contact, navigate, filterType, filterId]);

    // A Save and Cancel leave without asking; the back arrow asks first when something changed.
    const backToContact = (ignoreBlocker: boolean) =>
        navigate({
            to: '/$filterType/$filterId',
            params: { filterType, filterId },
            search: { contactId },
            ignoreBlocker,
        });

    const handleSave = async (data: CreateContactInput, etag: string) => {
        await updateContactMutation.mutateAsync({ id: contactId, ...data, etag });
        await backToContact(true);
    };

    if (contacts && !contact) {
        return null;
    }

    return (
        <SettingsPage title="Edit contact" onBack={() => backToContact(false)}>
            {contact ? (
                <ContactEdit
                    key={contactId}
                    contact={contact}
                    isNew={false}
                    onSave={handleSave}
                    onCancel={() => backToContact(true)}
                />
            ) : (
                <LoadStatus what="this contact" error={error} />
            )}
        </SettingsPage>
    );
}
