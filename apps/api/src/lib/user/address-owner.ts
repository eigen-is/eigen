// Who owns an address: a team, by its main address or an alias, an account, a role mailbox or nobody. The checks
// that hand an address out or read who holds it ask here, such as the hook that creates an account, a per-home
// restore, a team's address, a share and an event's guest. mailboxOf says which mailbox that owner's mail lands in,
// which also decides who may write from the address, for Postfix's lookup and a send from the web app alike.

import { teamOwnerId } from '@workspace/lib/types/owner';
import { addressLocalPart, memberAddress, reservedLocalPart } from '@workspace/lib/validation';
import { and, eq } from 'drizzle-orm';
import { alias as aliasedTable } from 'drizzle-orm/sqlite-core';
import { mailAddress } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../auth/auth';
import { getMailDomain, isInternalAddress, isRoleAddress } from '../config/server-config';
import { isGuest } from './guest';
import type { User } from './user';
import { getUserByEmail } from './user';

export type AddressOwner =
    | { kind: 'user'; user: User }
    | { kind: 'team'; teamId: string; mainAddress: string; mailbox: boolean; internalOnly: boolean; alias: boolean }
    | { kind: 'role' }
    | { kind: 'free' };

// An account beside a team's main address got past the check later, so the team keeps it; an alias yields to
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

// Why no new account may have this address: a team uses it, or its local part on the mail domain is reserved.
export async function accountAddressRefusal(address: string): Promise<'team' | 'reserved' | null> {
    if ((await addressOwner(address)).kind === 'team') return 'team';
    return isInternalAddress(address) && reservedLocalPart(addressLocalPart(address)) ? 'reserved' : null;
}

// The mailbox that takes mail to this owner's address, none for a deactivated person: the login that opens it and the
// Home that keeps it. Only a Home says whose it is, since an account beside a team's main address has the same login.
export function mailboxOf(owner: AddressOwner): { login: string; ownerId: string } | null {
    if (owner.kind === 'user' && !isGuest(owner.user) && !owner.user.deactivatedAt) {
        return { login: owner.user.email, ownerId: owner.user.id };
    }
    if (owner.kind === 'team' && owner.mailbox) return { login: owner.mainAddress, ownerId: teamOwnerId(owner.teamId) };
    return null;
}
