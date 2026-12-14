// Deleting a user. teardownUserData ends their open IMAP sessions, those on a team mailbox included, and removes what
// Eigen keeps for an account outside better-auth's user row, such as the home folder, its bucket objects, the avatar,
// the share registry rows and the org memberships. better-auth's user.delete.before hook runs it, so every way to
// delete an account tears down the same data once, whoever starts it, such as an admin or the inactive-guest sweep.

import { auth, authDeleteUserReferences } from '../auth/auth';
import { requireHomeSlotFree } from '../backup/jobs';
import { getGuestHomePath, getUserHomePath } from '../config/paths';
import { ApiError } from '../core';
import { deleteHomeData } from '../home/delete-home';
import { kickAddress, kickTeam } from '../mail/dovecot';
import { removeEntriesFromSource } from '../share/registry';
import { isGuest } from './guest';
import { writeAvatar } from './profile';
import type { User } from './user';
import { getMemberships, getUserById } from './user';

// A throw here stops better-auth from deleting the row.
export async function teardownUserData(user: User): Promise<void> {
    const homePath = isGuest(user) ? getGuestHomePath(user.id) : getUserHomePath(user.id);
    const { teamIds } = await getMemberships(user.id);
    // Before the home goes, or an open IMAP session could write a deleted user's Maildir again.
    await kickAddress(user.email, user.id);
    await deleteHomeData(user.id, homePath);
    await writeAvatar(user.id, null);

    // Entries addressed to a guest stay, so a guest who signs in again with a new code gets the same shares back.
    await removeEntriesFromSource(user.id);

    // Before the user row, because a member row left without its user would break better-auth's listMembers.
    authDeleteUserReferences(user.id);
    // Only now, because until that line their app password let a phone back in to a team mailbox.
    await Promise.all(teamIds.map(kickTeam));
}

// better-auth deletes the sessions and the accounts and then the user row, with teardownUserData in its hook.
export async function deleteUserCompletely(userId: string): Promise<User> {
    const user = await getUserById(userId);
    if (!user) {
        throw new ApiError(404, 'User not found');
    }
    // Before the hook, so a busy home refuses before its owner's mail apps are disconnected.
    requireHomeSlotFree(userId);
    await (await auth.$context).internalAdapter.deleteUser(userId);
    return user;
}
