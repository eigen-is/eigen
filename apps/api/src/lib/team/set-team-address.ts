// Gives a team its mail address, changes it or takes it away, when an org admin saves it in the team's settings. It
// refuses an address that is a person's or another team's, or that no team may have. After the save it ends the IMAP
// sessions on a mailbox the old address no longer opens, and closes a Home that opened with or without the mailbox.

import { teamOwnerId } from '@workspace/lib/types/owner';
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
import { evictHome } from '../home/get-home';
import { kickAddress } from '../mail/dovecot';
import { addressOwner } from '../user/address-owner';
import { getTeamAddress, NO_ADDRESS } from './team-address';

const IN_USE = 'This address is already in use';

export async function setTeamAddress(teamId: string, wanted: TeamAddress): Promise<TeamAddress> {
    const before = getTeamAddress(teamId);
    const saved = await saveAddress(teamId, wanted);
    const ownerId = teamOwnerId(teamId);
    if (before.mailbox && before.address && (!saved.mailbox || saved.address !== before.address)) {
        await kickAddress(before.address, ownerId);
    }
    // A Home decides once, when it opens, whether it has a mailbox.
    if (saved.mailbox !== before.mailbox) await evictHome(ownerId);
    return saved;
}

async function saveAddress(teamId: string, wanted: TeamAddress): Promise<TeamAddress> {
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
