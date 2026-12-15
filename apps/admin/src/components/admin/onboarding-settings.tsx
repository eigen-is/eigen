// The admin's Onboarding page: the landing page's waitlist, the email an accepted person gets with their invite,
// and what a new user starts with, such as a welcome mail. It edits the server settings as a draft on a PageForm and
// saves them together.

import { useMailEnabled } from '@workspace/lib/public';
import { useUpdateServerSettings } from '@workspace/lib/settings';
import type { ServerSettings } from '@workspace/lib/types/settings';
import type { DeepPartial } from '@workspace/lib/types/util';
import { LightEditor } from '@workspace/ui/components/editor';
import { Field, FieldDescription, FieldLabel } from '@workspace/ui/components/field';
import { PageForm, SettingsRows, SettingsSection, SwitchRow } from '@workspace/ui/components/layout/app';
import { TextField } from '@workspace/ui/components/text-field';
import { useId, useState } from 'react';
import { usePageDraft } from './hooks/use-page-draft';
import { ServerSettingsLoaded } from './server-settings-loaded';

type OnboardingDraft = DeepPartial<ServerSettings['onboarding']>;

export function OnboardingSettingsPage() {
    return (
        <ServerSettingsLoaded>
            {(settings) => <OnboardingSettingsForm onboarding={settings.onboarding} />}
        </ServerSettingsLoaded>
    );
}

function OnboardingSettingsForm({ onboarding }: { onboarding: ServerSettings['onboarding'] }) {
    const updateSettings = useUpdateServerSettings();
    const mailEnabled = useMailEnabled();

    const { draft, setDraft, current, changed, reset } = usePageDraft(onboarding, withDraft);
    // LightEditor reads `content` once, as it mounts, so Reset bumps this key to remount both emails on what was saved.
    const [editorKey, setEditorKey] = useState(0);

    const update = (patch: OnboardingDraft) => {
        setDraft((prev) => ({
            ...prev,
            ...patch,
            waitlist: patch.waitlist ? { ...prev.waitlist, ...patch.waitlist } : prev.waitlist,
            welcomeMail: patch.welcomeMail ? { ...prev.welcomeMail, ...patch.welcomeMail } : prev.welcomeMail,
            inviteEmail: patch.inviteEmail ? { ...prev.inviteEmail, ...patch.inviteEmail } : prev.inviteEmail,
        }));
    };

    const handleSave = async () => {
        await updateSettings.mutateAsync({ onboarding: draft });
        reset();
    };

    const handleReset = () => {
        reset();
        setEditorKey((k) => k + 1);
    };

    return (
        <PageForm changed={changed} onSubmit={handleSave} onReset={handleReset}>
            <SettingsSection title="Waitlist">
                <SettingsRows>
                    <SwitchRow
                        label="Enable waitlist"
                        description='The landing page shows a "Join waitlist" form.'
                        checked={current.waitlist.enabled}
                        onChange={(enabled) => update({ waitlist: { enabled } })}
                    />
                </SettingsRows>
                {current.waitlist.enabled && (
                    <EmailFields
                        key={`invite-${editorKey}`}
                        name="Invite email"
                        description="Sent to someone on the waitlist when you accept them."
                        placeholders="{email}, {orgName}, {domain}, {inviteLink}"
                        email={current.inviteEmail}
                        onChange={(inviteEmail) => update({ inviteEmail })}
                    />
                )}
            </SettingsSection>

            <SettingsSection title="New users">
                <SettingsRows>
                    <SwitchRow
                        label="Add owner to new user contacts"
                        description="Every new user starts with the organization owner as a contact."
                        checked={current.autoAddOwnerContact}
                        onChange={(autoAddOwnerContact) => update({ autoAddOwnerContact })}
                    />
                    {/* Never sent without hosted mail, so there is nothing to set. */}
                    {mailEnabled && (
                        <SwitchRow
                            label="Send welcome email"
                            description="Every new user gets it when their account is created."
                            checked={current.welcomeMail.enabled}
                            onChange={(enabled) => update({ welcomeMail: { enabled } })}
                        />
                    )}
                </SettingsRows>
                {mailEnabled && current.welcomeMail.enabled && (
                    <EmailFields
                        key={`welcome-${editorKey}`}
                        name="Welcome email"
                        placeholders="{name}, {orgName}, {domain}"
                        email={current.welcomeMail}
                        onChange={(welcomeMail) => update({ welcomeMail })}
                    />
                )}
            </SettingsSection>
        </PageForm>
    );
}

type EmailText = ServerSettings['onboarding']['inviteEmail'];

type EmailFieldsProps = {
    name: string;
    description?: string;
    placeholders: string;
    email: EmailText;
    onChange: (change: Partial<EmailText>) => void;
};

// The subject and body of an email this server sends by itself. The body takes the whole width, as a mail does.
function EmailFields({ name, description, placeholders, email, onChange }: EmailFieldsProps) {
    const bodyId = useId();
    return (
        <>
            <SettingsRows>
                <TextField
                    label={`${name} subject`}
                    description={description}
                    value={email.subject}
                    onChange={(subject) => onChange({ subject })}
                />
            </SettingsRows>
            <Field>
                <FieldLabel id={bodyId}>{`${name} body`}</FieldLabel>
                <div className="border rounded-md p-3 min-h-[160px] bg-background">
                    <LightEditor
                        labelledBy={bodyId}
                        content={email.body}
                        onChange={(body) => onChange({ body })}
                        submitOnModEnter
                        toolbar="floating"
                        containerClassName="relative flex flex-col"
                    />
                </div>
                <FieldDescription>Available placeholders: {placeholders}</FieldDescription>
            </Field>
        </>
    );
}

function withDraft(onboarding: ServerSettings['onboarding'], draft: OnboardingDraft): ServerSettings['onboarding'] {
    return {
        waitlist: { ...onboarding.waitlist, ...draft.waitlist },
        autoAddOwnerContact: draft.autoAddOwnerContact ?? onboarding.autoAddOwnerContact,
        welcomeMail: { ...onboarding.welcomeMail, ...draft.welcomeMail },
        inviteEmail: { ...onboarding.inviteEmail, ...draft.inviteEmail },
    };
}
