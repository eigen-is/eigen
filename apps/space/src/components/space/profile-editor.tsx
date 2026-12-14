// The form that edits the user's name and avatar, on PageForm. Space's Personal info page shows it. It saves them to
// the user's own contact card and returns to Space's start page, where a toast says it saved. A field the user changed
// stays, and every other field follows the card, so a sync or a refused Save moves only what nobody touched.

import { useNavigate } from '@tanstack/react-router';
import { useMeContact, useUpdateProfile } from '@workspace/lib/contacts';
import type { Contact } from '@workspace/lib/types/contact';
import { contactFullName } from '@workspace/lib/types/contact';
import { useFollowedFields } from '@workspace/lib/use-followed-fields';
import { useHeldEtag } from '@workspace/lib/use-held-etag';
import { AvatarEditor } from '@workspace/ui/components/avatar-editor';
import { ErrorState, LoadingState, PageForm } from '@workspace/ui/components/layout/app';
import { TextField } from '@workspace/ui/components/text-field';
import { useContactAvatarUpload } from '@workspace/ui/components/use-contact-avatar-upload';
import { InfoIcon } from 'lucide-react';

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
    const uploadAvatar = useContactAvatarUpload((avatar) => edit({ avatar }));

    const problems = { firstName: !fields.firstName.trim() && 'First name is required' };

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
            <div className="flex justify-center mb-8">
                <AvatarEditor
                    name={contactFullName(contact)}
                    avatar={fields.avatar}
                    onRemove={fields.avatar ? () => edit({ avatar: '' }) : undefined}
                    onUpload={uploadAvatar}
                />
            </div>

            <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
                <TextField
                    label="First name"
                    name="firstName"
                    autoComplete="given-name"
                    placeholder="Enter your first name"
                    value={fields.firstName}
                    onChange={(firstName) => edit({ firstName })}
                    problem={problems.firstName}
                />
                <TextField
                    label="Last name"
                    name="lastName"
                    autoComplete="family-name"
                    placeholder="Enter your last name"
                    value={fields.lastName}
                    onChange={(lastName) => edit({ lastName })}
                />
            </div>
            <div className="bg-accent border text-accent-foreground rounded-md p-4">
                <div className="flex">
                    <InfoIcon className="h-5 w-5 text-primary mr-2" />
                    <div>
                        <h3 className="font-medium">Important</h3>
                        <p className="text-sm">
                            Your profile picture and name are public information visible to other users. These details
                            may appear in shared workspaces, messages, and documents throughout Eigen.
                        </p>
                    </div>
                </div>
            </div>
        </PageForm>
    );
}
