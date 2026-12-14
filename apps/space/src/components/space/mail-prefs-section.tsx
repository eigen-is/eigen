// The Mail section of the account settings: single-key shortcuts on or off, and which conversation opens after
// one is archived, deleted or reported as spam. Each change saves at once through the space settings.

import { useSpaceSettings, useUpdateSpaceSettings } from '@workspace/lib/space';
import type { EmailSettings } from '@workspace/lib/types/settings';
import { Label } from '@workspace/ui/components/label';
import { ErrorState, LoadingState, SwitchRow } from '@workspace/ui/components/layout/app';
import { OptionSelect } from '@workspace/ui/components/option-select';

const AUTO_ADVANCE_OPTIONS = [
    { value: 'older', label: 'Go to the mail below (older)' },
    { value: 'newer', label: 'Go to the mail above (newer)' },
    { value: 'list', label: 'Go back to the list' },
] as const satisfies readonly { value: NonNullable<EmailSettings['autoAdvance']>; label: string }[];

export function MailPrefsSection() {
    const { data, isError } = useSpaceSettings();
    const update = useUpdateSpaceSettings();

    if (!data) return isError ? <ErrorState message="Failed to load your mail preferences." /> : <LoadingState />;

    return (
        <div className="space-y-6">
            <div>
                <h2 className="text-lg font-medium">Keyboard and navigation</h2>
                <p className="text-sm text-muted-foreground">
                    Speed up Mail with single-key shortcuts and choose where you land after acting on a conversation.
                </p>
            </div>

            <SwitchRow
                label="Keyboard shortcuts"
                description="Gmail-style single-key shortcuts in Mail: j/k navigate, e archives, and more. Press ? in Mail for the full list."
                checked={data.email?.keyboardShortcuts ?? false}
                onChange={(keyboardShortcuts) => update.mutate({ email: { keyboardShortcuts } })}
            />

            <div className="space-y-2">
                <Label htmlFor="auto-advance">After archiving, deleting, or reporting spam</Label>
                <OptionSelect
                    id="auto-advance"
                    value={data.email?.autoAdvance ?? 'older'}
                    onChange={(autoAdvance) => update.mutate({ email: { autoAdvance } })}
                    options={AUTO_ADVANCE_OPTIONS}
                    className="w-full sm:w-96"
                />
            </div>
        </div>
    );
}
