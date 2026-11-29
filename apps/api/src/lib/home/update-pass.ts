// The update pass of Eigen 0.5.0, which the server runs once at its start, before it serves anyone. Until 0.5.0 a
// share named a member by address. The pass walks every home folder on disk and opens the databases in it that name
// a person, such as a mount's metadata.db, so each runs its migrations with the accounts as they are at the update.
// It opens no home. It then rebuilds the share registry from the shares it met, and that write is the mark that it
// ran: eigen.db at version 2. When a database cannot be converted it sets no mark and the server does not start.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseReference, teamOwnerId } from '@workspace/lib/types/owner';
import { and, isNotNull, notInArray } from 'drizzle-orm';
import type { BunSQLiteDatabase } from 'drizzle-orm/bun-sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { user } from '../../../auth-schema';
import { describeError } from '../backup/errors';
import { mountIdsIn, openToCheck, schemaVersionOf } from '../backup/materialize-mount';
import { isRestoreStagingName, parseSafetyCopyName } from '../backup/paths';
import { CALENDAR_DB_CONFIG } from '../calendar/db-config';
import { calendars } from '../calendar/schema';
import {
    getDataRoot,
    getServerDataPath,
    HOMES_DIRS,
    PATHS,
    SERVER_DATABASES,
    TEAM_HOMES_DIR,
    USER_HOMES_DIR,
} from '../config/paths';
import { changedMailDomain, getMailDomain, isMemberDomainAddress } from '../config/server-config';
import type { DatabaseConfig, SchemaType } from '../core/managed-database';
import { openLocalDatabase } from '../core/managed-database';
import { mountDbConfig } from '../mount/db-config';
import { oldSheets, paths } from '../mount/schema';
import { notificationCenterDbConfig } from '../notification-center/db-config';
import { shareRegistryDbConfig } from '../share/db-config';
import type { shareRegistry } from '../share/schema';
import { isGuest } from '../user/guest';
import type { UpdateAccounts } from '../user/update-accounts';
import { accountsFrom, NO_ACCOUNTS, NotConvertedError } from '../user/update-accounts';

// eigen.db from this version on says the pass ran. A later migration of it must not start the pass again.
const MARK_VERSION = 2;

// `sharedFrom` is the owner whose shares count for the registry: null for a copy a restore set aside, and for a
// kind of home that shares nothing.
type HomeFolder = { dir: string; sharedFrom: string | null };

type PersonDatabase = {
    filePath: string;
    // The last version the file had before 0.5.0.
    lastOldVersion: number;
    // Opens the file, which runs its migrations, and answers who it shares with.
    convert: (accounts: UpdateAccounts) => Promise<string[]>;
};

export async function runUpdatePass(): Promise<void> {
    const registryPath = getServerDataPath(SERVER_DATABASES.shares);
    let mark = 0;
    try {
        if (fs.existsSync(registryPath)) mark = schemaVersionOf(registryPath);
    } catch (error) {
        throw new Error(
            `${registryPath} cannot be read: ${describeError(error)}. Remove it, with its -wal and -shm files, and start Eigen again: Eigen builds it again from the shares in every home.`,
        );
    }
    if (mark >= MARK_VERSION) return;

    // The server's own check only warns outside production, and a conversion with the wrong domain cannot be undone.
    const recorded = changedMailDomain();
    if (recorded) {
        throw new Error(
            `MAIL_DOMAIN is ${getMailDomain()}, but the accounts on this server use ${recorded}. The update to Eigen 0.5.0 converts with them, so nothing was converted: set MAIL_DOMAIN=${recorded} and start Eigen again.`,
        );
    }

    const startedAt = Date.now();
    const homes = homeFolders();
    const databases = homes.flatMap((home) => personDatabasesIn(home.dir).map((database) => ({ ...database, home })));

    // With no eigen.db, a database that already ran a migration of 0.5.0 says the mark was lost after the update. The
    // accounts are a later day's then, so nothing is converted with them and only the registry is built again.
    const markLost = mark === 0 && databases.some(ranNewMigration);
    const accounts = markLost ? NO_ACCOUNTS : accountsFrom(loadMembers, isMemberDomainAddress);
    // A crash from here on leaves eigen.db at 1, so the next start converts the rest with the accounts too.
    if (!markLost) await withLocalDatabase(registryBeforeMark(), registryPath, () => {});

    const shares: (typeof shareRegistry.$inferSelect)[] = [];
    let failed = 0;
    for (const { filePath, convert, home } of databases) {
        try {
            const targets = await convert(accounts);
            if (!home.sharedFrom) continue;
            for (const target of targets) {
                const kind = parseReference(target)?.kind;
                if (kind === 'email' || kind === 'team') {
                    shares.push({ fromUserId: home.sharedFrom, targetIdentifier: target });
                }
            }
        } catch (error) {
            if (markLost && error instanceof NotConvertedError) {
                console.warn(`[update] ${filePath} was not converted at the update to 0.5.0, so Eigen refuses it`);
                continue;
            }
            failed++;
            console.error(
                `[update] ${filePath} could not be converted to Eigen 0.5.0: ${describeError(error)}. Eigen does not start until it can. Repair the file, or run ./eigen rollback, or move ${home.dir} out of the data folder. A folder that is moved out does not come back whole: put back, a database in it that names a person, such as a drive with a history, is refused.`,
            );
        }
    }
    if (failed > 0) {
        throw new Error(
            `${failed} database${failed === 1 ? '' : 's'} could not be converted to Eigen 0.5.0, so Eigen does not start`,
        );
    }

    await withLocalDatabase(shareRegistryDbConfig(shares), registryPath, () => {});
    console.log(
        `[update] The update pass of Eigen 0.5.0 took ${Date.now() - startedAt} ms for ${databases.length} databases in ${homes.length} home folders`,
    );
}

