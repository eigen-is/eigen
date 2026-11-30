// The hand-run conversion of eigen.is after its update to Eigen 0.5.0, which turns members' addresses in old chats,
// comment indexes and cards into ids. It runs with the API stopped and takes the data folder's lock, so it refuses to
// run beside one, and only once the update pass has run. It opens every home in turn and converts it, or with
// --dry-run lists what it would change. With --two-holders it reads a copy of the data from before the update instead,
// and lists any address on the mail domain that its file history gives two account ids. It needs EIGEN_DATA_ROOT and
// MAIL_DOMAIN.

import { Database } from 'bun:sqlite';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describeError } from '../lib/backup/errors';
import { mountIdsIn, schemaVersionOf } from '../lib/backup/materialize-mount';
import { isRestoreStagingName, parseSafetyCopyName } from '../lib/backup/paths';
import { DATA_LOCK_FILE, lockDataDir } from '../lib/config/data-lock';
import {
    GUEST_HOMES_DIR,
    getDataRoot,
    getServerDataPath,
    PATHS,
    SERVER_DATABASES,
    TEAM_HOMES_DIR,
    USER_HOMES_DIR,
} from '../lib/config/paths';
import { changedMailDomain, isMemberDomainAddress } from '../lib/config/server-config';

// eigen.db at this version says the update pass ran.
const MARK_VERSION = 2;

const args = new Set(Bun.argv.slice(2));
const dryRun = args.has('--dry-run');
const twoHolders = args.has('--two-holders');

if (!process.env['EIGEN_DATA_ROOT'] || !process.env['MAIL_DOMAIN']) {
    console.error('EIGEN_DATA_ROOT and MAIL_DOMAIN are required. Aborting.');
    process.exit(1);
}

// Held until the process exits, which drops it.
const lock = lockDataDir(getServerDataPath(DATA_LOCK_FILE));
if (!lock) {
    console.error(`An Eigen API is using ${path.resolve(getDataRoot())}. Stop it first.`);
    process.exit(1);
}

const registryPath = getServerDataPath(SERVER_DATABASES.shares);
const mark = fs.existsSync(registryPath) ? schemaVersionOf(registryPath) : 0;
const recorded = changedMailDomain();
if (recorded) {
    console.error(`MAIL_DOMAIN is ${process.env['MAIL_DOMAIN']}, but the accounts on this server use ${recorded}.`);
    process.exit(1);
}

if (twoHolders) {
    if (mark >= MARK_VERSION) {
        console.error('--two-holders reads the file history of before 0.5.0, and the update pass has run here.');
        process.exit(1);
    }
    listTwoHolders();
} else {
    if (mark < MARK_VERSION) {
        console.error('The update pass of Eigen 0.5.0 has not run here. Start Eigen 0.5.0 once first, then stop it.');
        process.exit(1);
    }
    await convertAll();
}
lock.close();

async function convertAll(): Promise<void> {
    const { evictHome, openHome, shutdownAllHomes } = await import('../lib/home/get-home');
    const { convertHome, startRun } = await import('./eigen-is/convert-references');
    const run = startRun(dryRun);
    const { report } = run;
    let homes = 0;
    for (const { ownerId, dir } of homeFolders(report.skipped)) {
        try {
            const home = await openHome(ownerId);
            const open = new Set(home.drive.getMounts().map((mount) => mount.id));
            for (const mountId of mountIdsIn(dir).filter((id) => !open.has(id))) {
                report.skipped.push(`${ownerId} ${mountId}: the drive is switched off or did not start`);
            }
            await home.withHomeHeld(() => convertHome(home, run));
            homes++;
        } catch (error) {
            report.skipped.push(`${ownerId}: ${describeError(error)}`);
        } finally {
            await evictHome(ownerId);
        }
    }
    await shutdownAllHomes();

    const verb = dryRun ? 'Would change' : 'Changed';
    console.log(`\n[eigen-is] Walked ${homes} homes.`);
    console.log(
        `[eigen-is] ${verb} ${report.homes} homes, ${report.containers} containers, ${report.rows} rows and ${report.cards} cards.`,
    );
    console.log(`[eigen-is] ${report.left.size} values stay as they are:`);
    for (const [value, why] of [...report.left].sort(([a], [b]) => a.localeCompare(b))) {
        console.log(`  ${JSON.stringify(value)}: ${why}`);
    }
    console.log(`[eigen-is] ${report.skipped.length} not walked:`);
    for (const line of report.skipped) console.log(`  ${line}`);
}

// Every folder a home can open from. A restore's set-aside copy or staging folder opens as no home, so it is named.
function homeFolders(skipped: string[]): { ownerId: string; dir: string }[] {
    const folders: { ownerId: string; dir: string }[] = [];
    for (const kind of [USER_HOMES_DIR, TEAM_HOMES_DIR, GUEST_HOMES_DIR]) {
        const homesDir = path.join(getDataRoot(), kind);
        if (!fs.existsSync(homesDir)) continue;
        for (const entry of fs.readdirSync(homesDir, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            if (parseSafetyCopyName(entry.name) || isRestoreStagingName(entry.name)) {
                skipped.push(`${kind}/${entry.name}: a restore's copy, which opens as no home`);
                continue;
            }
            const ownerId = kind === TEAM_HOMES_DIR ? `team_${entry.name}` : entry.name;
            folders.push({ ownerId, dir: path.join(homesDir, entry.name) });
        }
    }
    return folders.sort((a, b) => a.ownerId.localeCompare(b.ownerId));
}

// Each history row of before 0.5.0 stores the account id beside the address, so an address that two accounts held
// shows with two ids. Read-only, from every drive in every folder.
function listTwoHolders(): void {
    const idsByAddress = new Map<string, Set<string>>();
    let files = 0;
    for (const kind of [USER_HOMES_DIR, TEAM_HOMES_DIR, GUEST_HOMES_DIR]) {
        const homesDir = path.join(getDataRoot(), kind);
        if (!fs.existsSync(homesDir)) continue;
        for (const entry of fs.readdirSync(homesDir, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            const homeDir = path.join(homesDir, entry.name);
            for (const mountId of mountIdsIn(homeDir)) {
                const file = path.join(homeDir, PATHS.DRIVE.ROOT, mountId, PATHS.DRIVE.METADATA_DB);
                if (!fs.existsSync(file)) continue;
                // Read-only SQLite cannot make the -shm a closed WAL database lacks. With no -wal the file holds every
                // row, so it opens as immutable then.
                const source = fs.existsSync(`${file}-wal`) ? file : `file:${file}?immutable=1`;
                const db = new Database(source, { readonly: true });
                try {
                    const rows = db
                        .query<{ actorUserId: string; actorEmail: string }, []>(
                            'SELECT DISTINCT actorUserId, actorEmail FROM file_events',
                        )
                        .all();
                    for (const { actorUserId, actorEmail } of rows) {
                        const address = actorEmail.trim().toLowerCase();
                        if (!isMemberDomainAddress(address)) continue;
                        const ids = idsByAddress.get(address) ?? new Set<string>();
                        ids.add(actorUserId);
                        idsByAddress.set(address, ids);
                    }
                } finally {
                    db.close();
                }
                files++;
            }
        }
    }
    const shared = [...idsByAddress].filter(([, ids]) => ids.size > 1);
    console.log(`[eigen-is] Read ${files} drives: ${idsByAddress.size} addresses on the mail domain in their history.`);
    console.log(`[eigen-is] ${shared.length} of them had two holders or more:`);
    for (const [address, ids] of shared) console.log(`  ${address}: ${[...ids].join(', ')}`);
}
