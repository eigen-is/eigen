// The page that adds a contact: ContactEdit's form over a blank card. A Save opens the new contact beside the list.

import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { emptyContact } from '@workspace/lib/constants/contact';
import { useAddContact } from '@workspace/lib/contacts';
import type { CreateContactInput } from '@workspace/lib/types/contact';
import { SettingsPage } from '@workspace/ui/components/layout/app';
import { ContactEdit } from '../components/contacts/contact-edit';

export const Route = createFileRoute('/_auth/new')({
    component: NewContactRoute,
});

function NewContactRoute() {
    const navigate = useNavigate();
    const addContactMutation = useAddContact();

    const handleSave = async (data: CreateContactInput) => {
        const contactId = await addContactMutation.mutateAsync(data);
        await navigate({
            to: '/$filterType/$filterId',
            params: { filterType: 'book', filterId: 'all' },
            search: { contactId },
            ignoreBlocker: true,
        });
    };

    // Cancel discards without asking; the back arrow asks first when something changed.
    const toBook = (ignoreBlocker: boolean) =>
        navigate({ to: '/$filterType/$filterId', params: { filterType: 'book', filterId: 'all' }, ignoreBlocker });

    return (
        <SettingsPage title="Create contact" onBack={() => toBook(false)}>
            <ContactEdit contact={emptyContact} isNew onSave={handleSave} onCancel={() => toBook(true)} />
        </SettingsPage>
    );
}
