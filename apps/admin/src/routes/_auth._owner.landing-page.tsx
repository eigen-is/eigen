// The admin app's Landing page route. Only the server's owner reaches it. It shows the Landing page settings, where
// the owner chooses what the public landing page shows besides Log in, such as extra buttons.

import { createFileRoute } from '@tanstack/react-router';
import { SettingsPage } from '@workspace/ui/components/layout/app';
import { LandingPageSettingsPage } from '../components/admin/landing-page-settings';

export const Route = createFileRoute('/_auth/_owner/landing-page')({
    component: LandingPageRoute,
});

function LandingPageRoute() {
    return (
        <SettingsPage title="Landing page">
            <LandingPageSettingsPage />
        </SettingsPage>
    );
}
