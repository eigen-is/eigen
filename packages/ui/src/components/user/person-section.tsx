// The top of a form that edits a person, such as a contact's or Space's Personal info: their picture in the middle, and
// under it the group Basic information with the first and last name side by side. The form adds its own fields below
// the names. An uploaded picture is a change of the form as a typed name is, and saves with it.

import { useAuth } from '@workspace/lib/auth';
import { useUploadContactAvatar } from '@workspace/lib/contacts';
import { usePublicConfig } from '@workspace/lib/public';
import type { Contact } from '@workspace/lib/types/contact';
import { contactFullName, contactPicture } from '@workspace/lib/types/contact';
import type { ReactNode } from 'react';
import { AvatarEditor } from '../avatar-editor';
import { SettingsSection } from '../layout/app/settings-section';
import { TextField } from '../text-field';
import { useUpload } from '../upload-provider/upload-provider';

type PersonFields = { firstName: string; lastName: string; avatar: string };

type PersonSectionProps = {
    // The saved card, which draws the picture while there is no photo, so typing doesn't redraw it.
    contact: Contact;
    fields: PersonFields;
    onChange: (change: Partial<PersonFields>) => void;
    firstNameProblem?: string | false;
    description?: ReactNode;
    // The user's own name, which the browser may fill in.
    own?: boolean;
    children?: ReactNode;
};

export function PersonSection({
    contact,
    fields,
    onChange,
    firstNameProblem,
    description,
    own,
    children,
}: PersonSectionProps) {
    const mailDomain = usePublicConfig().data?.mailDomain;
    const uploadAvatar = useContactAvatarUpload((avatar) => onChange({ avatar }));
    return (
        <>
            <div className="flex justify-center">
                <AvatarEditor
                    name={contactFullName(contact)}
                    avatar={contactPicture({ ...contact, avatar: fields.avatar }, mailDomain)}
                    onRemove={fields.avatar ? () => onChange({ avatar: '' }) : undefined}
                    onUpload={uploadAvatar}
                />
            </div>
            <SettingsSection title="Basic information" description={description}>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <TextField
                        label="First name"
                        name={own ? 'firstName' : undefined}
                        autoComplete={own ? 'given-name' : undefined}
                        value={fields.firstName}
                        onChange={(firstName) => onChange({ firstName })}
                        problem={firstNameProblem}
                    />
                    <TextField
                        label="Last name"
                        name={own ? 'lastName' : undefined}
                        autoComplete={own ? 'family-name' : undefined}
                        value={fields.lastName}
                        onChange={(lastName) => onChange({ lastName })}
                    />
                </div>
                {children}
            </SettingsSection>
        </>
    );
}

// Each picture gets an upload chip, which completes or is marked failed; the mutation has toasted the error by then.
function useContactAvatarUpload(onUploaded: (url: string) => void) {
    const { user } = useAuth();
    const upload = useUpload();
    const { mutateAsync } = useUploadContactAvatar();

    return async (file: File) => {
        if (!user) return;
        const handler = upload.createUpload(file.name);
        try {
            const url = await mutateAsync(file);
            handler.complete();
            onUploaded(url);
        } catch {
            handler.error();
        }
    };
}
