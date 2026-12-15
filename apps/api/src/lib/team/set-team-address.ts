// Gives a team its mail address and its extra addresses, changes them or takes them away, when an org admin saves them
// in the team's settings. It refuses an address that is a person's or another team's, or that no team may have. After
// the save it ends the IMAP sessions on a mailbox the old address no longer opens, and closes a Home that opened with
// or without the mailbox.

import { TEAM_ALIASES_MAX } from '@workspace/lib/constants/settings';
import { teamOwnerId } from '@workspace/lib/types/owner';
import type { TeamAddress, TeamAliasChange, TeamMail } from '@workspace/lib/types/settings';
import {
    addressInUseMessage,
    addressLocalPart,
    memberAddress,
    validateAliasLocalPart,
    validateEmailAddress,
    validateTeamLocalPart,
} from '@workspace/lib/validation';
import { and, count, eq, inArray } from 'drizzle-orm';
import { mailAddress } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../auth/auth';
import { getMailDomain, isInternalAddress } from '../config/server-config';
import { ApiError } from '../core/errors';
import { evictHome } from '../home/get-home';
import { kickAddress } from '../mail/dovecot';
import { addressOwner } from '../user/address-owner';
import { getTeamAddress, getTeamAliases, NO_ADDRESS } from './team-address';

const IN_USE = 'This address is already in use';
const ALSO_EXTRA = "The team's address can't also be an extra address";

type Changed = { added: string[]; removed: string[] };

// Besides what the team has now, it answers what it had before and which extra addresses the save added and removed,
// for the security log.
export async function setTeamAddress(
    teamId: string,
    wanted: TeamAddress,
    aliases: TeamAliasChange = {},
): Promise<TeamMail & Changed & { before: TeamAddress }> {
    const before = getTeamAddress(teamId);
    const { added, removed, ...saved } = await saveAddress(teamId, wanted, aliases);
    const ownerId = teamOwnerId(teamId);
    if (before.mailbox && before.address && (!saved.mailbox || saved.address !== before.address)) {
        await kickAddress(before.address, ownerId);
    }
    // A Home decides once, when it opens, whether it has a mailbox.
    if (saved.mailbox !== before.mailbox) await evictHome(ownerId);
    return { ...saved, aliases: getTeamAliases(teamId), before, added, removed };
}

async function saveAddress(
    teamId: string,
    wanted: TeamAddress,
    aliases: TeamAliasChange,
): Promise<TeamAddress & Changed> {
    const db = getAuthDrizzleDb();
    const domain = getMailDomain();
    const normalized = (list: readonly string[] = []) => [...new Set(list.map((each) => memberAddress(each, domain)))];
    const add = normalized(aliases.add);
    const remove = normalized(aliases.remove);
    if (add.some((extra) => remove.includes(extra))) {
        throw new ApiError(400, "An address can't be added and removed in one save");
    }
    if (wanted.address === null) {
        if (add.length > 0) throw new ApiError(400, "A team without an address can't have extra addresses");
        const deleted = db
            .delete(mailAddress)
            .where(eq(mailAddress.teamId, teamId))
            .returning({ address: mailAddress.address, alias: mailAddress.alias })
            .all();
        const removed = deleted.filter((row) => row.alias).map((row) => row.address);
        return { ...NO_ADDRESS, added: [], removed: removed.sort() };
    }
    const { mailbox, internalOnly } = wanted;
    if (mailbox && internalOnly) {
        throw new ApiError(400, "A team mailbox can't be internal only, because it must hear the answers to its mail");
    }
    const address = memberAddress(wanted.address, domain);
    await refuseUnusable(teamId, address, add);

    // Synchronous on the one connection, so no other save comes between the checks in here and the writes, and a throw
    // rolls the whole save back. The order lets one save swap the main address with an extra one.
    return db.transaction((tx) => {
        const ofTeam = (alias: boolean) => and(eq(mailAddress.teamId, teamId), eq(mailAddress.alias, alias));
        const held = new Set(
            tx
                .select({ address: mailAddress.address })
                .from(mailAddress)
                .where(ofTeam(true))
                .all()
                .map((row) => row.address),
        );
        if (held.has(address) && !remove.includes(address)) throw new ApiError(400, ALSO_EXTRA);
        const removed = tx
            .delete(mailAddress)
            .where(and(ofTeam(true), inArray(mailAddress.address, remove)))
            .returning({ address: mailAddress.address })
            .all()
            .map((row) => row.address);
        const holder = tx
            .select({ teamId: mailAddress.teamId })
            .from(mailAddress)
            .where(eq(mailAddress.address, address))
            .get();
        if (holder && holder.teamId !== teamId) throw new ApiError(409, IN_USE);
        const updated = tx
            .update(mailAddress)
            .set({ address, mailbox, internalOnly })
            .where(ofTeam(false))
            .returning({ address: mailAddress.address })
            .all();
        if (updated.length === 0) tx.insert(mailAddress).values({ address, teamId, mailbox, internalOnly }).run();
        const added = add
            .filter((extra) => !held.has(extra))
            .map((extra) => {
                const inserted = tx
                    .insert(mailAddress)
                    .values({ address: extra, teamId, alias: true })
                    .onConflictDoNothing()
                    .returning({ address: mailAddress.address })
                    .get();
                if (!inserted) throw new ApiError(409, addressInUseMessage(extra));
                return inserted.address;
            });
        const extras = tx.select({ rows: count() }).from(mailAddress).where(ofTeam(true)).get();
        if ((extras?.rows ?? 0) > TEAM_ALIASES_MAX) {
            throw new ApiError(400, `A team can have up to ${TEAM_ALIASES_MAX} extra addresses`);
        }
        return { address, mailbox, internalOnly, added: added.sort(), removed: removed.sort() };
    });
}

// Each address must be on the mail domain, with a local part its kind may have, and held by nobody or this team.
async function refuseUnusable(teamId: string, address: string, add: readonly string[]): Promise<void> {
    if (!validateEmailAddress(address) || !isInternalAddress(address)) {
        throw new ApiError(400, "A team's address must be on this server's mail domain");
    }
    const problem = validateTeamLocalPart(addressLocalPart(address));
    if (problem) throw new ApiError(400, problem);
    if (add.includes(address)) throw new ApiError(400, ALSO_EXTRA);
    for (const extra of add) {
        if (!validateEmailAddress(extra) || !isInternalAddress(extra)) {
            throw new ApiError(400, `${extra} is not on this server's mail domain`);
        }
        const aliasProblem = validateAliasLocalPart(addressLocalPart(extra));
        if (aliasProblem) throw new ApiError(400, `${extra}: ${aliasProblem}`);
    }
    for (const candidate of [address, ...add]) {
        const owner = await addressOwner(candidate);
        if (owner.kind === 'user' || (owner.kind === 'team' && owner.teamId !== teamId)) {
            throw new ApiError(409, candidate === address ? IN_USE : addressInUseMessage(candidate));
        }
    }
}
