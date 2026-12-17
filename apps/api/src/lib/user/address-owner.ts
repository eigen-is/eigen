// Who owns an address: a team, by its main address or an alias, an account, a role mailbox or nobody. The checks
// that hand an address out or read who holds it ask here, such as the hook that creates an account, a per-home
// restore, a team's address, a share and an event's guest. mailboxOf says which mailbox the address's mail lands in,
// which also decides who may write from it, for Postfix's lookup and the web app's drafts alike.

import { teamOwnerId } from '@workspace/lib/types/owner';
import { memberAddress, wireAddress } from '@workspace/lib/validation';
import { and, eq } from 'drizzle-orm';
import { alias as aliasedTable } from 'drizzle-orm/sqlite-core';
import { mailAddress } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../auth/auth';
import { getMailDomain, isInternalAddress, isRoleAddress } from '../config/server-config';
import { isGuest } from './guest';
import type { User } from './user';
import { getOrgAdmins, getUserByEmail } from './user';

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

// The mailbox mail to `address` lands in, or null. `login` signs in to it and `ownerId` is the Home that holds it;
// an account beside a team's main address shares its login, never its owner.
export async function mailboxOf(address: string): Promise<{ login: string; ownerId?: string } | null> {
    if (!isInternalAddress(address)) return null;
    const owner = await addressOwner(address);
    if (owner.kind === 'user') return isGuest(owner.user) ? null : { login: owner.user.email, ownerId: owner.user.id };
    // RFC 5321 asks every server to take postmaster@, but with no admin to hand it to, a message taken here would
    // only bounce after the sender left; refused at RCPT, the sender hears it at once.
    if (owner.kind === 'role') return (await hostedAdmins()).length ? { login: wireAddress(address) } : null;
    if (owner.kind !== 'team' || !owner.mailbox) return null;
    return { login: owner.mainAddress, ownerId: teamOwnerId(owner.teamId) };
}

export async function hostedAdmins(): Promise<User[]> {
    return (await getOrgAdmins()).filter((admin) => !admin.deactivatedAt && isInternalAddress(admin.email));
}
