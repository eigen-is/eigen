// Turns a user's 2FA off without their authenticator, for someone who lost it and their recovery codes, such as from
// Admin's Remove 2FA or the server's command line. Like the disable in Space it clears the flag and the secret and
// forgets every device the user trusted. Sessions and app passwords stay. The person gets a mail that says who
// removed it and when.

import { and, eq } from 'drizzle-orm';
import { twoFactor, user as userTable } from '../../../auth-schema';
import { forgetTrustedDevices, getAuthDrizzleDb } from '../auth/auth';
import { getOrgName } from '../config/server-config';
import { composeTwoFactorRemovedEmail } from '../mailer/mail-composers';
import { sendMail } from '../mailer/mailer';
import type { User } from './user';

export type RemoveTwoFactorResult = { email: string; removed: boolean };

export function removeTwoFactor(target: User, removedBy: User | null): boolean {
    const removed = getAuthDrizzleDb().transaction((tx) => {
        tx.delete(twoFactor).where(eq(twoFactor.userId, target.id)).run();
        forgetTrustedDevices(tx, target.id);
        const turnedOff = tx
            .update(userTable)
            .set({ twoFactorEnabled: false })
            .where(and(eq(userTable.id, target.id), eq(userTable.twoFactorEnabled, true)))
            .returning({ id: userTable.id })
            .get();
        return turnedOff !== undefined;
    });
    if (removed) {
        sendMail(composeTwoFactorRemovedEmail(target, removedBy, new Date(), getOrgName())).catch((error) =>
            console.error('[two-factor] Failed to send the removal notice:', error),
        );
    }
    return removed;
}
