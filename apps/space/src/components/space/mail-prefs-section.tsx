// The Mail section of the account settings: single-key shortcuts on or off, and which conversation opens after
// one is archived, deleted or reported as spam. Each change saves at once through the space settings.

import { useSpaceSettings, useUpdateSpaceSettings } from '@workspace/lib/space';
import type { EmailSettings } from '@workspace/lib/types/settings';
import {
    LoadErrorState,
    LoadingState,
    SettingsRows,
    SettingsSection,
    SwitchRow,
} from '@workspace/ui/components/layout/app';
import { SelectField } from '@workspace/ui/components/select-field';

const AUTO_ADVANCE_OPTIONS = [
    { value: 'older', label: 'Go to the mail below (older)' },
    { value: 'newer', label: 'Go to the mail above (newer)' },
    { value: 'list', label: 'Go back to the list' },
] as const satisfies readonly { value: NonNullable<EmailSettings['autoAdvance']>; label: string }[];

export function MailPrefsSection() {
    const { data, error } = useSpaceSettings();
    const update = useUpdateSpaceSettings();

    if (!data) return error ? <LoadErrorState what="your mail preferences" error={error} /> : <LoadingState />;

    return (
        <SettingsSection title="Keyboard and navigation">
            <SettingsRows>
                <SwitchRow
                    label="Keyboard shortcuts"
                    description="Gmail-style single-key shortcuts in Mail: j/k navigate, e archives, and more. Press ? in Mail for the full list."
                    checked={data.email?.keyboardShortcuts ?? false}
                    onChange={(keyboardShortcuts) => update.mutate({ email: { keyboardShortcuts } })}
                />
                <SelectField
                    label="After archiving, deleting, or reporting spam"
                    value={data.email?.autoAdvance ?? 'older'}
                    onChange={(autoAdvance) => update.mutate({ email: { autoAdvance } })}
                    options={AUTO_ADVANCE_OPTIONS}
                />
            </SettingsRows>
        </SettingsSection>
    );
}
