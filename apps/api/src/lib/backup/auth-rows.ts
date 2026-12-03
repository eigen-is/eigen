// Which users3.db rows belong to one user's home archive, and how a restore puts them back. One list of tables
// serves both directions, so a table added to it is archived and restored alike. The home snapshot reads the rows
// with readAuthRows. A per-home restore judges them with authRowsToRestore and inserts them with restoreAuthRows, with
// the roles, the SSO marks and the provider logins fixed here and never the archive's.

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { BackupAuthRows, BackupManifest } from '@workspace/lib/types/backup';
import { parseBackupAuthRows } from '@workspace/lib/validation';
import { and, eq, getTableColumns } from 'drizzle-orm';
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import {
    account,
    apikey,
    formerMember,
    member,
    organization,
    team,
    teamMember,
    twoFactor,
    user,
} from '../../../auth-schema';
import { getAuthDrizzleDb, NO_PROVIDER_TOKENS } from '../auth/auth';
import { getPublicConfig, isMemberDomainAddress } from '../config/server-config';
import { ApiError } from '../core';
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

// A restore never hands out privilege: an uploaded file carries in no role, no mark that links a provider's login and
// no provider's login or token. An admin from before the restore is made one again by hand.
const RESTORED_USER_ROLE = 'user';
const RESTORED_MEMBER_ROLE = 'member';

// The rows auth.json holds for one user, keyed the way the file spells them.
export function readAuthRows(userId: string): Record<string, unknown[]> {
    const db = getAuthDrizzleDb();
    const rows: Record<string, unknown[]> = {};
    for (const spec of AUTH_TABLES) {
        // A sign-in provider's login stays out: a restore never brings one back.
        const where =
            spec.key === 'account'
                ? and(eq(spec.owner, userId), eq(account.providerId, 'credential'))
                : eq(spec.owner, userId);
        rows[spec.key] = db.select().from(spec.table).where(where).all();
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
                    row['role'] = RESTORED_USER_ROLE;
                    row['emailVerified'] = false;
                }
                // The provider may have been removed and added again since, and its sub given to someone else.
                if (spec.key === 'account' && row['providerId'] !== 'credential') {
                    drop(spec.key, "a sign-in provider's login is linked again by an admin's mark");
                    continue;
                }
                if (spec.key === 'account') Object.assign(row, NO_PROVIDER_TOKENS);
                if (spec.key === 'member') {
                    // A user belongs to this server's one organization, whichever one the archive
                    // named, so a second row would be a second membership of the same org.
                    if (membership) {
                        drop(spec.key, 'this server gives a user one organization');
                        continue;
                    }
                    membership = true;
                    row['organizationId'] = orgId;
                    row['role'] = RESTORED_MEMBER_ROLE;
                }
                // `team_member` needs no rewrite of its own: it carries no role, and the parent check
                // below is what keeps a membership of a team this server does not have out.
                if (spec.parent) {
                    // A membership whose organization or team is gone would be an orphan, and
                    // better-auth's listMembers fails on those.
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
export function authRowsToRestore(ownerId: string, manifest: BackupManifest, folder: string): BackupAuthRows | null {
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
    // The insert comes after the swap, where this clash would leave a home nobody can sign in to.
    if (getAuthDrizzleDb().select({ id: user.id }).from(user).where(eq(user.email, email)).get()) {
        throw new ApiError(409, `Another account now uses ${email}, the email in this backup of ${ownerId}`);
    }
    return archive;
}

// The key auth.json spells the owner column under: a Drizzle select keys its rows by the schema's
// property name, not by the SQL column name, and a restore filters the archive's rows on that key.
function ownerKeyOf(spec: AuthTableSpec): string {
    const found = Object.entries(getTableColumns(spec.table)).find(([, column]) => column === spec.owner);
    if (!found) throw new Error(`${spec.key}: its owner column is not one of its own`);
    return found[0];
}

// JSON.stringify wrote every timestamp column as an ISO string and Drizzle wants a Date back. Which
// columns those are comes from the schema itself, so a new better-auth column needs no edit here.
function reviveDates(row: Record<string, unknown>, table: SQLiteTable): void {
    for (const [name, column] of Object.entries(getTableColumns(table))) {
        if (column.dataType !== 'date') continue;
        const value = row[name];
        if (typeof value === 'string' || typeof value === 'number') row[name] = new Date(value);
    }
}
