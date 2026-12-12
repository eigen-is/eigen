// The daily sweep that deletes guests who have been inactive longer than guests.inactivityDays. A guest whose
// home is loaded is skipped, so an open session is never pulled away. A deactivated guest stays, since a deleted one
// could ask for a code and come back as a new guest to the same shares. A guest's deletion runs the same teardown
// as any other user's.

import { and, eq, isNull, max } from 'drizzle-orm';
import { session, user as userTable } from '../../../auth-schema';
import { isSetupRequired } from '../config/server-config';
import { getServerSettings } from '../config/server-settings';
import { atHome } from '../home/get-home';
import { deleteUserCompletely } from '../user/delete-user';
import { GUEST_ROLE } from '../user/guest';
import { getAuthDrizzleDb } from './auth';

export type GuestCleanupResult = {
    deleted: string[];
    skipped: string[];
};

// A guest's last activity is the newest of its sessions' updatedAt (moved about once a day), its last sign-in and
// user.updatedAt, so a guest whose sessions were all ended still counts from its last sign-in.
export async function cleanupInactiveGuests(): Promise<GuestCleanupResult> {
    // The auth tables only exist once setup has run.
    if (isSetupRequired()) return { deleted: [], skipped: [] };

    const days = getServerSettings().guests.inactivityDays;
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const db = getAuthDrizzleDb();
    const guests = db
        .select({ id: userTable.id, updatedAt: userTable.updatedAt, lastLoginAt: userTable.lastLoginAt })
        .from(userTable)
        .where(and(eq(userTable.role, GUEST_ROLE), isNull(userTable.deactivatedAt)))
        .all();

    const deleted: string[] = [];
    const skipped: string[] = [];

    for (const guest of guests) {
        if (atHome(guest.id)) {
            skipped.push(guest.id);
            continue;
        }

        const sessionStat = db
            .select({ maxUpdated: max(session.updatedAt) })
            .from(session)
            .where(eq(session.userId, guest.id))
            .get();

        const seen = [sessionStat?.maxUpdated, guest.lastLoginAt, guest.updatedAt];
        if (seen.some((when) => when != null && when >= cutoff)) {
            skipped.push(guest.id);
            continue;
        }

        try {
            await deleteUserCompletely(guest.id);
            deleted.push(guest.id);
        } catch (error) {
            console.error(`[guest-cleanup] Failed to delete guest ${guest.id}:`, error);
            skipped.push(guest.id);
        }
    }

    if (deleted.length > 0 || skipped.length > 0) {
        console.log(
            `[guest-cleanup] cutoff=${cutoff.toISOString()} deleted=${deleted.length} skipped=${skipped.length}`,
        );
    }
    return { deleted, skipped };
}
