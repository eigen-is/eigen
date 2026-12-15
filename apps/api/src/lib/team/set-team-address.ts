// Gives a team its main mail address, changes it or takes it away, and adds or removes one extra address, when an org
// admin does so on the team's page. It refuses an address that is a person's or another team's, or that no team may
// have. A renamed main address stays on as an extra one. After a change of the main address it ends the IMAP sessions
// the old one no longer opens, and closes a Home that opened with or without the mailbox.

import { TEAM_ALIASES_MAX } from '@workspace/lib/constants/settings';
import { teamOwnerId } from '@workspace/lib/types/owner';
import type { TeamAddress } from '@workspace/lib/types/settings';
import {
    addressLocalPart,
    memberAddress,
    validateAliasLocalPart,
    validateEmailAddress,
    validateTeamLocalPart,
} from '@workspace/lib/validation';
import { and, eq } from 'drizzle-orm';
import { mailAddress } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../auth/auth';
import { getMailDomain, isInternalAddress } from '../config/server-config';
import { ApiError } from '../core/errors';
import { evictHome } from '../home/get-home';
import { kickAddress } from '../mail/dovecot';
import { addressOwner } from '../user/address-owner';
import { getTeamAddress, NO_ADDRESS } from './team-address';

const IN_USE = 'This address is already in use';

type SavedAddress = TeamAddress & { removed: string[] };

// `removed` is the extra addresses that go when the main one is taken away.
export async function setTeamAddress(teamId: string, wanted: TeamAddress): Promise<SavedAddress> {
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

// The address it added, or null when the team has it already.
export async function addTeamAlias(teamId: string, typed: string): Promise<string | null> {
    const address = await usableAddress(typed, validateAliasLocalPart);
    return getAuthDrizzleDb().transaction((tx) => {
        const held = tx
            .select({ address: mailAddress.address, alias: mailAddress.alias })
            .from(mailAddress)
            .where(eq(mailAddress.teamId, teamId))
            .all();
        if (held.some((row) => row.address === address)) return null;
        if (held.every((row) => row.alias)) throw new ApiError(400, 'Give the team an address first');
        if (held.filter((row) => row.alias).length >= TEAM_ALIASES_MAX) {
            throw new ApiError(400, `A team can have up to ${TEAM_ALIASES_MAX} extra addresses`);
        }
        const added = tx
            .insert(mailAddress)
            .values({ address, teamId, alias: true })
            .onConflictDoNothing()
            .returning({ address: mailAddress.address })
            .all();
        if (added.length === 0) throw new ApiError(409, IN_USE);
        return address;
    });
}

// The address it removed, or null when it is none of the team's extra ones.
export function removeTeamAlias(teamId: string, typed: string): string | null {
    const address = memberAddress(typed, getMailDomain());
    const removed = getAuthDrizzleDb()
        .delete(mailAddress)
        .where(and(eq(mailAddress.address, address), eq(mailAddress.teamId, teamId), eq(mailAddress.alias, true)))
        .returning({ address: mailAddress.address })
        .all();
    return removed.length > 0 ? address : null;
}

async function saveAddress(teamId: string, wanted: TeamAddress): Promise<SavedAddress> {
    const db = getAuthDrizzleDb();
    if (wanted.address === null) {
        const deleted = db
            .delete(mailAddress)
            .where(eq(mailAddress.teamId, teamId))
            .returning({ address: mailAddress.address, alias: mailAddress.alias })
            .all();
        const removed = deleted.filter((row) => row.alias).map((row) => row.address);
        return { ...NO_ADDRESS, removed: removed.sort() };
    }
    const { mailbox, internalOnly } = wanted;
    if (mailbox && internalOnly) {
        throw new ApiError(400, "A team mailbox can't be internal only, because it must hear the answers to its mail");
    }
    const address = await usableAddress(wanted.address, validateTeamLocalPart);
    db.transaction((tx) => {
        tx.update(mailAddress)
            .set({ alias: true, mailbox: false, internalOnly: false })
            .where(and(eq(mailAddress.teamId, teamId), eq(mailAddress.alias, false)))
            .run();
        const main = tx
            .insert(mailAddress)
            .values({ address, teamId, mailbox, internalOnly })
            .onConflictDoUpdate({
                target: mailAddress.address,
                set: { alias: false, mailbox, internalOnly },
                setWhere: eq(mailAddress.teamId, teamId),
            })
            .returning({ address: mailAddress.address })
            .all();
        // Another team's row stays as it is, and the throw rolls the demoted address back.
        if (main.length === 0) throw new ApiError(409, IN_USE);
    });
    return { address, mailbox, internalOnly, removed: [] };
}

// The stored spelling of an address no person holds. Whether another team does is for the write to find out, since
// another admin can take it in between.
async function usableAddress(typed: string, localPartProblem: (localPart: string) => string | null): Promise<string> {
    const address = memberAddress(typed, getMailDomain());
    if (!validateEmailAddress(address) || !isInternalAddress(address)) {
        throw new ApiError(400, "A team's address must be on this server's mail domain");
    }
    const problem = localPartProblem(addressLocalPart(address));
    if (problem) throw new ApiError(400, problem);
    if ((await addressOwner(address)).kind === 'user') throw new ApiError(409, IN_USE);
    return address;
}
