// Who owns an address: a team, an account, a role mailbox or nobody. The checks that hand an address out or read who
// holds it ask here, such as the hook that creates an account, a per-home restore, a team's address, a share, an
// event's guest and the stamp an event gives an address.

import { memberAddress } from '@workspace/lib/validation';
import { eq } from 'drizzle-orm';
import { mailAddress } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../auth/auth';
import { getMailDomain, isInternalAddress, isRoleAddress } from '../config/server-config';
import type { User } from './user';
import { getUserByEmail } from './user';

export type AddressOwner =
    | { kind: 'user'; user: User }
    | { kind: 'team'; teamId: string; mailbox: boolean; internalOnly: boolean }
    | { kind: 'role' }
    | { kind: 'free' };

// A team gets only an address no account holds, so an account beside a team's row was made later, past that check,
// and the team keeps it. Off the mail domain no row is a team's, so a changed domain frees the old addresses.
export async function addressOwner(address: string): Promise<AddressOwner> {
    const stored = memberAddress(address, getMailDomain());
    if (isInternalAddress(stored)) {
        const row = getAuthDrizzleDb()
            .select({
                teamId: mailAddress.teamId,
                mailbox: mailAddress.mailbox,
                internalOnly: mailAddress.internalOnly,
            })
            .from(mailAddress)
            .where(eq(mailAddress.address, stored))
            .get();
        if (row?.teamId) {
            return { kind: 'team', teamId: row.teamId, mailbox: row.mailbox, internalOnly: row.internalOnly };
        }
    }
    const user = await getUserByEmail(stored);
    if (user) return { kind: 'user', user };
    return isRoleAddress(stored) ? { kind: 'role' } : { kind: 'free' };
}
