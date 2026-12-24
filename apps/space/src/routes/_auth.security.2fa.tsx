// Space's two-factor authentication page. With it off, it walks through the setup steps; with it on, it shows the
// state and the form that turns it off again. Either way asks for the password, so an account without one goes to
// Integrations.

import { createFileRoute, Navigate, useNavigate } from '@tanstack/react-router';
import { useHasPassword, useTwoFactorEnabled } from '@workspace/lib/auth';
import { SettingsPage } from '@workspace/ui/components/layout/app';
import { useState } from 'react';
import { TwoFactorDisable } from '../components/space/fa2';
import { TwoFactorSetup } from '../components/space/two-factor-setup';

export const Route = createFileRoute('/_auth/security/2fa')({
    component: TwoFaComponent,
});

function TwoFaComponent() {
    const { data: hasPassword } = useHasPassword();
    const { data: twoFactorEnabled, isPending } = useTwoFactorEnabled();
    const navigate = useNavigate();
    // The setup stays until the user leaves: its last step shows the recovery codes after two-factor is already on.
    const [settingUp, setSettingUp] = useState(false);

    if (hasPassword === false) return <Navigate to="/services" replace />;
    if (isPending) return null;

    return (
        <SettingsPage title="Two-factor authentication">
            {twoFactorEnabled && !settingUp ? (
                <TwoFactorDisable />
            ) : (
                <TwoFactorSetup
                    onStart={() => setSettingUp(true)}
                    onSaved={() => navigate({ to: '/', ignoreBlocker: true })}
                />
            )}
        </SettingsPage>
    );
}
