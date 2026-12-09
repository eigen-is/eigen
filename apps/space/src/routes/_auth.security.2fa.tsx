// Space's two-factor authentication page. With it off, it walks through the setup steps; with it on, it shows the
// state and the form that turns it off again, and once that is done, the way to sign out other devices. Either way
// asks for the password, so an account without one goes to Integrations.

import { createFileRoute, Navigate } from '@tanstack/react-router';
import { useHasPassword, useTwoFactorEnabled } from '@workspace/lib/auth';
import { SettingsPage } from '@workspace/ui/components/layout/app';
import { Separator } from '@workspace/ui/components/separator';
import { ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import type { TwoFactorSecret } from '../components/space/fa2';
import {
    OtherDevicesHint,
    TwoFactorCodesStep,
    TwoFactorDisable,
    TwoFactorPasswordStep,
    TwoFactorQrStep,
    TwoFactorVerifyStep,
} from '../components/space/fa2';

export const Route = createFileRoute('/_auth/security/2fa')({
    component: TwoFaComponent,
});

type SetupStep = 'qrcode' | 'verification' | 'recoverycodes';

function TwoFaComponent() {
    const { data: hasPassword } = useHasPassword();
    const { data: twoFactorEnabled, isPending } = useTwoFactorEnabled();
    // The secret the password step turned on, and the step after it that shows.
    const [setup, setSetup] = useState<{ secret: TwoFactorSecret; step: SetupStep } | null>(null);
    const [turnedOff, setTurnedOff] = useState(false);

    if (hasPassword === false) return <Navigate to="/services" replace />;
    if (isPending) return null;

    // Setup's steps stay until the user leaves: its last one shows the backup codes after two-factor is already on.
    if (twoFactorEnabled && !setup) {
        return (
            <SettingsPage title="Two-factor authentication">
                <div className="space-y-6">
                    <div className="flex items-center gap-3 text-sm">
                        <ShieldCheck className="h-5 w-5 text-primary" />
                        <span>Two-factor authentication is enabled on your account.</span>
                    </div>
                    <Separator />
                    <TwoFactorDisable onDisabled={() => setTurnedOff(true)} />
                </div>
            </SettingsPage>
        );
    }

    const goTo = (step: SetupStep) => setSetup((current) => current && { ...current, step });

    return (
        <SettingsPage title="Two-factor authentication">
            <div className="space-y-8 pb-20">
                <p className="text-muted-foreground">
                    Add an extra layer of security to your account by enabling two-factor authentication.
                </p>
                {turnedOff && <OtherDevicesHint />}
                <Separator />
                {!setup && <TwoFactorPasswordStep onEnabled={(secret) => setSetup({ secret, step: 'qrcode' })} />}
                {setup?.step === 'qrcode' && (
                    <TwoFactorQrStep
                        totpURI={setup.secret.totpURI}
                        onBack={() => setSetup(null)}
                        onContinue={() => goTo('verification')}
                    />
                )}
                {setup?.step === 'verification' && (
                    <TwoFactorVerifyStep onBack={() => goTo('qrcode')} onVerified={() => goTo('recoverycodes')} />
                )}
                {setup?.step === 'recoverycodes' && <TwoFactorCodesStep backupCodes={setup.secret.backupCodes} />}
            </div>
        </SettingsPage>
    );
}
