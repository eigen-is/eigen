// A team's own address on the mail domain, and where its mail goes: into the team's own mailbox, or as a copy to each
// member, and then perhaps only from inside the server. An org admin sets it in the team's settings, the team's Home
// reads it as the address of its mail, and Postfix's lookup expands it to the members. The row lives in users3.db,
// where addressOwner reads it, so no address is both a team's and an account's.

import type { TeamAddress } from '@workspace/lib/types/settings';
import {
    addressLocalPart,
    memberAddress,
    validateEmailAddress,
    validateTeamLocalPart,
} from '@workspace/lib/validation';
import { eq } from 'drizzle-orm';
import { mailAddress } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../auth/auth';
import { getMailDomain, isHostedAddress, isInternalAddress } from '../config/server-config';
import { ApiError } from '../core/errors';
import { addressOwner } from '../user/address-owner';
import { getTeamMembers } from './team';

const IN_USE = 'This address is already in use';
const NO_ADDRESS: TeamAddress = { address: null, mailbox: false, internalOnly: false };

export function getTeamAddress(teamId: string): TeamAddress {
    const row = getAuthDrizzleDb()
        .select({ address: mailAddress.address, mailbox: mailAddress.mailbox, internalOnly: mailAddress.internalOnly })
        .from(mailAddress)
        .where(eq(mailAddress.teamId, teamId))
        .get();
    return row ?? NO_ADDRESS;
}

// The address of the team's own mailbox, or null when its mail goes to the members or this server hosts no mail.
export function teamMailboxAddress(teamId: string): string | null {
    const { address, mailbox } = getTeamAddress(teamId);
    return address && mailbox && isHostedAddress(address) ? address : null;
}

export async function setTeamAddress(teamId: string, wanted: TeamAddress): Promise<TeamAddress> {
    const db = getAuthDrizzleDb();
    if (wanted.address === null) {
        db.delete(mailAddress).where(eq(mailAddress.teamId, teamId)).run();
        return NO_ADDRESS;
    }
    const { mailbox, internalOnly } = wanted;
    if (mailbox && internalOnly) {
        throw new ApiError(400, "A team mailbox can't be internal only, because it must hear the answers to its mail");
    }
    const address = memberAddress(wanted.address, getMailDomain());
    if (!validateEmailAddress(address) || !isInternalAddress(address)) {
        throw new ApiError(400, "A team's address must be on this server's mail domain");
    }
    const problem = validateTeamLocalPart(addressLocalPart(address));
    if (problem) throw new ApiError(400, problem);
    const owner = await addressOwner(address);
    if (owner.kind === 'user' || (owner.kind === 'team' && owner.teamId !== teamId)) throw new ApiError(409, IN_USE);

    db.transaction((tx) => {
        // One address per team: a new one frees the old at once.
        tx.delete(mailAddress).where(eq(mailAddress.teamId, teamId)).run();
        const inserted = tx
            .insert(mailAddress)
            .values({ address, teamId, mailbox, internalOnly })
            .onConflictDoNothing()
            .returning({ address: mailAddress.address })
            .all();
        // Another admin took it between the check and this write; the throw rolls the delete back.
        if (inserted.length === 0) throw new ApiError(409, IN_USE);
    });
    return { address, mailbox, internalOnly };
}

// The members' addresses with a mailbox on this server, where copies of the team's mail go.
export async function teamMemberAddresses(teamId: string): Promise<string[]> {
    return (await getTeamMembers(teamId)).map((row) => row.user.email).filter(isInternalAddress);
}
