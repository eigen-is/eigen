// Space's two-factor authentication page. With it off, it walks through the setup steps; with it on, it shows the
// state and the form that turns it off again. Either way asks for the password, so an account without one goes to
// Integrations.

import { createFileRoute, Navigate } from '@tanstack/react-router';
import { useHasPassword, useTwoFactorEnabled } from '@workspace/lib/auth';
import { LoadStatus, SettingsPage } from '@workspace/ui/components/layout/app';
import { TwoFactorDisable, TwoFactorPasswordStep } from '../components/space/fa2';
import { TwoFactorSetup } from '../components/space/two-factor-setup';

export const Route = createFileRoute('/_auth/security/2fa')({
    component: TwoFaComponent,
});

function TwoFaComponent() {
    const navigate = Route.useNavigate();
    const { data: hasPassword } = useHasPassword();
    const { data: twoFactorEnabled, error } = useTwoFactorEnabled();

    if (hasPassword === false) return <Navigate to="/services" replace />;

    return (
        <SettingsPage title="Two-factor authentication">
            {/* Two-factor is on before the last step, whose recovery codes show once, so only the start depends on it. */}
            {twoFactorEnabled === undefined ? (
                <LoadStatus what="your two-factor authentication" error={error} />
            ) : (
                <TwoFactorSetup
                    start={(onEnabled) =>
                        twoFactorEnabled ? <TwoFactorDisable /> : <TwoFactorPasswordStep onEnabled={onEnabled} />
                    }
                    onSaved={() => navigate({ to: '/', ignoreBlocker: true })}
                />
            )}
        </SettingsPage>
    );
}
