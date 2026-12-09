import { Database } from 'bun:sqlite';
import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CheckInput, MountReport, PendingReport } from '../drive-check';
import { sha256 } from '../lib';

const root = mkdtempSync(join(tmpdir(), 'soak-drive-test-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

type Row = {
    id: string;
    file: string;
    name: string;
    type: string;
    parentId: string | null;
    size: number | null;
    hash: string | null;
    trashedFrom?: string;
};

// A `local` mount as the API lays it out: metadata.db with the columns the check reads, data/ with the bytes.
function fakeMount(name: string, rows: Row[], bytes: Record<string, string>, pending: string[] = []): string {
    const dir = join(root, name);
    mkdirSync(join(dir, 'data'), { recursive: true });
    for (const [key, text] of Object.entries(bytes)) {
        mkdirSync(join(dir, 'data', key, '..'), { recursive: true });
        writeFileSync(join(dir, 'data', key), text);
    }
    const db = new Database(join(dir, 'metadata.db'));
    db.run(`CREATE TABLE paths (id TEXT PRIMARY KEY, file TEXT NOT NULL DEFAULT '', name TEXT NOT NULL, type TEXT NOT NULL,
        parentId TEXT, size INTEGER DEFAULT 0, hash TEXT, trashedAt INTEGER, trashedFrom TEXT)`);
    db.run(`CREATE TABLE pending_uploads (storageKey TEXT PRIMARY KEY, stagingPath TEXT NOT NULL, attempt INTEGER NOT NULL
        DEFAULT 0, enqueuedAt INTEGER NOT NULL, nextAttemptAt INTEGER NOT NULL, isDatabase INTEGER NOT NULL DEFAULT 1)`);
    const insert = db.prepare(
        'INSERT INTO paths (id, file, name, type, parentId, size, hash, trashedAt, trashedFrom) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    for (const r of rows) {
        insert.run(
            r.id,
            r.file,
            r.name,
            r.type,
            r.parentId,
            r.size,
            r.hash,
            r.trashedFrom ? 1700000000 : null,
            r.trashedFrom ?? null,
        );
    }
    for (const [k, key] of pending.entries()) {
        db.prepare('INSERT INTO pending_uploads VALUES (?, ?, ?, ?, ?, ?)').run(key, `s${k}`, 2, 1000 * (k + 1), 0, 0);
    }
    db.close();
    return dir;
}

const hello = sha256(new TextEncoder().encode('hello'));
const world = sha256(new TextEncoder().encode('world!!'));
const gone = sha256(new TextEncoder().encode('gone'));

function consistentRows(): Row[] {
    return [
        { id: 'root', file: '', name: 'root', type: 'folder', parentId: null, size: 5 + 13, hash: null },
        { id: 'f1', file: 'a.txt', name: 'a.txt', type: 'file', parentId: 'root', size: 5, hash: hello },
        { id: 'd1', file: 'docs', name: 'docs', type: 'folder', parentId: 'root', size: 7 + 6, hash: null },
        { id: 'f2', file: 'b.bin', name: 'b.bin', type: 'file', parentId: 'd1', size: 7, hash: world },
        { id: 'doc', file: 'Plan.eigendoc', name: 'Plan', type: 'doc', parentId: 'd1', size: 6, hash: null },
        { id: 'ddb', file: 'data.db', name: 'data.db', type: 'file', parentId: 'doc', size: 99, hash: null },
        {
            id: 't1',
            file: '.trash/t1.txt',
            name: 't1.txt',
            type: 'file',
            parentId: 'root',
            size: 4,
            hash: gone,
            trashedFrom: 'd1',
        },
    ];
}
const consistentBytes = {
    'a.txt': 'hello',
    'docs/b.bin': 'world!!',
    'docs/Plan.eigendoc/data.db': 'dbdbdb',
    '.trash/t1.txt': 'gone',
};

async function check(input: CheckInput) {
    const child = Bun.spawn(['bun', join(import.meta.dir, '..', 'drive-check.ts')], {
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
    });
    child.stdin.write(JSON.stringify(input));
    await child.stdin.end();
    const [out, err, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
    ]);
    if (code !== 0) throw new Error(err);
    return JSON.parse(out);
}

const kinds = (report: MountReport) => Object.fromEntries(report.problems.map((p) => [p.kind, p.n]));

test('a consistent mount and its believed files pass', async () => {
    const dir = fakeMount('ok', consistentRows(), consistentBytes);
    const believed = [
        { id: 'f1', sha: hello },
        { id: 't1', sha: gone },
    ];
    const [report]: MountReport[] = await check({
        mode: 'rows',
        mounts: [{ label: 'u0', dir, storage: 'local', believed }],
    });
    expect(report.err).toBeUndefined();
    expect(report.files).toBe(3);
    expect(report.problems).toEqual([]);
});

test('each problem kind is found and counted', async () => {
    const rows = consistentRows();
    rows[1].hash = sha256(new TextEncoder().encode('other'));
    rows[3].size = 8;
    rows.push(
        { id: 'f3', file: 'missing.txt', name: 'missing.txt', type: 'file', parentId: 'root', size: 0, hash: null },
        { id: 'o1', file: 'x', name: 'x', type: 'file', parentId: 'nowhere', size: 0, hash: null },
        { id: 'p1', file: 'staged.bin', name: 'staged.bin', type: 'file', parentId: 'root', size: 0, hash: null },
    );
    const dir = fakeMount('bad', rows, consistentBytes, ['staged.bin']);
    const believed = [
        { id: 'f2', sha: hello },
        { id: 'lost', sha: hello },
    ];
    const [report]: MountReport[] = await check({
        mode: 'rows',
        mounts: [{ label: 'u0', dir, storage: 'local', believed }],
    });
    expect(kinds(report)).toEqual({
        hash: 1,
        size: 1,
        'bytes missing': 2,
        orphan: 1,
        'staged only': 1,
        'pending uploads left': 1,
        'folder size': 1,
        'believed missing': 1,
        'believed hash': 1,
    });
    const examples = Object.fromEntries(report.problems.map((p) => [p.kind, p.examples.map((e) => e.id)]));
    expect(examples.hash).toEqual(['f1']);
    expect(examples['bytes missing'].sort()).toEqual(['f3', 'o1']);
    expect(examples['believed missing']).toEqual(['lost']);
    expect(examples['believed hash']).toEqual(['f2']);
    expect(examples['folder size']).toEqual(['d1']);
});

test('a mount without metadata.db answers an error, not a crash', async () => {
    const [report]: MountReport[] = await check({
        mode: 'rows',
        mounts: [{ label: 'none', dir: join(root, 'nope'), storage: 'local', believed: [] }],
    });
    expect(report.err).toContain('no metadata.db');
});

test('pending counts the rows enqueued at or before a time', async () => {
    const dir = fakeMount('pending', consistentRows(), consistentBytes, ['k1', 'k2']);
    const mounts = [{ label: 'u0', dir, storage: 'local' as const, believed: [] }];
    const [early]: PendingReport[] = await check({ mode: 'pending', mounts, since: 1500 });
    expect(early).toEqual({ label: 'u0', pending: 2, older: 1, maxAttempt: 2 });
    const [late]: PendingReport[] = await check({ mode: 'pending', mounts, since: 0 });
    expect(late.older).toBe(0);
});
