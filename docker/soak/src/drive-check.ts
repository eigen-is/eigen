// The soak's look at the drives from inside eigen-api, where it runs as a script with its input on stdin. It reads a
// copy of each mount's database and its write-ahead log, never the live file, and checks rows against bytes, folder
// sizes, orphans, staged copies and pending uploads, and each believed file's row and hash; or it counts the pending
// uploads the chaos drain watch polls. At run time it imports only Bun's own modules, as the container has none of
// the soak's.

import { Database } from 'bun:sqlite';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { BunFile, S3File } from 'bun';
import type { S3Config } from './lib';

// A mount with `s3` keeps its bytes on S3, one without on the local disk.
export type CheckMount = { label: string; dir: string; s3?: S3Config; believed: { id: string; sha: string }[] };

// Pending counts every mount under the data root, since a queue anywhere, such as a document's, holds the drain up.
export type CheckInput = { mode: 'rows'; mounts: CheckMount[] } | { mode: 'pending'; root: string; since: number };

export type Finding = { id: string; name?: string; key?: string; row?: string | number; found?: string | number };
export type MountReport = { label: string; problems: { kind: string; n: number; examples: Finding[] }[] };
export type PendingReport = { label: string; pending: number; older: number };

const PENDING_SELECT = 'SELECT storageKey, attempt, enqueuedAt FROM pending_uploads';
// How a read says the bytes are not there: a local file or a folder in its place, or an S3 key.
const MISSING = new Set(['ENOENT', 'EISDIR', 'NoSuchKey']);

type Row = {
    id: string;
    file: string;
    name: string;
    type: string;
    parentId: string | null;
    size: number | null;
    hash: string | null;
    trashedFrom: string | null;
};
type Pending = { storageKey: string; attempt: number; enqueuedAt: number };

// Docker Desktop's bind mount keeps SQLite's locks from reaching across processes, so a second connection to the live
// file could delete the API's -wal and -shm when it closes.
function withCopy<T>(dir: string, read: (db: Database) => T): T {
    const copy = mkdtempSync(join(tmpdir(), 'soak-check-'));
    try {
        for (const name of ['metadata.db', 'metadata.db-wal']) {
            if (existsSync(join(dir, name))) copyFileSync(join(dir, name), join(copy, name));
        }
        const db = new Database(join(copy, 'metadata.db'), { readwrite: true, create: false });
        try {
            return read(db);
        } finally {
            db.close();
        }
    } finally {
        rmSync(copy, { recursive: true, force: true });
    }
}

// Streamed, so a big file never sits in memory whole; null when the bytes are missing.
async function hashOf(file: BunFile | S3File): Promise<{ hash: string; size: number } | null> {
    const hasher = new Bun.CryptoHasher('sha256');
    let size = 0;
    try {
        for await (const chunk of file.stream()) {
            hasher.update(chunk);
            size += chunk.length;
        }
    } catch (error) {
        if (error instanceof Error && 'code' in error && MISSING.has(String(error.code))) return null;
        throw error;
    }
    return { hash: hasher.digest('hex'), size };
}

