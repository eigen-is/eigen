// A team's own address on the mail domain, whether it is internal only, refusing mail from outside the server, and the
// members it reaches. Members read it with the team's settings, and an org admin sets or clears it there, once the team
// routes have checked the caller; Postfix's lookup expands it. The row lives in users3.db, where addressOwner reads it,
// so one address is never both a team's and an account's.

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
import { getMailDomain, isInternalAddress } from '../config/server-config';
import { ApiError } from '../core/errors';
import { addressOwner } from '../user/address-owner';
import { getTeamMembers } from './team';

const IN_USE = 'This address is already in use';
const NO_ADDRESS: TeamAddress = { address: null, internalOnly: false };

export function getTeamAddress(teamId: string): TeamAddress {
    const row = getAuthDrizzleDb()
        .select({ address: mailAddress.address, internalOnly: mailAddress.internalOnly })
        .from(mailAddress)
        .where(eq(mailAddress.teamId, teamId))
        .get();
    return row ?? NO_ADDRESS;
}

export async function setTeamAddress(teamId: string, wanted: TeamAddress): Promise<TeamAddress> {
    const db = getAuthDrizzleDb();
    if (wanted.address === null) {
        db.delete(mailAddress).where(eq(mailAddress.teamId, teamId)).run();
        return NO_ADDRESS;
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
            .values({ address, teamId, internalOnly: wanted.internalOnly })
            .onConflictDoNothing()
            .returning({ address: mailAddress.address })
            .all();
        // Another admin took it between the check and this write; the throw rolls the delete back.
        if (inserted.length === 0) throw new ApiError(409, IN_USE);
    });
    return { address, internalOnly: wanted.internalOnly };
}

// The members' addresses with a mailbox on this server, which the team's address reaches.
export async function teamMailboxes(teamId: string): Promise<string[]> {
    return (await getTeamMembers(teamId)).map((row) => row.user.email).filter(isInternalAddress);
}
