// A team's own address on the mail domain, and whether it is internal only, refusing mail from outside the server.
// Members read it with the team's settings, and an org admin sets or clears it there. The row lives in users3.db, where
// addressOwner reads it, so one address is never both a team's and an account's. The team routes call this once they
// have checked the caller.

import type { TeamAddress } from '@workspace/lib/types/settings';
import { addressLocalPart, validateEmailAddress, validateTeamLocalPart } from '@workspace/lib/validation';
import { and, eq, isNotNull, notExists } from 'drizzle-orm';
import { mailAddress, team } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../auth/auth';
import { isInternalAddress } from '../config/server-config';
import { ApiError } from '../core/errors';
import { addressOwner } from '../user/address-owner';

const IN_USE = 'This address is already in use';

export function getTeamAddress(teamId: string): TeamAddress {
    const row = getAuthDrizzleDb()
        .select({ address: mailAddress.address, internalOnly: mailAddress.internalOnly })
        .from(mailAddress)
        .where(eq(mailAddress.teamId, teamId))
        .get();
    return row ?? { address: null, internalOnly: false };
}

export async function setTeamAddress(teamId: string, wanted: TeamAddress): Promise<TeamAddress> {
    const db = getAuthDrizzleDb();
    if (wanted.address === null) {
        db.delete(mailAddress).where(eq(mailAddress.teamId, teamId)).run();
        return { address: null, internalOnly: false };
    }
    const address = wanted.address.trim().toLowerCase();
    if (!validateEmailAddress(address) || !isInternalAddress(address)) {
        throw new ApiError(400, "A team's address must be on this server's mail domain");
    }
    const problem = validateTeamLocalPart(addressLocalPart(address));
    if (problem) throw new ApiError(400, problem);
    const owner = await addressOwner(address);
    if (owner.kind === 'user' || (owner.kind === 'team' && owner.teamId !== teamId)) throw new ApiError(409, IN_USE);

    db.transaction((tx) => {
        // A row whose team is gone is free to addressOwner, but its primary key would block the insert.
        tx.delete(mailAddress)
            .where(
                and(
                    eq(mailAddress.address, address),
                    isNotNull(mailAddress.teamId),
                    notExists(tx.select({ id: team.id }).from(team).where(eq(team.id, mailAddress.teamId))),
                ),
            )
            .run();
        // One address per team: a new one frees the old at once.
        tx.delete(mailAddress).where(eq(mailAddress.teamId, teamId)).run();
        const inserted = tx
            .insert(mailAddress)
            .values({ address, teamId, internalOnly: wanted.internalOnly })
            .onConflictDoNothing()
            .returning({ address: mailAddress.address })
            .all();
        // Another admin took it between the check and this write; the throw rolls both deletes back.
        if (inserted.length === 0) throw new ApiError(409, IN_USE);
    });
    return { address, internalOnly: wanted.internalOnly };
}
