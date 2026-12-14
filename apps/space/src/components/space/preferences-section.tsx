// The personal preferences that belong to no single app, such as the theme every app is drawn in and
// whether finishing something now and then celebrates. Each control saves to the personal settings as
// soon as it changes. The theme draws at once and saves in the background.

import { useSpaceSettings, useTheme, useUpdateSpaceSettings } from '@workspace/lib/space';
import { celebrationsOn, isUserTheme, THEMES } from '@workspace/lib/types/settings';
import { Label } from '@workspace/ui/components/label';
import { ErrorState, LoadingState, SwitchRow } from '@workspace/ui/components/layout/app';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select';

export function PreferencesSection() {
    const { data, isError } = useSpaceSettings();
    const update = useUpdateSpaceSettings();
    const { theme, setTheme } = useTheme();

    if (!data) return isError ? <ErrorState message="Failed to load your preferences." /> : <LoadingState />;

    return (
        <div className="space-y-6">
            <h2 className="text-lg font-medium">Appearance</h2>

            <div className="space-y-1.5">
                <Label htmlFor="theme">Theme</Label>
                <Select
                    value={theme}
                    onValueChange={(v) => {
                        if (isUserTheme(v)) setTheme(v);
                    }}
                >
                    <SelectTrigger id="theme" className="w-full sm:w-96">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {THEMES.map(({ value, label }) => (
                            <SelectItem key={value} value={value}>
                                {label}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                <p className="text-sm text-muted-foreground">System follows your computer's light or dark setting.</p>
            </div>

            <SwitchRow
                label="Celebrations"
                description="A small surprise now and then when you finish something."
                checked={celebrationsOn(data)}
                onChange={(celebrations) => update.mutate({ celebrations })}
            />
        </div>
    );
}