// Every home folder on disk, by folder and not by account, so a home whose account is gone and a copy a restore set
// aside are in. A failed restore's folder can only be deleted and a staging folder goes at the restart, so neither is.
function homeFolders(): HomeFolder[] {
    const folders: HomeFolder[] = [];
    for (const kind of HOMES_DIRS) {
        const homesDir = path.join(getDataRoot(), kind);
        if (!fs.existsSync(homesDir)) continue;
        const entries = fs.readdirSync(homesDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
            if (!entry.isDirectory() || isRestoreStagingName(entry.name)) continue;
            const copy = parseSafetyCopyName(entry.name);
            if (copy?.kind === 'failed-restore') continue;
            let sharedFrom: string | null = null;
            if (!copy && kind === USER_HOMES_DIR) sharedFrom = entry.name;
            if (!copy && kind === TEAM_HOMES_DIR) sharedFrom = teamOwnerId(entry.name);
            folders.push({ dir: path.join(homesDir, entry.name), sharedFrom });
        }
    }
    return folders;
}

// The databases of a home folder that name a person and are there, a mount that is switched off included.
function personDatabasesIn(homeDir: string): PersonDatabase[] {
    const mounts = mountIdsIn(homeDir).map((mountId): PersonDatabase => {
        const filePath = path.join(homeDir, PATHS.DRIVE.ROOT, mountId, PATHS.DRIVE.METADATA_DB);
        return {
            filePath,
            lastOldVersion: 9,
            // A listed sheet is deleted when its mount next opens to serve, so its shares are left out.
            convert: (accounts) =>
                withLocalDatabase(mountDbConfig(accounts), filePath, (db) =>
                    db
                        .select({ acl: paths.acl })
                        .from(paths)
                        .where(
                            and(
                                isNotNull(paths.acl),
                                notInArray(paths.id, db.select({ pathId: oldSheets.pathId }).from(oldSheets)),
                            ),
                        )
                        .all()
                        .flatMap((row) => row.acl ?? [])
                        .map((entry) => entry.id),
                ),
        };
    });
    const calendarPath = path.join(homeDir, PATHS.CALENDAR.DB);
    const calendar: PersonDatabase = {
        filePath: calendarPath,
        lastOldVersion: 2,
        convert: () =>
            withLocalDatabase(CALENDAR_DB_CONFIG, calendarPath, (db) =>
                db
                    .select({ shares: calendars.shares })
                    .from(calendars)
                    .where(isNotNull(calendars.shares))
                    .all()
                    .flatMap((row) => row.shares ?? [])
                    .map((share) => share.targetId),
            ),
    };
    // A notification names nobody the registry needs.
    const notificationsPath = path.join(homeDir, PATHS.NOTIFICATIONS.DB);
    const notifications: PersonDatabase = {
        filePath: notificationsPath,
        lastOldVersion: 2,
        convert: (accounts) => withLocalDatabase(notificationCenterDbConfig(accounts), notificationsPath, () => []),
    };
    return [...mounts, calendar, notifications].filter((database) => fs.existsSync(database.filePath));
}

// A file that does not read ran no migration. The walk meets it again and reports it.
function ranNewMigration(database: PersonDatabase): boolean {
    try {
        return schemaVersionOf(database.filePath) > database.lastOldVersion;
    } catch {
        return false;
    }
}

// eigen.db as it was before the mark, with the registry's first migration alone.
function registryBeforeMark(): ReturnType<typeof shareRegistryDbConfig> {
    const config = shareRegistryDbConfig(null);
    return {
        ...config,
        currentVersion: MARK_VERSION - 1,
        migrations: config.migrations.filter((migration) => migration.version < MARK_VERSION),
    };
}

// Every account that is not a guest, read from the file as the backup's home list reads it.
function loadMembers(): { id: string; email: string }[] {
    const sqlite = openToCheck(getServerDataPath(SERVER_DATABASES.users));
    try {
        return drizzle(sqlite)
            .select({ id: user.id, email: user.email, role: user.role })
            .from(user)
            .all()
            .filter((account) => !isGuest(account));
    } finally {
        sqlite.close();
    }
}

async function withLocalDatabase<S extends SchemaType, T>(
    config: DatabaseConfig<S>,
    filePath: string,
    read: (db: BunSQLiteDatabase<S>) => T,
): Promise<T> {
    const database = await openLocalDatabase(config, filePath);
    try {
        return read(database.db);
    } finally {
        await database.close();
    }
}
