// Signs a person out everywhere: their sessions, their app passwords and the browsers they trusted to skip the 2FA
// code, then their open IMAP sessions. Their password stays, so a mail or DAV app on it signs straight back in. The
// code that ends someone's access calls it, such as an admin's password reset.

import { eq } from 'drizzle-orm';
import { apikey } from '../../../auth-schema';
import { kickImap } from '../mail/dovecot';
import type { User } from '../user';
import { auth, forgetTrustedDevices, getAuthDrizzleDb } from './auth';

export async function signOutEverywhere(user: User): Promise<void> {
    await (await auth.$context).internalAdapter.deleteUserSessions(user.id);
    getAuthDrizzleDb().delete(apikey).where(eq(apikey.referenceId, user.id)).run();
    forgetTrustedDevices(user.id);
    // Last, so a mail app that reconnects at once meets the new state.
    await kickImap(user);
}