async function checkRows(mount: CheckMount): Promise<MountReport> {
    if (!existsSync(join(mount.dir, 'metadata.db'))) {
        return { label: mount.label, problems: [{ kind: 'no metadata.db', n: 1, examples: [{ id: mount.dir }] }] };
    }
    const { rows, pending } = withCopy(mount.dir, (db) => ({
        rows: db.query<Row, []>('SELECT id, file, name, type, parentId, size, hash, trashedFrom FROM paths').all(),
        pending: db.query<Pending, []>(PENDING_SELECT).all(),
    }));
    const found = new Map<string, Finding[]>();
    const add = (kind: string, finding: Finding) => {
        const list = found.get(kind);
        if (list) list.push(finding);
        else found.set(kind, [finding]);
    };
    const byId = new Map(rows.map((row) => [row.id, row]));
    const pendingKeys = new Set(pending.map((p) => p.storageKey));

    // As the mount finds a key: the file segments up the chain on `local`, the row's own file on S3.
    const keyOf = (row: Row): string => {
        if (mount.s3) return row.file;
        const segments: string[] = [];
        for (let at: Row | undefined = row; at?.parentId; at = byId.get(at.parentId)) {
            if (at.file) segments.unshift(at.file);
        }
        return segments.join('/');
    };
    // A document keeps its own rows, such as its data.db, whose sizes the document's sync owns.
    const inDocument = (row: Row): boolean => {
        for (let at = byId.get(row.parentId ?? ''); at; at = byId.get(at.parentId ?? '')) {
            if (at.type !== 'folder') return true;
        }
        return false;
    };
    const s3 = mount.s3 && new Bun.S3Client(mount.s3);
    const fileOf = (key: string) =>
        s3 ? s3.file(mount.s3?.prefix ? `${mount.s3.prefix}/${key}` : key) : Bun.file(join(mount.dir, 'data', key));

    // A copy S3 makes by itself has no hash in its row, so a belief is held against the bytes' own hash.
    const hashes = new Map<string, string>();
    for (const row of rows) {
        if (row.parentId && !byId.has(row.parentId)) add('orphan', { id: row.id, name: row.name });
        if (row.type !== 'file' || inDocument(row)) continue;
        const key = keyOf(row);
        let bytes: { hash: string; size: number } | null;
        try {
            bytes = await hashOf(fileOf(key));
        } catch (error) {
            add('read error', { id: row.id, key, found: String(error).slice(0, 200) });
            continue;
        }
        if (bytes === null) {
            add(pendingKeys.has(key) ? 'staged only' : 'bytes missing', { id: row.id, name: row.name, key });
            continue;
        }
        const { hash } = bytes;
        hashes.set(row.id, hash);
        if (row.size !== null && bytes.size !== row.size) {
            add('size', { id: row.id, name: row.name, key, row: row.size, found: bytes.size });
        } else if (row.hash && hash !== row.hash) {
            add('hash', { id: row.id, name: row.name, key, row: row.hash.slice(0, 12), found: hash.slice(0, 12) });
        }
    }

    // A trash root hangs under the mount root but counts in no folder; what was trashed with its folder still counts.
    const children = Map.groupBy(
        rows.filter((row) => row.parentId && !row.trashedFrom),
        (row) => row.parentId,
    );
    for (const row of rows) {
        if (row.type !== 'folder' || row.size === null) continue;
        const live = children.get(row.id) ?? [];
        if (live.some((child) => child.size === null)) continue;
        const sum = live.reduce((total, child) => total + (child.size ?? 0), 0);
        if (sum !== row.size) add('folder size', { id: row.id, name: row.name, row: row.size, found: sum });
    }

    for (const p of pending) add('pending uploads left', { id: p.storageKey, row: p.attempt });
    for (const belief of mount.believed) {
        const row = byId.get(belief.id);
        const hash = hashes.get(belief.id);
        if (!row) add('believed missing', { id: belief.id });
        else if (hash !== undefined && hash !== belief.sha) {
            add('believed hash', {
                id: belief.id,
                name: row.name,
                row: belief.sha.slice(0, 12),
                found: hash.slice(0, 12),
            });
        }
    }
    const problems = [...found].map(([kind, list]) => ({ kind, n: list.length, examples: list.slice(0, 8) }));
    return { label: mount.label, problems };
}

function countPending(root: string, label: string, since: number): PendingReport {
    const rows = withCopy(join(root, label), (db) => db.query<Pending, []>(PENDING_SELECT).all());
    return { label, pending: rows.length, older: rows.filter((row) => row.enqueuedAt <= since).length };
}

if (import.meta.main) {
    const input: CheckInput = JSON.parse(await Bun.stdin.text());
    const out =
        input.mode === 'pending'
            ? [...new Bun.Glob('{home,team}/*/mounts/*/metadata.db').scanSync(input.root)].map((db) =>
                  countPending(input.root, dirname(db), input.since),
              )
            : await Promise.all(input.mounts.map(checkRows));
    await Bun.write(Bun.stdout, JSON.stringify(out));
}
