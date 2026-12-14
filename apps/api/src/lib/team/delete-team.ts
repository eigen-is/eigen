// Deletes what Eigen keeps for a team that is being deleted: its home with every drive's files, the share-registry
// rows from and to it, and its mail address. It ends the open IMAP sessions on the team's mailbox first. Runs from
// better-auth's beforeDeleteTeam hook while the team row still exists, so a home that is busy with a restore or a
// backup keeps the team, its address included.

import { teamOwnerId } from '@workspace/lib/types/owner';
import { eq } from 'drizzle-orm';
import { mailAddress } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../auth/auth';
import { getTeamHomePath } from '../config/paths';
import { deleteHomeData } from '../home/delete-home';
import { kickTeam } from '../mail/dovecot';
import { removeEntriesForTarget, removeEntriesFromSource } from '../share/registry';

export async function teardownTeamData(teamId: string): Promise<void> {
    const ownerId = teamOwnerId(teamId);
    // Before the home goes, or an open IMAP session could write the team's Maildir again.
    await kickTeam(teamId);
    await deleteHomeData(ownerId, getTeamHomePath(teamId));
    await removeEntriesFromSource(ownerId);
    await removeEntriesForTarget(ownerId);
    getAuthDrizzleDb().delete(mailAddress).where(eq(mailAddress.teamId, teamId)).run();
}
