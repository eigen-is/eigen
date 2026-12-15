// A team's own address on the mail domain, and where its mail goes: into the team's own mailbox, or as a copy to each
// member, and then perhaps only from inside the server. The team's Home reads it as the address of its mail, the
// browser as an account to switch to, and Postfix's lookup expands it to the members. It is the team's one unmarked
// row in users3.db, beside any extra addresses, and setTeamAddress writes it.

import type { TeamAddress } from '@workspace/lib/types/settings';
import { and, eq } from 'drizzle-orm';
import { mailAddress } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../auth/auth';
import { isHostedAddress, isInternalAddress } from '../config/server-config';
import { getTeamMembers } from './team';

export const NO_ADDRESS: TeamAddress = { address: null, mailbox: false, internalOnly: false };

export function getTeamAddress(teamId: string): TeamAddress {
    const row = getAuthDrizzleDb()
        .select({ address: mailAddress.address, mailbox: mailAddress.mailbox, internalOnly: mailAddress.internalOnly })
        .from(mailAddress)
        .where(and(eq(mailAddress.teamId, teamId), eq(mailAddress.alias, false)))
        .get();
    return row ?? NO_ADDRESS;
}

export function getTeamAliases(teamId: string): string[] {
    return getAuthDrizzleDb()
        .select({ address: mailAddress.address })
        .from(mailAddress)
        .where(and(eq(mailAddress.teamId, teamId), eq(mailAddress.alias, true)))
        .orderBy(mailAddress.address)
        .all()
        .map((row) => row.address);
}

// The address of the team's own mailbox, or null when its mail goes to the members or this server hosts no mail.
export function teamMailboxAddress(teamId: string): string | null {
    const { address, mailbox } = getTeamAddress(teamId);
    return address && mailbox && isHostedAddress(address) ? address : null;
}

// The members' addresses with a mailbox on this server, where copies of the team's mail go.
export async function teamMemberAddresses(teamId: string): Promise<string[]> {
    return (await getTeamMembers(teamId)).map((row) => row.user.email).filter(isInternalAddress);
}
