// The hand-run conversion of eigen.is after its update to Eigen 0.5.0, which turns members' addresses in old chats,
// comment indexes and cards into ids. It runs with the API stopped and takes the data folder's lock, so it refuses to
// run beside one, and only once the update pass has run. It opens every home in turn as the API does, so even with
// --dry-run, which changes no person, databases migrate, expired trash goes and documents reindex and snapshot. With
// --two-holders it reads a copy of the data from before the update instead. It needs EIGEN_DATA_ROOT and MAIL_DOMAIN.

import { Database } from 'bun:sqlite';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { mountIdsIn, schemaVersionOf } from '../lib/backup/materialize-mount';
import { isRestoreStagingName, parseSafetyCopyName } from '../lib/backup/paths';
import { DATA_LOCK_FILE, lockDataDir } from '../lib/config/data-lock';
import {
    GUEST_HOMES_DIR,
    getDataRoot,
    getServerDataPath,
    PATHS,
    SERVER_DATABASES,
    SERVER_DIR,
    TEAM_HOMES_DIR,
    USER_HOMES_DIR,
} from '../lib/config/paths';

// eigen.db at this version says the update pass ran.
const MARK_VERSION = 2;

const args = new Set(Bun.argv.slice(2));
const dryRun = args.has('--dry-run');
const twoHolders = args.has('--two-holders');

if (!process.env['EIGEN_DATA_ROOT'] || !process.env['MAIL_DOMAIN']) {
    console.error('EIGEN_DATA_ROOT and MAIL_DOMAIN are required. Aborting.');
    process.exit(1);
}

// Checked before the lock, which would write its file into a mistyped folder.
const registryPath = path.join(getDataRoot(), SERVER_DIR, SERVER_DATABASES.shares);
if (!fs.existsSync(registryPath)) {
    console.error(`${path.resolve(getDataRoot())} holds no Eigen data. Check EIGEN_DATA_ROOT.`);
    process.exit(1);
}

// Held until the process exits, which drops it.
const lock = lockDataDir(getServerDataPath(DATA_LOCK_FILE));
if (!lock) {
    console.error(`An Eigen API is using ${path.resolve(getDataRoot())}. Stop it first.`);
    process.exit(1);
}

// These modules open the server's files as they load, so they load only under the lock.
const { changedMailDomain, isMemberDomainAddress } = await import('../lib/config/server-config');

const mark = schemaVersionOf(registryPath);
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
// Every home has closed, so each write is in its file, or staged with a row the API's next start uploads from. The
// exit ends what still runs, such as a PUT that outlived its wait, which that row repeats.
process.exit(0);

async function convertAll(): Promise<void> {
    const { shutdownAllHomes } = await import('../lib/home/get-home');
    const { convertOwner, startRun } = await import('./eigen-is/convert-references');
    if (dryRun) {
        console.log('[eigen-is] A dry run changes no person, but it opens every home as the API does: databases');
        console.log('[eigen-is] migrate, old sheets and expired trash go, and documents reindex and snapshot.');
        console.log('[eigen-is] On eigen.is, run it on a clone of the data.');
    }
    const run = startRun(dryRun);
    const { report } = run;
    for (const { ownerId } of homeFolders(report.skipped)) await convertOwner(ownerId, run);
    await shutdownAllHomes();

    const verb = dryRun ? 'Would change' : 'Changed';
    console.log(`\n[eigen-is] Walked ${report.walked} homes.`);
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
    for (const { kind, name, dir } of allHomeFolders()) {
        if (parseSafetyCopyName(name) || isRestoreStagingName(name)) {
            skipped.push(`${kind}/${name}: a restore's copy, which opens as no home`);
            continue;
        }
        folders.push({ ownerId: kind === TEAM_HOMES_DIR ? `team_${name}` : name, dir });
    }
    return folders.sort((a, b) => a.ownerId.localeCompare(b.ownerId));
}

// A restore's copies too: the history a restore replaced can be the only trace of an earlier holder.
function allHomeFolders(): { kind: string; name: string; dir: string }[] {
    const folders: { kind: string; name: string; dir: string }[] = [];
    for (const kind of [USER_HOMES_DIR, TEAM_HOMES_DIR, GUEST_HOMES_DIR]) {
        const homesDir = path.join(getDataRoot(), kind);
        if (!fs.existsSync(homesDir)) continue;
        for (const entry of fs.readdirSync(homesDir, { withFileTypes: true })) {
            if (entry.isDirectory()) folders.push({ kind, name: entry.name, dir: path.join(homesDir, entry.name) });
        }
    }
    return folders;
}

// Each history row of before 0.5.0 stores the account id beside the address, so an address that two accounts held
// shows with two ids. An earlier holder with no history row shows only as an id that is not the holder's now, or as an
// address nobody holds now. Read-only, from the accounts and from every drive in every home folder, a restore's copies included.
function listTwoHolders(): void {
    const holders = new Map<string, string>();
    const accounts = openReadOnly(getServerDataPath(SERVER_DATABASES.users));
    try {
        for (const { id, email } of accounts
            .query<{ id: string; email: string }, []>('SELECT id, email FROM user')
            .all()) {
            holders.set(email.toLowerCase(), id);
        }
    } finally {
        accounts.close();
    }

    const idsByAddress = new Map<string, Set<string>>();
    let files = 0;
    for (const { dir } of allHomeFolders()) {
        for (const mountId of mountIdsIn(dir)) {
            const file = path.join(dir, PATHS.DRIVE.ROOT, mountId, PATHS.DRIVE.METADATA_DB);
            if (!fs.existsSync(file)) continue;
            const db = openReadOnly(file);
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

    const found = [...idsByAddress].sort(([a], [b]) => a.localeCompare(b));
    const list = (what: string, addresses: readonly [string, ReadonlySet<string>][]) => {
        console.log(`[eigen-is] ${addresses.length} of them ${what}:`);
        for (const [address, ids] of addresses) {
            const holder = holders.get(address);
            console.log(`  ${address}: ${[...ids].join(', ')}${holder ? `, held now by ${holder}` : ''}`);
        }
    };
    console.log(`[eigen-is] Read ${files} drives: ${idsByAddress.size} addresses on the mail domain in their history.`);
    list(
        'had two holders or more',
        found.filter(([, ids]) => ids.size > 1),
    );
    list(
        'appear with an id that does not hold the address now',
        found.filter(([address, ids]) => holders.has(address) && [...ids].some((id) => id !== holders.get(address))),
    );
    list(
        'nobody holds now',
        found.filter(([address]) => !holders.has(address)),
    );
}

// Read-only SQLite cannot make the -shm a closed WAL database lacks. With no -wal the file holds every row, so it opens
// as immutable then.
function openReadOnly(file: string): Database {
    return new Database(fs.existsSync(`${file}-wal`) ? file : `file:${file}?immutable=1`, { readonly: true });
}
