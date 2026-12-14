// The form that edits the user's name and avatar, on PageForm. Space's Personal info page shows it. It saves them to
// the user's own contact card and returns to Space's start page, where a toast says it saved. A field the user changed
// stays, and every other field follows the card, so a sync or a refused Save moves only what nobody touched.

import { useNavigate } from '@tanstack/react-router';
import { useMeContact, useUpdateProfile } from '@workspace/lib/contacts';
import type { Contact } from '@workspace/lib/types/contact';
import { contactFullName, contactPicture } from '@workspace/lib/types/contact';
import { useFollowedFields } from '@workspace/lib/use-followed-fields';
import { useHeldEtag } from '@workspace/lib/use-held-etag';
import { ErrorState, LoadingState, PageForm } from '@workspace/ui/components/layout/app';
import { PersonSection } from '@workspace/ui/components/user';

export function ProfileEditor() {
    const { data: contact, error } = useMeContact();

    if (contact) return <ProfileForm contact={contact} />;
    return error ? <ErrorState message="Failed to load your profile information." /> : <LoadingState />;
}

function ProfileForm({ contact }: { contact: Contact }) {
    const updateProfile = useUpdateProfile();
    const navigate = useNavigate();

    const { fields, edit, typing } = useFollowedFields({
        firstName: contact.firstName,
        lastName: contact.lastName,
        avatar: contact.avatar ?? '',
    });
    const { heldEtag, saveHeld } = useHeldEtag(contact.etag, typing);

    const problems = { firstName: !fields.firstName.trim() && 'Add a first name' };

    const handleSubmit = async () => {
        if (problems.firstName) return false;
        await saveHeld(async () => {
            await updateProfile.mutateAsync({
                ...contact,
                ...fields,
                firstName: fields.firstName.trim(),
                etag: heldEtag,
            });
            await navigate({ to: '/', ignoreBlocker: true });
        });
    };

    return (
        <PageForm changed={typing} onSubmit={handleSubmit} submitLabel="Save">
            <PersonSection
                own
                name={contactFullName(contact)}
                drawnPicture={contactPicture({ ...contact, avatar: '' }, undefined)}
                description="Your picture and name are public. Everyone in your Eigen sees them, and so can guests and anyone who opens a public link to your files."
                fields={fields}
                onChange={edit}
                firstNameProblem={problems.firstName}
            />
        </PageForm>
    );
}
