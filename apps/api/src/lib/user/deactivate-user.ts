// Deactivates an account, such as from Admin's Deactivate or a login system over SCIM: every session ends, the mail
// apps signed in over IMAP are cut off, and the password and app passwords stop working until an admin reactivates
// it. Nothing is deleted, so the mail and files stay for whoever takes over. The security log names who did it. A
// repeat runs every step again but the log line, so a retry finishes a deactivation that stopped halfway.

import { setUserActive } from '../auth/auth';
import { kickImap } from '../mail/dovecot';
import { logAdmin } from '../security-log/security-log';
import { referenceOfUser } from './references';
import type { User } from './user';

export async function deactivateUser(target: User, by: User | 'scim'): Promise<void> {
    await setUserActive(target.id, false);
    await kickImap(target);
    if (!target.deactivatedAt) logAdmin(by, { action: 'user.deactivated', target: referenceOfUser(target) });
}
