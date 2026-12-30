// Which users3.db rows belong to one user's home archive, and how a restore puts them back. One list of tables
// serves both directions, so a table added to it is archived and restored alike. The home snapshot reads the rows
// with readAuthRows. A per-home restore judges them with authRowsToRestore and inserts them with restoreAuthRows. The
// user comes back deactivated, and the roles, SSO marks and provider logins are fixed here, never the archive's.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { CREDENTIAL_PROVIDER_ID } from '@workspace/lib/constants/auth';
import type { BackupAuthRows, BackupManifest } from '@workspace/lib/types/backup';
import { parseBackupAuthRows } from '@workspace/lib/validation';
import { eq, getTableColumns } from 'drizzle-orm';
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import {
    account,
    apikey,
    formerMember,
    member,
    organization,
    session,
    team,
    teamMember,
    twoFactor,
    user,
} from '../../../auth-schema';
import { getAuthDrizzleDb } from '../auth/auth';
import { getPublicConfig, isMemberDomainAddress } from '../config/server-config';
import { ApiError } from '../core';
import { addressOwner } from '../user/address-owner';
import { USER_ROLE } from '../user/guest';
import { ARCHIVE_AUTH_FILE } from './paths';

// A union, not a string: restore branches on the key, and a typo would read as a table nobody archived.
type AuthArchiveKey = 'user' | 'account' | 'two_factor' | 'apikey' | 'member' | 'team_member';

// The column that scopes a table's rows to one user, and for a membership the parent row it would be an orphan without.
type AuthTableSpec = {
    key: AuthArchiveKey;
    table: SQLiteTable;
    owner: SQLiteColumn;
    parent?: { table: SQLiteTable; id: SQLiteColumn; column: string };
};

// In insert order: the user row first, then the rows that reference it. Sessions and verification rows stay out,
// because a restore re-inserts identity and does not hand out logins.
const AUTH_TABLES: AuthTableSpec[] = [
    { key: 'user', table: user, owner: user.id },
    { key: 'account', table: account, owner: account.userId },
    { key: 'two_factor', table: twoFactor, owner: twoFactor.userId },
    { key: 'apikey', table: apikey, owner: apikey.referenceId },
    {
        key: 'member',
        table: member,
        owner: member.userId,
        parent: { table: organization, id: organization.id, column: 'organizationId' },
    },
    {
        key: 'team_member',
        table: teamMember,
        owner: teamMember.userId,
        parent: { table: team, id: team.id, column: 'teamId' },
    },
];

// A restore never makes a guest or carries a role in: an uploaded file brings no role, no mark that links a provider's
// login and no provider's login. An admin from before the restore is made one again by hand.
const RESTORED_MEMBER_ROLE = 'member';

// The rows auth.json holds for one user, keyed the way the file spells them.
export function readAuthRows(userId: string): Record<string, unknown[]> {
    const db = getAuthDrizzleDb();
    const rows: Record<string, unknown[]> = {};
    for (const spec of AUTH_TABLES) {
        rows[spec.key] = db.select().from(spec.table).where(eq(spec.owner, userId)).all();
    }
    return rows;
}

// Inserts the rows authRowsToRestore judged, for a user the server no longer has.
export function restoreAuthRows(ownerId: string, archive: BackupAuthRows): void {
    const db = getAuthDrizzleDb();
    const orgId = getPublicConfig().orgId;
    const drop = (table: string, reason: string): void => {
        console.warn(`[backup] ${ownerId}: a ${table} row was not restored — ${reason}`);
    };

    // One transaction for the whole identity. A clash on a later row would otherwise leave a user who exists
    // but cannot sign in, and the next attempt would find that user and return early.
    db.transaction((tx) => {
        // A sign-in that ran during the delete can leave a session, and it would pass the deactivation.
        tx.delete(session).where(eq(session.userId, ownerId)).run();
        for (const spec of AUTH_TABLES) {
            const ownerKey = ownerKeyOf(spec);
            let membership = false;
            for (const row of archive[spec.key] ?? []) {
                // Every row names its own owner, and only this home's own come back.
                if (row[ownerKey] !== ownerId) {
                    drop(spec.key, `it belongs to ${String(row[ownerKey])}`);
                    continue;
                }
                if (spec.key === 'user') {
                    row['role'] = USER_ROLE;
                    row['emailVerified'] = false;
                    // The archive can be older than a password reset, so an admin lets the user in with Reactivate.
                    row['deactivatedAt'] = new Date();
                }
                // The provider may have been removed and added again since, and its sub given to someone else.
                if (spec.key === 'account' && row['providerId'] !== CREDENTIAL_PROVIDER_ID) {
                    drop(spec.key, "a sign-in provider's login is linked again by an admin's mark");
                    continue;
                }
                if (spec.key === 'member') {
                    // A user belongs to this server's one organization, whichever one the archive named.
                    if (membership) {
                        drop(spec.key, 'this server gives a user one organization');
                        continue;
                    }
                    membership = true;
                    row['organizationId'] = orgId;
                    row['role'] = RESTORED_MEMBER_ROLE;
                }
                if (spec.parent) {
                    // better-auth's listMembers fails on a membership whose organization or team is gone.
                    const parentId = row[spec.parent.column];
                    const found =
                        typeof parentId === 'string' &&
                        tx
                            .select({ id: spec.parent.id })
                            .from(spec.parent.table)
                            .where(eq(spec.parent.id, parentId))
                            .get();
                    if (!found) {
                        drop(spec.key, `its parent ${String(parentId)} is gone`);
                        continue;
                    }
                }
                reviveDates(row, spec.table);
                tx.insert(spec.table).values(row).run();
            }
        }
        // The inserts pass no auth hook, so the member leaves the former members' list here.
        tx.delete(formerMember).where(eq(formerMember.id, ownerId)).run();
    });
}

