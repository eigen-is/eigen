// Space's Signed-in devices page: a settings page around the list of browsers signed in to the account. It asks for no
// password, so it shows for every account, one that signs in only by SSO included.

import { createFileRoute } from '@tanstack/react-router';
import { SettingsPage } from '@workspace/ui/components/layout/app';
import { SignedInDevices } from '../components/space/signed-in-devices';

export const Route = createFileRoute('/_auth/security/devices')({
    component: DevicesComponent,
});

function DevicesComponent() {
    return (
        <SettingsPage title="Signed-in devices">
            <SignedInDevices />
        </SettingsPage>
    );
}
