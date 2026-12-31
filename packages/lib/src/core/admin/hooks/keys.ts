// The query keys of the Admin app's data, such as the org's teams, the server's users, the waitlist and the backups,
// with the invalidations the admin hooks share. Server-wide data has no ownerId in its key.

import type { QueryClient } from '@tanstack/react-query';
import { invalidateMyTeams } from '../../home/hooks/keys';

export const adminKeys = {
    all: ['admin'] as const,
    org: (orgId: string) => [...adminKeys.all, orgId] as const,
    members: (orgId: string) => [...adminKeys.org(orgId), 'members'] as const,
    // Under members, so a role save that refreshes the members refreshes the caller's own role too.
    memberRole: (orgId: string, userId: string) => [...adminKeys.members(orgId), userId, 'role'] as const,
    teams: (orgId: string) => [...adminKeys.org(orgId), 'teams'] as const,
    users: () => [...adminKeys.all, 'users'] as const,
    usersList: () => [...adminKeys.users(), 'list'] as const,
    usersUsage: () => [...adminKeys.users(), 'usage'] as const,
    guests: () => [...adminKeys.users(), 'guest'] as const,
    setupStatus: () => [...adminKeys.all, 'setup-status'] as const,
};

export const waitlistKeys = {
    all: ['waitlist'] as const,
    entries: (status?: string) => [...waitlistKeys.all, 'entries', status ?? 'all'] as const,
};

export function invalidateWaitlistEntries(queryClient: QueryClient): void {
    queryClient.invalidateQueries({ queryKey: waitlistKeys.all });
}

export function invalidateAdminUsers(queryClient: QueryClient): void {
    queryClient.invalidateQueries({ queryKey: adminKeys.users() });
}

// The storage figures alone, for a change that touches no account, such as a restore or a new quota.
export function invalidateAdminUsersUsage(queryClient: QueryClient): void {
    queryClient.invalidateQueries({ queryKey: adminKeys.usersUsage() });
}

// The rows alone, for a change that stores nothing: sizing every home is disk work. The promise settles once the shown
// list has refetched.
export async function invalidateAdminUserRows(queryClient: QueryClient): Promise<void> {
    await Promise.all([
        queryClient.invalidateQueries({ queryKey: adminKeys.usersList() }),
        queryClient.invalidateQueries({ queryKey: adminKeys.guests() }),
    ]);
}

export function invalidateAdminMembers(queryClient: QueryClient, organizationId: string): void {
    queryClient.invalidateQueries({ queryKey: adminKeys.members(organizationId) });
}

export function invalidateAdminTeams(queryClient: QueryClient, organizationId: string): void {
    queryClient.invalidateQueries({ queryKey: adminKeys.teams(organizationId) });
}

// A team shows in the org's team list, in each member's own teams and beside each user on the users page, so a rename
// or a removal refreshes all three.
export function invalidateTeamLists(queryClient: QueryClient, organizationId: string): void {
    invalidateAdminTeams(queryClient, organizationId);
    invalidateMyTeams(queryClient);
    invalidateAdminUsers(queryClient);
}

// Backup routes are server-wide, with no `:ownerId` path segment, but every artifact and job belongs to one home, so
// the ownerId stays in the key and the admin pane never shows another user's archives after switching rows.
export const backupKeys = {
    all: ['backup'] as const,
    owner: (ownerId: string) => [...backupKeys.all, ownerId] as const,
    artifacts: (ownerId: string) => [...backupKeys.owner(ownerId), 'artifacts'] as const,
    jobs: (ownerId: string) => [...backupKeys.owner(ownerId), 'jobs'] as const,
};

export function invalidateBackup(queryClient: QueryClient, ownerId: string): void {
    queryClient.invalidateQueries({ queryKey: backupKeys.artifacts(ownerId) });
    queryClient.invalidateQueries({ queryKey: backupKeys.jobs(ownerId) });
}

// The whole-server backup is the owner's and server-wide, so its archive list has no ownerId. Its jobs are the
// org's (`orgOwnerId`) and live under backupKeys.jobs, where the backup poke refetches them like a home's.
export const serverBackupKeys = {
    all: ['server-backup'] as const,
    archives: () => [...serverBackupKeys.all, 'archives'] as const,
};

export function invalidateServerBackup(queryClient: QueryClient, serverOwnerId: string): void {
    queryClient.invalidateQueries({ queryKey: serverBackupKeys.archives() });
    queryClient.invalidateQueries({ queryKey: backupKeys.jobs(serverOwnerId) });
}
