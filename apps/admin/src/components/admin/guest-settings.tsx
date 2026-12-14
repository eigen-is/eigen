// The owner's Guest access settings, who from outside gets in: whether anyone may ask for a guest sign-in code, even
// with nothing shared to them yet, whether members may share an item with anyone who has its link, and after how many
// idle days a guest account is deleted. Changes collect in a draft on a PageForm and save together through the
// server-settings hooks, once the days are a whole number in the range the server takes. The Guest access route
// shows it.

import { GUEST_INACTIVITY_DAYS_MAX, GUEST_INACTIVITY_DAYS_MIN } from '@workspace/lib/constants/settings';
import { useServerSettings, useUpdateServerSettings } from '@workspace/lib/settings';
import type { ServerSettings } from '@workspace/lib/types/settings';
import { Label } from '@workspace/ui/components/label';
import { LoadingState, PageForm, SettingsSection } from '@workspace/ui/components/layout/app';
import { Separator } from '@workspace/ui/components/separator';
import { Switch } from '@workspace/ui/components/switch';
import { useId } from 'react';
import { usePageDraft } from './hooks/use-page-draft';
import { NumberField } from './number-field';

export function GuestSettingsPage() {
    const { data: settings, isLoading } = useServerSettings();

    if (isLoading || !settings) {
        return <LoadingState />;
    }
    return <GuestSettingsForm guests={settings.guests} sharing={settings.sharing} />;
}

type GuestAccessSettings = Pick<ServerSettings, 'guests' | 'sharing'>;

// Mounted once the settings have loaded, so the draft starts from them.
function GuestSettingsForm(loaded: GuestAccessSettings) {
    const updateSettings = useUpdateServerSettings();
    const { draft, setDraft, current, changed, reset } = usePageDraft(loaded, (settings, patch) => ({
        guests: { ...settings.guests, ...patch.guests },
        sharing: { ...settings.sharing, ...patch.sharing },
    }));
    const fieldId = useId();

    const update = (patch: Partial<ServerSettings['guests']>) =>
        setDraft((prev) => ({ ...prev, guests: { ...prev.guests, ...patch } }));
    const days = current.guests.inactivityDays;
    const daysProblem =
        !(Number.isInteger(days) && days >= GUEST_INACTIVITY_DAYS_MIN && days <= GUEST_INACTIVITY_DAYS_MAX) &&
        `Use a whole number of days from ${GUEST_INACTIVITY_DAYS_MIN} to ${GUEST_INACTIVITY_DAYS_MAX}`;

    const handleSave = async () => {
        if (daysProblem) return false;
        await updateSettings.mutateAsync(draft);
        reset();
    };

    return (
        <PageForm changed={changed} onSubmit={handleSave} onReset={reset}>
            <SettingsSection
                title="Open signup"
                description="On, anyone can ask for a sign-in code with their email address, even before anything is shared with them. Off, only someone who has something shared with them gets a code."
            >
                <div className="flex items-center gap-3">
                    <Switch
                        id={`${fieldId}-open-signup`}
                        checked={current.guests.openSignup}
                        onCheckedChange={(openSignup) => update({ openSignup })}
                    />
                    <Label htmlFor={`${fieldId}-open-signup`}>Allow open guest signup</Label>
                </div>
            </SettingsSection>

            <Separator />

            <SettingsSection
                title="Public links"
                description="Members can share a file, folder or document with anyone who has its link. No account needed."
            >
                <div className="flex items-center gap-3">
                    <Switch
                        id={`${fieldId}-public-links`}
                        checked={current.sharing.publicLinks}
                        onCheckedChange={(publicLinks) => setDraft((prev) => ({ ...prev, sharing: { publicLinks } }))}
                    />
                    <Label htmlFor={`${fieldId}-public-links`}>Allow public links</Label>
                </div>
            </SettingsSection>

            <Separator />

            <SettingsSection
                title="Inactivity cleanup"
                description="Once a day, guest accounts that have not been active for this many days are deleted, unless they are deactivated. What was shared with them stays, so a guest who signs in again gets it back."
            >
                <NumberField
                    label="Days of inactivity before deletion"
                    min={GUEST_INACTIVITY_DAYS_MIN}
                    max={GUEST_INACTIVITY_DAYS_MAX}
                    value={days}
                    onChange={(inactivityDays) => update({ inactivityDays })}
                    error={daysProblem}
                />
            </SettingsSection>
        </PageForm>
    );
}