// The archive's auth.json rows a restore would insert, or null for a team or for a user who is still here and keeps
// their rows. It throws for an archive that is not this user's, so a restore calls it before it takes the home.
export async function authRowsToRestore(
    ownerId: string,
    manifest: BackupManifest,
    folder: string,
): Promise<BackupAuthRows | null> {
    const authPath = path.join(folder, ARCHIVE_AUTH_FILE);
    if (!fs.existsSync(authPath)) return null;

    // An id whose email no longer matches the archive is a different person.
    const existing = getAuthDrizzleDb().select().from(user).where(eq(user.id, ownerId)).get();
    if (existing) {
        if (manifest.email && existing.email !== manifest.email) {
            throw new ApiError(409, `${ownerId} is now ${existing.email}; the archive holds ${manifest.email}`);
        }
        return null;
    }

    const archive = parseBackupAuthRows(fs.readFileSync(authPath, 'utf8'));
    if (!archive) throw new ApiError(400, `${ARCHIVE_AUTH_FILE} is not a set of users3.db rows`);
    // The identity itself is exactly one user row, with this owner's id and the email the manifest was
    // written with. Anything else and no row goes in: a second user row is somebody the archive invented.
    const identity = (archive['user'] ?? []).filter((row) => row['id'] === ownerId);
    const email = identity[0]?.['email'];
    if (identity.length !== 1 || typeof email !== 'string' || (manifest.email && email !== manifest.email)) {
        throw new ApiError(
            400,
            `${ARCHIVE_AUTH_FILE} does not hold exactly one ${ownerId} row for ${manifest.email ?? 'this home'}`,
        );
    }
    // The inserts pass no auth hook, so the rule that a member's address is on a member domain is kept here.
    if (!isMemberDomainAddress(email)) {
        throw new ApiError(400, `${email}, the email in this backup of ${ownerId}, is not on this server's domain`);
    }
    // The insert comes after the swap, where a clash would leave a home nobody can sign in to.
    const owner = await addressOwner(email);
    if (owner.kind === 'role') {
        throw new ApiError(400, `${email}, the email in this backup of ${ownerId}, is reserved for mail`);
    }
    if (owner.kind === 'user') {
        throw new ApiError(409, `Another account now uses ${email}, the email in this backup of ${ownerId}`);
    }
    if (owner.kind === 'team') {
        throw new ApiError(409, `A team now uses ${email}, the email in this backup of ${ownerId}`);
    }
    return archive;
}

// A Drizzle select keys its rows by the schema's property name, not the SQL column's, so auth.json does too.
function ownerKeyOf(spec: AuthTableSpec): string {
    const found = Object.entries(getTableColumns(spec.table)).find(([, column]) => column === spec.owner);
    if (!found) throw new Error(`${spec.key}: its owner column is not one of its own`);
    return found[0];
}

// JSON.stringify wrote every timestamp as an ISO string, and Drizzle wants a Date. The schema says which columns.
function reviveDates(row: Record<string, unknown>, table: SQLiteTable): void {
    for (const [name, column] of Object.entries(getTableColumns(table))) {
        if (column.dataType !== 'date') continue;
        const value = row[name];
        if (typeof value === 'string' || typeof value === 'number') row[name] = new Date(value);
    }
}
