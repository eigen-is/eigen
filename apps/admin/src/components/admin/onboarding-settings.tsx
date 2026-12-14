// The admin's Onboarding page: the landing page's waitlist, the email an accepted person gets with their invite,
// and what a new user starts with, such as a welcome mail. It edits the server settings as a draft on a PageForm and
// saves them together.

import { useMailEnabled } from '@workspace/lib/public';
import { useUpdateServerSettings } from '@workspace/lib/settings';
import type { ServerSettings } from '@workspace/lib/types/settings';
import type { DeepPartial } from '@workspace/lib/types/util';
import { LightEditor } from '@workspace/ui/components/editor';
import { Field, FieldDescription, FieldLabel } from '@workspace/ui/components/field';
import { PageForm, SettingsSection, SwitchRow } from '@workspace/ui/components/layout/app';
import { Separator } from '@workspace/ui/components/separator';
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
    // LightEditor reads `content` once, as it mounts, so Reset bumps this key to remount both editors on what was saved.
    const [editorKey, setEditorKey] = useState(0);
    const fieldId = useId();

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
                <SwitchRow
                    label="Enable waitlist"
                    description='The landing page shows a "Join waitlist" form.'
                    checked={current.waitlist.enabled}
                    onChange={(enabled) => update({ waitlist: { enabled } })}
                />
            </SettingsSection>

            {current.waitlist.enabled && (
                <>
                    <Separator />
                    <SettingsSection
                        title="Invite email"
                        description="Email sent to waitlist members when their application is accepted."
                    >
                        <TextField
                            label="Subject"
                            value={current.inviteEmail.subject}
                            onChange={(subject) => update({ inviteEmail: { subject } })}
                        />
                        <Field>
                            <FieldLabel id={`${fieldId}-invite-body`}>Body</FieldLabel>
                            <div className="border rounded-md p-3 min-h-[160px] bg-background">
                                <LightEditor
                                    key={`invite-${editorKey}`}
                                    labelledBy={`${fieldId}-invite-body`}
                                    content={current.inviteEmail.body}
                                    onChange={(body) => update({ inviteEmail: { body } })}
                                    submitOnModEnter
                                    toolbar="floating"
                                    containerClassName="relative flex flex-col"
                                />
                            </div>
                            <FieldDescription>
                                Available placeholders: {'{email}'}, {'{orgName}'}, {'{domain}'}, {'{inviteLink}'}
                            </FieldDescription>
                        </Field>
                    </SettingsSection>
                </>
            )}

            <Separator />

            <SettingsSection title="Auto-add admin contact">
                <SwitchRow
                    label="Add owner to new user contacts"
                    description="Every new user starts with the organization owner as a contact."
                    checked={current.autoAddOwnerContact}
                    onChange={(autoAddOwnerContact) => update({ autoAddOwnerContact })}
                />
            </SettingsSection>

            {/* Never sent without hosted mail, so there is nothing to set. */}
            {mailEnabled && (
                <>
                    <Separator />

                    <SettingsSection title="Welcome mail">
                        <SwitchRow
                            label="Send welcome email"
                            description="Every new user gets it when their account is created."
                            checked={current.welcomeMail.enabled}
                            onChange={(enabled) => update({ welcomeMail: { enabled } })}
                        />

                        {current.welcomeMail.enabled && (
                            <>
                                <TextField
                                    label="Subject"
                                    value={current.welcomeMail.subject}
                                    onChange={(subject) => update({ welcomeMail: { subject } })}
                                />
                                <Field>
                                    <FieldLabel id={`${fieldId}-welcome-body`}>Body</FieldLabel>
                                    <div className="border rounded-md p-3 min-h-[160px] bg-background">
                                        <LightEditor
                                            key={`welcome-${editorKey}`}
                                            labelledBy={`${fieldId}-welcome-body`}
                                            content={current.welcomeMail.body}
                                            onChange={(body) => update({ welcomeMail: { body } })}
                                            submitOnModEnter
                                            toolbar="floating"
                                            containerClassName="relative flex flex-col"
                                        />
                                    </div>
                                    <FieldDescription>
                                        Available placeholders: {'{name}'}, {'{orgName}'}, {'{domain}'}
                                    </FieldDescription>
                                </Field>
                            </>
                        )}
                    </SettingsSection>
                </>
            )}
        </PageForm>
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
