// The admin app's Appearance route. Only the server's owner reaches it. It shows the Appearance settings, where the
// owner gives this server its own name, logo, colors and sizes.

import { createFileRoute } from '@tanstack/react-router';
import { SettingsPage } from '@workspace/ui/components/layout/app';
import { AppearanceSettingsPage } from '../components/admin/appearance-settings';

export const Route = createFileRoute('/_auth/_owner/appearance')({
    component: AppearanceRoute,
});

function AppearanceRoute() {
    return (
        <SettingsPage title="Appearance">
            <AppearanceSettingsPage />
        </SettingsPage>
    );
}
