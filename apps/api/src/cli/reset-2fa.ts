// ./eigen reset-2fa: turns 2FA off for one account through the running API, for someone who lost their authenticator
// and their recovery codes. It is the way back in for an owner who can no longer sign in, since Admin never removes
// the owner's 2FA.

import type { RemoveTwoFactorResult } from '../lib/user/remove-two-factor';
import { callControl } from './control-socket';
import { createUi } from './ui';

export const RESET_TWO_FACTOR_USAGE = `Usage: ./eigen reset-2fa <email>

Turns off two-factor authentication (2FA) for the account with this address, for someone
who lost their authenticator and recovery codes. They sign in with their password alone
until they set 2FA up again, and get an email about it. Their sessions and app passwords
keep working. Devices they trusted ask for the code again once 2FA is set up again.`;

export async function resetTwoFactor(email: string | undefined): Promise<void> {
    const ui = await createUi(true);
    if (!email) return ui.fail('Name the account.', 'Run ./eigen reset-2fa <email>.');
    ui.intro('Remove 2FA');
    const res = await callControl('/reset-two-factor', ui.fail, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
    });
    if (!res.ok) {
        ui.fail(
            await res.text(),
            res.status === 404
                ? 'Check the address, then run ./eigen reset-2fa again.'
                : 'Run ./eigen logs eigen-api to see what went wrong.',
        );
    }
    const result: RemoveTwoFactorResult = await res.json();
    ui.outro(
        result.removed
            ? `2FA removed for ${result.email}. They sign in with their password alone.`
            : `2FA was already off for ${result.email}.`,
    );
}
