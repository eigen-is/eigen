// Who owns an address: a team, an account, a role mailbox, a name reserved on the mail domain, or nobody. The checks
// that hand an address out or read who holds it ask here, such as the hook that creates an account, a per-home restore
// and the stamp an event gives an address; delivery and the share and guest checks are to follow.

import { addressLocalPart, reservedLocalPart } from '@workspace/lib/validation';
import { eq } from 'drizzle-orm';
import { mailAddress, team } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../auth/auth';
import { isInternalAddress, isRoleAddress } from '../config/server-config';
import type { User } from './user';
import { getUserByEmail } from './user';

export type AddressOwner =
    | { kind: 'user'; user: User }
    | { kind: 'team'; teamId: string; internalOnly: boolean }
    | { kind: 'role' }
    | { kind: 'reserved'; teamMayTake: boolean }
    | { kind: 'free' };

// A team gets only an address no account holds, so an account beside a live team row was made later, past that check,
// and the team keeps it. A row whose team is gone misses the join, so a missed cleanup never routes mail to nobody.
export async function addressOwner(address: string): Promise<AddressOwner> {
    const lower = address.toLowerCase();
    const row = await getAuthDrizzleDb()
        .select({ teamId: team.id, internalOnly: mailAddress.internalOnly })
        .from(mailAddress)
        .innerJoin(team, eq(team.id, mailAddress.teamId))
        .where(eq(mailAddress.address, lower))
        .get();
    if (row) return { kind: 'team', ...row };
    const user = await getUserByEmail(lower);
    if (user) return { kind: 'user', user };
    if (!isInternalAddress(lower)) return { kind: 'free' };
    if (isRoleAddress(lower)) return { kind: 'role' };
    const reserved = reservedLocalPart(addressLocalPart(lower));
    return reserved ? { kind: 'reserved', teamMayTake: reserved === 'users' } : { kind: 'free' };
}
