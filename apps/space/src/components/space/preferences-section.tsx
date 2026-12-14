// The personal preferences that belong to no single app, such as the theme every app is drawn in and
// whether finishing something now and then celebrates. Each control saves to the personal settings as
// soon as it changes. The theme draws at once and saves in the background.

import { useSpaceSettings, useTheme, useUpdateSpaceSettings } from '@workspace/lib/space';
import { celebrationsOn, THEMES } from '@workspace/lib/types/settings';
import {
    ErrorState,
    LoadingState,
    SettingsRows,
    SettingsSection,
    SwitchRow,
} from '@workspace/ui/components/layout/app';
import { SelectField } from '@workspace/ui/components/select-field';

export function PreferencesSection() {
    const { data, isError } = useSpaceSettings();
    const update = useUpdateSpaceSettings();
    const { theme, setTheme } = useTheme();

    if (!data) return isError ? <ErrorState message="Failed to load your preferences." /> : <LoadingState />;

    return (
        <SettingsSection>
            <SettingsRows>
                <SelectField
                    label="Theme"
                    description="System follows your computer's light or dark setting."
                    value={theme}
                    onChange={setTheme}
                    options={THEMES}
                />
                <SwitchRow
                    label="Celebrations"
                    description="A small surprise now and then when you finish something."
                    checked={celebrationsOn(data)}
                    onChange={(celebrations) => update.mutate({ celebrations })}
                />
            </SettingsRows>
        </SettingsSection>
    );
}
