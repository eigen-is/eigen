// Space's Signed-in browsers page: a settings page around the list of browsers signed in to the account. It asks for
// no password, so it shows for every account, one that signs in only by SSO included.

import { createFileRoute } from '@tanstack/react-router';
import { SettingsPage } from '@workspace/ui/components/layout/app';
import { SignedInBrowsers } from '../components/space/signed-in-browsers';

export const Route = createFileRoute('/_auth/security/browsers')({
    component: BrowsersComponent,
});

function BrowsersComponent() {
    return (
        <SettingsPage title="Signed-in browsers">
            <SignedInBrowsers />
        </SettingsPage>
    );
}
