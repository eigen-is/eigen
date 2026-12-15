// Who owns an address: a team, by its main or an extra address, an account, a role mailbox or nobody. The checks that
// hand an address out or read who holds it ask here, such as the hook that creates an account, a per-home restore, a
// team's address, a share, an event's guest and the stamp an event gives an address.

import { memberAddress } from '@workspace/lib/validation';
import { and, eq } from 'drizzle-orm';
import { alias as aliasedTable } from 'drizzle-orm/sqlite-core';
import { mailAddress } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../auth/auth';
import { getMailDomain, isInternalAddress, isRoleAddress } from '../config/server-config';
import type { User } from './user';
import { getUserByEmail } from './user';

export type AddressOwner =
    | { kind: 'user'; user: User }
    | { kind: 'team'; teamId: string; mainAddress: string; mailbox: boolean; internalOnly: boolean; alias: boolean }
    | { kind: 'role' }
    | { kind: 'free' };

// An account beside a team's main address got past the check later, so the team keeps it; an extra address yields to
// an account, so nobody loses their own mail to a team. Off the mail domain no row counts.
export async function addressOwner(address: string): Promise<AddressOwner> {
    const stored = memberAddress(address, getMailDomain());
    const user = await getUserByEmail(stored);
    if (isInternalAddress(stored)) {
        // The team's main row alone holds where its mail goes.
        const main = aliasedTable(mailAddress, 'main');
        const row = getAuthDrizzleDb()
            .select({
                teamId: main.teamId,
                mainAddress: main.address,
                mailbox: main.mailbox,
                internalOnly: main.internalOnly,
                alias: mailAddress.alias,
            })
            .from(mailAddress)
            .innerJoin(main, and(eq(main.teamId, mailAddress.teamId), eq(main.alias, false)))
            .where(eq(mailAddress.address, stored))
            .get();
        if (row?.teamId && !(row.alias && user)) return { kind: 'team', ...row, teamId: row.teamId };
    }
    if (user) return { kind: 'user', user };
    return isRoleAddress(stored) ? { kind: 'role' } : { kind: 'free' };
}
