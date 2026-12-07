// Space's Change password page: a settings page around the password form, which sends the change and returns to
// Space's start page when it is done. An account without a password has nothing to change, so it goes to Integrations.

import { createFileRoute, Navigate } from '@tanstack/react-router';
import { useHasPassword } from '@workspace/lib/auth';
import { SettingsPage } from '@workspace/ui/components/layout/app';
import { ChangePassword } from '../components/space/change-password';

export const Route = createFileRoute('/_auth/security/password')({
    component: PasswordComponent,
});

function PasswordComponent() {
    const { data: hasPassword } = useHasPassword();
    if (hasPassword === false) return <Navigate to="/services" replace />;
    return (
        <SettingsPage title="Change password">
            <ChangePassword />
        </SettingsPage>
    );
}
