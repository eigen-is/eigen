// The share registry: a server-wide list of "this owner shared something with this address or team". Every share with
// an address or a team writes an entry, and reconciliation reads the entries when a guest signs in or someone joins
// the team. A member is shared with by id and never waits here. An entry holds no share data, and a reader is never
// handed more than the owner's id, so it grants nothing by itself.

import { parseReference } from '@workspace/lib/types/owner';
import { validateEmailAddress } from '@workspace/lib/validation';
import { eq } from 'drizzle-orm';
import { getEigenDb } from './db';
import { shareRegistry } from './schema';

export async function addRegistryEntry(fromUserId: string, targetIdentifier: string): Promise<void> {
    const target = storedTarget(targetIdentifier);
    const kind = parseReference(target)?.kind;
    if (kind !== 'email' && kind !== 'team') {
        throw new Error(`The share registry takes an address or a team: ${target}`);
    }
    const db = await getEigenDb();
    db.insert(shareRegistry).values({ fromUserId, targetIdentifier: target }).onConflictDoNothing().run();
}

export async function getEntriesForTarget(identifier: string): Promise<string[]> {
    const db = await getEigenDb();
    const rows = db
        .select({ fromUserId: shareRegistry.fromUserId })
        .from(shareRegistry)
        .where(eq(shareRegistry.targetIdentifier, storedTarget(identifier)))
        .all();
    return rows.map((row) => row.fromUserId);
}

export async function removeEntriesForTarget(targetIdentifier: string): Promise<void> {
    const db = await getEigenDb();
    db.delete(shareRegistry)
        .where(eq(shareRegistry.targetIdentifier, storedTarget(targetIdentifier)))
        .run();
}

export async function removeEntriesFromSource(fromUserId: string): Promise<void> {
    const db = await getEigenDb();
    db.delete(shareRegistry).where(eq(shareRegistry.fromUserId, fromUserId)).run();
}

// An address is kept in lower case, and a team id in its own case, as lowercasing it would name no team.
function storedTarget(target: string): string {
    return validateEmailAddress(target) ? target.trim().toLowerCase() : target;
}
