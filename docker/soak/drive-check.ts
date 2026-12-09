// The soak's look at the drives from inside eigen-api, where it runs as a script with its input on stdin. It reads a
// copy of each mount's metadata.db and -wal, never the live file, and checks rows against bytes, folder sizes, orphans,
// staged copies and pending uploads, and that each file the users believe in has its row and hash; or it counts the
// pending uploads, which the chaos drain watch polls. It imports nothing outside Bun, as no node_modules is there.

import { Database } from 'bun:sqlite';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export type CheckMount = {
    label: string;
    dir: string;
    storage: 'local' | 's3';
    s3?: {
        endpoint: string;
        bucket: string;
        prefix: string;
        accessKeyId: string;
        secretAccessKey: string;
        region: string;
    };
    believed: { id: string; sha: string }[];
};

// Pending counts every mount under the data root, since a queue anywhere, such as a document's, holds the drain up.
export type CheckInput = { mode: 'rows'; mounts: CheckMount[] } | { mode: 'pending'; root: string; since: number };

export type Finding = { id: string; name?: string; key?: string; row?: string | number; found?: string | number };
export type MountReport = {
    label: string;
    err?: string;
    rows: number;
    files: number;
    problems: { kind: string; n: number; examples: Finding[] }[];
};
export type PendingReport = { label: string; pending: number; older: number; maxAttempt: number };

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

const sha256 = (bytes: Uint8Array): string => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');

async function checkRows(mount: CheckMount): Promise<MountReport> {
    const report: MountReport = { label: mount.label, rows: 0, files: 0, problems: [] };
    if (!existsSync(join(mount.dir, 'metadata.db'))) return { ...report, err: `no metadata.db in ${mount.dir}` };
    const { rows, pending } = withCopy(mount.dir, (db) => ({
        rows: db.query<Row, []>('SELECT id, file, name, type, parentId, size, hash, trashedFrom FROM paths').all(),
        pending: db.query<Pending, []>('SELECT storageKey, attempt, enqueuedAt FROM pending_uploads').all(),
    }));
    const found = new Map<string, Finding[]>();
    const add = (kind: string, finding: Finding) => found.set(kind, [...(found.get(kind) ?? []), finding]);
    const byId = new Map(rows.map((row) => [row.id, row]));
    const pendingKeys = new Set(pending.map((p) => p.storageKey));
    report.rows = rows.length;

    // As the mount finds a key: the file segments up the chain on `local`, the row's own file on S3.
    const keyOf = (row: Row): string => {
        if (mount.storage === 's3') return row.file;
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
    const s3Key = (key: string) => (mount.s3?.prefix ? `${mount.s3.prefix}/${key}` : key);
    const read = async (key: string): Promise<Uint8Array | null> => {
        if (s3) {
            const file = s3.file(s3Key(key));
            return (await file.exists()) ? new Uint8Array(await file.arrayBuffer()) : null;
        }
        const full = join(mount.dir, 'data', key);
        return existsSync(full) && statSync(full).isFile() ? new Uint8Array(readFileSync(full)) : null;
    };

    for (const row of rows) {
        if (row.parentId && !byId.has(row.parentId)) add('orphan', { id: row.id, name: row.name });
        if (row.type !== 'file' || inDocument(row)) continue;
        report.files++;
        const key = keyOf(row);
        let bytes: Uint8Array | null;
        try {
            bytes = await read(key);
        } catch (error) {
            add('read error', { id: row.id, key, found: String(error).slice(0, 200) });
            continue;
        }
        if (bytes === null) {
            add(pendingKeys.has(key) ? 'staged only' : 'bytes missing', { id: row.id, name: row.name, key });
        } else if (row.size !== null && bytes.length !== row.size) {
            add('size', { id: row.id, name: row.name, key, row: row.size, found: bytes.length });
        } else if (row.hash && sha256(bytes) !== row.hash) {
            add('hash', {
                id: row.id,
                name: row.name,
                key,
                row: row.hash.slice(0, 12),
                found: sha256(bytes).slice(0, 12),
            });
        }
    }

    // A trash root hangs under the mount root but counts in no folder; what was trashed with its folder still counts.
    const children = new Map<string, Row[]>();
    for (const row of rows) {
        if (row.parentId && !row.trashedFrom) children.set(row.parentId, [...(children.get(row.parentId) ?? []), row]);
    }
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
        if (!row) add('believed missing', { id: belief.id });
        else if (row.hash !== belief.sha) {
            add('believed hash', {
                id: belief.id,
                name: row.name,
                row: row.hash?.slice(0, 12),
                found: belief.sha.slice(0, 12),
            });
        }
    }
    report.problems = [...found].map(([kind, list]) => ({ kind, n: list.length, examples: list.slice(0, 8) }));
    return report;
}

function countPending(root: string, label: string, since: number): PendingReport {
    const rows = withCopy(join(root, label), (db) =>
        db.query<Pending, []>('SELECT storageKey, attempt, enqueuedAt FROM pending_uploads').all(),
    );
    return {
        label,
        pending: rows.length,
        older: rows.filter((row) => row.enqueuedAt <= since).length,
        maxAttempt: rows.reduce((max, row) => Math.max(max, row.attempt), 0),
    };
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
