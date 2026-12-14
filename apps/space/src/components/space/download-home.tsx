// The body of Space's Data export page: what a download of the user's data will hold, and its button. The
// export is not built yet, so the button stays disabled.

import { Button } from '@workspace/ui/components/button';
import { SettingRow, SettingsRows, SettingsSection } from '@workspace/ui/components/layout/app';
import { Download } from 'lucide-react';

export function DownloadHome() {
    return (
        <SettingsSection>
            <SettingsRows>
                <SettingRow
                    label="Your data"
                    description="A complete archive of everything you keep in Eigen. Not available yet, a future release adds it."
                >
                    <Button disabled>
                        <Download />
                        Download your data
                    </Button>
                </SettingRow>
            </SettingsRows>
        </SettingsSection>
    );
}
