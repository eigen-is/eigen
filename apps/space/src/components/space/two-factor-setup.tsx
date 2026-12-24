// The walk through turning two-factor on, one step at a time: the QR code, a first code and the recovery codes, after
// the page's own start, which asks for the password. Space's two-factor page shows it, and so does the page an account
// lands on when the server requires 2FA. Each says where to go once the codes are saved.

import type { ReactNode } from 'react';
import { useState } from 'react';
import type { TwoFactorSecret } from './fa2';
import { TwoFactorCodesStep, TwoFactorQrStep, TwoFactorVerifyStep } from './fa2';

type SetupStep = 'qrcode' | 'verification' | 'recoverycodes';

type TwoFactorSetupProps = {
    start: (onEnabled: (secret: TwoFactorSecret) => void) => ReactNode;
    onSaved: () => void;
};

export function TwoFactorSetup({ start, onSaved }: TwoFactorSetupProps) {
    // The secret the password step made, and the step after it that shows.
    const [setup, setSetup] = useState<{ secret: TwoFactorSecret; step: SetupStep } | null>(null);
    const goTo = (step: SetupStep) => setSetup((current) => current && { ...current, step });

    if (!setup) return start((secret) => setSetup({ secret, step: 'qrcode' }));
    if (setup.step === 'qrcode') {
        return (
            <TwoFactorQrStep
                totpURI={setup.secret.totpURI}
                onBack={() => setSetup(null)}
                onContinue={() => goTo('verification')}
            />
        );
    }
    if (setup.step === 'verification') {
        return <TwoFactorVerifyStep onBack={() => goTo('qrcode')} onVerified={() => goTo('recoverycodes')} />;
    }
    return <TwoFactorCodesStep backupCodes={setup.secret.backupCodes} onSaved={onSaved} />;
}
