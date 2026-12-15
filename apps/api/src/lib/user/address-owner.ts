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
    | { kind: 'team'; teamId: string; address: string; mailbox: boolean; internalOnly: boolean; alias: boolean }
    | { kind: 'role' }
    | { kind: 'free' };

// A team gets only an address no account holds, so an account beside a team's main address was made later, past that
// check, and the team keeps it. An extra address yields to an account, so nobody loses their own mail to a team. Off
// the mail domain no row is a team's, so a changed domain frees the old addresses.
export async function addressOwner(address: string): Promise<AddressOwner> {
    const stored = memberAddress(address, getMailDomain());
    const main = aliasedTable(mailAddress, 'main');
    // The address's row joined to its team's main row, which alone holds where the team's mail goes.
    const row = isInternalAddress(stored)
        ? getAuthDrizzleDb()
              .select({
                  teamId: main.teamId,
                  address: main.address,
                  mailbox: main.mailbox,
                  internalOnly: main.internalOnly,
                  alias: mailAddress.alias,
              })
              .from(mailAddress)
              .innerJoin(main, and(eq(main.teamId, mailAddress.teamId), eq(main.alias, false)))
              .where(eq(mailAddress.address, stored))
              .get()
        : undefined;
    const team = row?.teamId ? { kind: 'team' as const, ...row, teamId: row.teamId } : null;
    if (team && !team.alias) return team;
    const user = await getUserByEmail(stored);
    if (user) return { kind: 'user', user };
    if (team) return team;
    return isRoleAddress(stored) ? { kind: 'role' } : { kind: 'free' };
}
