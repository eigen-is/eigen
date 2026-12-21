import { Database } from 'bun:sqlite';
import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// The API exports no subpath for its mount schema; a test may reach into another workspace's source.
import type { DrivePath } from '@workspace/lib/types/drive';
import { referenceOf } from '@workspace/lib/types/owner';
import { MOUNT_DB_CONFIG } from '../../../../apps/api/src/lib/mount/db-config';
import { grantDelta, levelIn } from '../access';
import { makeDrive } from '../drive';
import type { Area } from '../drive-beliefs';
import {
    addItem,
    certainLive,
    copiesIn,
    mayMove,
    mayRestore,
    membersProblem,
    move,
    moveOut,
    nameFits,
    newArea,
    purge,
    rename,
    restorable,
    restore,
    settleMove,
    trash,
    unsure,
} from '../drive-beliefs';
import type { CheckInput, MountReport, PendingReport } from '../drive-check';
import type { Problem } from '../harness';
import { sha256 } from '../harness';
import { fakeRun } from './fake';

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

// A `local` mount as the API lays it out: metadata.db built by the API's own migrations, data/ with the bytes. So a
// schema change the drive check doesn't follow fails here.
function fakeMount(name: string, rows: Row[], bytes: Record<string, string>, pending: string[] = []): string {
    const dir = join(root, 'data', 'home', name, 'mounts', 'default');
    mkdirSync(join(dir, 'data'), { recursive: true });
    for (const [key, text] of Object.entries(bytes)) {
        mkdirSync(join(dir, 'data', key, '..'), { recursive: true });
        writeFileSync(join(dir, 'data', key), text);
    }
    const db = new Database(join(dir, 'metadata.db'));
    for (const migration of MOUNT_DB_CONFIG.migrations) migration.up(db);
    const insert = db.prepare(
        `INSERT INTO paths (id, file, name, type, parentId, ownerId, mimeType, size, hash, trashedAt, trashedFrom)
        VALUES (?, ?, ?, ?, ?, 'u', 'application/octet-stream', ?, ?, ?, ?)`,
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
    const enqueue = db.prepare(
        'INSERT INTO pending_uploads (storageKey, stagingPath, attempt, enqueuedAt, nextAttemptAt) VALUES (?, ?, 2, ?, 0)',
    );
    for (const [k, key] of pending.entries()) enqueue.run(key, `s${k}`, 1000 * (k + 1));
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
        mounts: [{ label: 'u0', dir, believed }],
    });
    expect(report.problems).toEqual([]);
});

test('a file whose row has no hash, such as an S3 copy, is believed by its bytes', async () => {
    const rows = consistentRows();
    rows[3].hash = null;
    const dir = fakeMount('unhashed', rows, consistentBytes);
    const check2 = (sha: string) =>
        check({ mode: 'rows', mounts: [{ label: 'u0', dir, believed: [{ id: 'f2', sha }] }] });
    const [right]: MountReport[] = await check2(world);
    expect(right.problems).toEqual([]);
    const [wrong]: MountReport[] = await check2(hello);
    expect(kinds(wrong)).toEqual({ 'believed hash': 1 });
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
        mounts: [{ label: 'u0', dir, believed }],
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

test('a mount without metadata.db is a problem, not a crash', async () => {
    const [report]: MountReport[] = await check({
        mode: 'rows',
        mounts: [{ label: 'none', dir: join(root, 'nope'), believed: [] }],
    });
    expect(kinds(report)).toEqual({ 'no metadata.db': 1 });
});

test('pending counts, in every mount under the data root, the rows enqueued at or before a time', async () => {
    fakeMount('pending', consistentRows(), consistentBytes, ['k1', 'k2']);
    const data = join(root, 'data');
    const mounts = '{home,team}/*/mounts/*';
    const early: PendingReport[] = await check({ mode: 'pending', root: data, mounts, since: 1500 });
    expect(early.find((m) => m.label === 'home/pending/mounts/default')).toEqual({
        label: 'home/pending/mounts/default',
        pending: 2,
        older: 1,
    });
    const late: PendingReport[] = await check({ mode: 'pending', root: data, mounts, since: 0 });
    expect(late.every((m) => m.older === 0)).toBe(true);
});

// Beliefs: one area with M the mount root, R the area's root, folders A and B, files f1, f2, f3.
function area() {
    const a = newArea({
        kind: 'own',
        user: 0,
        by: 0,
        owner: 'u',
        mount: 'default',
        mountRoot: 'M',
        root: 'R',
        s3: false,
    });
    addItem(a, { id: 'A', type: 'folder', name: 'A', parent: 'R' });
    addItem(a, { id: 'f1', type: 'file', name: 'f1.bin', parent: 'A', sha: 's1' });
    addItem(a, { id: 'f2', type: 'file', name: 'f2.bin', parent: 'R', sha: 's2' });
    addItem(a, { id: 'B', type: 'folder', name: 'B', parent: 'A' });
    addItem(a, { id: 'f3', type: 'file', name: 'f3.bin', parent: 'B', sha: 's3' });
    return a;
}
// What a read of an item answers: its folder and its name.
const pathIn = (parentId: string, name: string): DrivePath => ({
    id: name,
    name,
    mountId: 'default',
    type: 'file',
    parentId,
    ownerId: 'u',
    mimeType: 'application/octet-stream',
    size: 0,
    hash: null,
    thumbnail: null,
    acl: null,
    visibility: 'private',
    visibilityExpiresAt: null,
    endedVisibility: null,
    sharingRestricted: false,
    details: null,
    trashedAt: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
});
const state = (a: Area, id: string) => {
    const item = a.items[id];
    return `${item.state} ${item.parent}${item.trashedFrom ? ` from ${item.trashedFrom}` : ''}${item.uncertain ? ' ?' : ''}`;
};

test('an upload, a rename and a move change only what succeeded', () => {
    const a = area();
    expect(state(a, 'f1')).toBe('live A');
    rename(a, 'f2', 'g.bin');
    expect(a.items.f2.name).toBe('g.bin');
    move(a, ['f2', 'f1'], 'B', ['f1']);
    expect(state(a, 'f2')).toBe('live B');
    expect(state(a, 'f1')).toBe('live A');
});

test('a trash takes the subtree along, a restore brings it back where it came from', () => {
    const a = area();
    trash(a, ['A'], []);
    expect(state(a, 'A')).toBe('trashed M from R');
    expect(state(a, 'f1')).toBe('trashed A');
    expect(state(a, 'f3')).toBe('trashed B');
    restore(a, ['A'], []);
    expect(state(a, 'A')).toBe('live R');
    for (const id of ['f1', 'B', 'f3']) expect(a.items[id].state).toBe('live');
});

test('what was trashed on its own stays in the trash when its folder comes back', () => {
    const a = area();
    trash(a, ['f3'], []);
    trash(a, ['B'], []);
    restore(a, ['B'], []);
    expect(state(a, 'B')).toBe('live A');
    expect(state(a, 'f3')).toBe('trashed M from B');
});

test('a restore whose folder is in the trash or gone lands at the mount root', () => {
    const a = area();
    trash(a, ['f1'], []);
    trash(a, ['A'], []);
    restore(a, ['f1'], []);
    expect(state(a, 'f1')).toBe('live M');
    trash(a, ['f2'], []);
    restore(a, ['f2'], ['f2']);
    expect(state(a, 'f2')).toBe('trashed M from R');
});

test('a delete for good takes the subtree, and a plain item trashed from inside stays and restores to the root', () => {
    const a = area();
    trash(a, ['f3'], []);
    trash(a, ['A'], []);
    purge(a, ['A'], []);
    for (const id of ['A', 'f1', 'B']) expect(a.items[id].state).toBe('gone');
    expect(state(a, 'f3')).toBe('trashed M from B');
    expect(state(a, 'f2')).toBe('live R');
    restore(a, ['f3'], []);
    expect(state(a, 'f3')).toBe('live M');
});

test('an unanswered op makes its targets and their subtrees uncertain, not a root trashed from inside', () => {
    const a = area();
    trash(a, ['f3'], []);
    unsure(a, ['A']);
    for (const id of ['A', 'f1', 'B']) expect(a.items[id].uncertain).toBe(true);
    for (const id of ['f2', 'f3']) expect(a.items[id].uncertain).toBeUndefined();
    expect(certainLive(a).map((item) => item.id)).toEqual(['f2']);
});

test('only an unanswered delete for good leaves an item maybe gone', () => {
    const a = area();
    unsure(a, ['f2']);
    expect(a.items.f2.mayBeGone).toBeUndefined();
    trash(a, ['A'], []);
    unsure(a, ['A'], 'gone');
    for (const id of ['A', 'f1', 'B', 'f3']) expect(a.items[id].mayBeGone).toBe(true);
});

test('a delete for good leaves an item an unclear move left pending to its read, not maybe gone', () => {
    const a = area();
    mayMove(a, ['B'], 'R');
    trash(a, ['f2'], []);
    purge(a, ['f2'], []);
    for (const id of ['B', 'f3']) expect(a.items[id].mayBeGone).toBeUndefined();
    expect([state(a, 'B'), state(a, 'f3')]).toEqual(['live A ?', 'live B']);
});

test('a read settles an unclear move: under its parent or the other folder, else or when gone a problem', () => {
    const a = area();
    mayMove(a, ['f1', 'f2', 'B', 'A'], 'R');
    expect(settleMove(a, 'f1', pathIn('A', 'f1.bin'))).toBeNull();
    expect(settleMove(a, 'f2', pathIn('R', 'f2.bin'))).toBeNull();
    expect([state(a, 'f1'), state(a, 'f2')]).toEqual(['live A', 'live R']);
    expect(settleMove(a, 'B', pathIn('M', 'B'))).toContain('sits under M, believed under A or R');
    expect(state(a, 'B')).toBe('live M');
    expect(settleMove(a, 'A', undefined)).toContain('is missing');
    expect(state(a, 'A')).toBe('gone R');
});

test('a move out of a share that stayed in it settles under the share folder', () => {
    const s = shareArea();
    const own = area();
    moveOut(s, own, 'g2', 'A');
    mayMove(own, ['g2'], 'S');
    expect(settleMove(own, 'g2', pathIn('S', 'g2.bin'))).toBeNull();
    expect(state(own, 'g2')).toBe('live S');
});

test('a restore whose folder is uncertain may land in it or at the mount root, until a read settles which', () => {
    const a = area();
    trash(a, ['f1'], []);
    a.items.A.uncertain = true;
    restore(a, ['f1'], []);
    expect(state(a, 'f1')).toBe('live A ?');
    expect(a.items.f1.orUnder).toBe('M');
    expect(settleMove(a, 'f1', pathIn('M', 'f1.bin'))).toBeNull();
    expect(state(a, 'f1')).toBe('live M');
});

test('an unclear restore is read before the next op, so a delete of its folder takes what came back', () => {
    const a = area();
    trash(a, ['f1', 'f2'], []);
    mayRestore(a, ['f1', 'f2']);
    expect([a.items.f1.orUnder, a.items.f2.orUnder]).toEqual(['A', 'R']);
    expect(settleMove(a, 'f1', pathIn('A', 'f1.bin'))).toBeNull();
    expect(settleMove(a, 'f2', { ...pathIn('M', 'f2.bin'), trashedAt: new Date(0) })).toBeNull();
    expect([state(a, 'f1'), state(a, 'f2')]).toEqual(['live A', 'trashed M from R']);
    trash(a, ['A'], []);
    purge(a, ['A'], []);
    expect(state(a, 'f1')).toBe('gone A');
});

test('a folder an unclear restore brought back has its subtree live again, what left it on its own still trashed', () => {
    const a = area();
    trash(a, ['f3'], []);
    trash(a, ['A'], []);
    mayRestore(a, ['A']);
    expect(settleMove(a, 'A', pathIn('R', 'A'))).toBeNull();
    expect(['A', 'f1', 'B', 'f3'].map((id) => state(a, id))).toEqual([
        'live R',
        'live A',
        'live A',
        'trashed M from B',
    ]);
});

test('restorable drops a root whose folder lies in another chosen root', () => {
    const a = area();
    trash(a, ['f3'], []);
    trash(a, ['B'], []);
    trash(a, ['f2'], []);
    expect(restorable(a, ['f3', 'B', 'f2']).sort()).toEqual(['B', 'f2']);
    expect(restorable(a, ['B', 'f3']).sort()).toEqual(['B']);
});

test('an upload or a copy may take a free name beside the one it asked for', () => {
    expect(nameFits('a.bin', 'a.bin')).toBe(true);
    expect(nameFits('a.bin', 'a (2).bin')).toBe(true);
    expect(nameFits('a', 'a (13)')).toBe(true);
    expect(nameFits('a.bin', 'b (2).bin')).toBe(false);
    expect(nameFits('a (4).bin', 'a (5).bin')).toBe(true);
});

test('a restore takes the name the server gave, so a copy of its folder finds each item under its own', () => {
    const a = area();
    addItem(a, { id: 'r', type: 'file', name: 'x.md', parent: 'A' });
    trash(a, ['r'], []);
    addItem(a, { id: 'c', type: 'file', name: 'x.md', parent: 'A' });
    restore(a, ['r'], []);
    settleMove(a, 'r', pathIn('A', 'x (2).md'));
    const sources = certainLive(a).filter((item) => item.parent === 'A');
    const listing = [
        { id: 'copy-f1', type: 'file', name: 'f1.bin' },
        { id: 'copy-B', type: 'folder', name: 'B' },
        { id: 'copy-x', type: 'file', name: 'x.md' },
        { id: 'copy-x2', type: 'file', name: 'x (2).md' },
    ];
    const found = copiesIn(sources, listing);
    expect(found.get('c')?.id).toBe('copy-x');
    expect(found.get('r')?.id).toBe('copy-x2');
    expect(found.size).toBe(sources.length);
});

test('a restored item takes the name and folder read back, which must be the one it left', () => {
    const a = area();
    trash(a, ['f1', 'f2'], []);
    restore(a, ['f1', 'f2'], []);
    expect(settleMove(a, 'f2', pathIn('R', 'f2 (2).bin'))).toBeNull();
    expect(state(a, 'f2')).toBe('live R');
    expect(a.items.f2.name).toBe('f2 (2).bin');
    expect(settleMove(a, 'f1', pathIn('M', 'f1.bin'))).toContain('believed under A');
});

// A member's reference, which an id of 32 letters or digits makes.
const idOf = (letter: string) => referenceOf({ id: letter.repeat(32), email: `${letter}@eigen.test`, isGuest: false });

// A share area of owner o's drive with grantee j, granted rw at 0–10, read-only at 40–45.
function shareArea(): Area {
    const s = newArea({
        kind: 'share',
        user: 1,
        by: 0,
        owner: 'o',
        mount: 'default',
        mountRoot: 'M',
        root: 'S',
        s3: false,
    });
    s.access.push({ from: 0, to: 10, level: 'rw' }, { from: 40, to: 45, level: 'r' });
    addItem(s, { id: 'C', type: 'folder', name: 'C', parent: 'S' });
    addItem(s, { id: 'g1', type: 'file', name: 'g1.bin', parent: 'C', sha: 't1' });
    addItem(s, { id: 'g2', type: 'file', name: 'g2.bin', parent: 'S', sha: 't2' });
    return s;
}

test('a change to a share is one entry for the grantee, and the level reads back from the stored ACL', () => {
    expect(grantDelta('rw', 'j')).toEqual({ add: [{ id: 'j', read: true, write: true }] });
    expect(grantDelta('r', 'j')).toEqual({ add: [{ id: 'j', read: true, write: false }] });
    expect(grantDelta('none', 'j')).toEqual({ remove: ['j'] });
    const entry = (id: string, write: boolean) => ({ id: idOf(id), read: true, write });
    const other = entry('k', true);
    expect(levelIn([other, entry('j', true)], idOf('j'))).toBe('rw');
    expect(levelIn([entry('j', false)], idOf('j'))).toBe('r');
    expect(levelIn([other], idOf('j'))).toBe('none');
    expect(levelIn(null, idOf('j'))).toBe('none');
});

test("a share's members are its owner and the grantee at its level, and no one else", () => {
    const member = (id: string, write: boolean) => ({ ref: idOf(id), read: true, write });
    const [o, j] = [idOf('o'), idOf('j')];
    const owner = member('o', true);
    expect(membersProblem([owner, member('j', true)], o, j, 'rw')).toBeNull();
    expect(membersProblem([owner, member('j', false)], o, j, 'r')).toBeNull();
    expect(membersProblem([owner], o, j, 'none')).toBeNull();
    expect(membersProblem([owner, member('j', true)], o, j, 'r')).toContain(j);
    expect(membersProblem([owner, member('j', false)], o, j, 'none')).toContain(j);
    expect(membersProblem([owner], o, j, 'rw')).toContain(j);
    expect(membersProblem([member('j', true)], o, j, 'rw')).toContain(o);
    expect(membersProblem([member('o', false), member('j', true)], o, j, 'rw')).toContain(o);
    expect(membersProblem([owner, member('j', true), member('k', false)], o, j, 'rw')).toContain(idOf('k'));
});

test('an item the owner moves out of a share leaves its beliefs with its subtree and joins the own area', () => {
    const s = shareArea();
    const own = area();
    moveOut(s, own, 'C', 'A');
    expect(Object.keys(s.items)).toEqual(['g2']);
    expect(state(own, 'C')).toBe('live A');
    expect(state(own, 'g1')).toBe('live C');
    expect(own.items.g1.sha).toBe('t1');
    moveOut(own, s, 'C', 'S');
    expect(Object.keys(s.items).sort()).toEqual(['C', 'g1', 'g2']);
    expect(own.items.C).toBeUndefined();
});

// u0's share S to u1 against a fake Eigen whose folders, as a mount's, refuse a second of one name with a 409.
function shareRun() {
    const names = new Set<string>();
    let made = 0;
    const dir = mkdtempSync(join(root, 'run-'));
    const share = newArea({
        kind: 'share',
        user: 1,
        by: 0,
        owner: 'u0',
        mount: 'default',
        mountRoot: 'M',
        root: 'S',
        s3: false,
    });
    share.access.push({ from: 1, to: 2, level: 'rw' });
    writeFileSync(join(dir, 'drive.json'), JSON.stringify({ counter: 0, areas: [share], canaries: [] }));
    const { run, stop } = fakeRun(dir, async (request) => {
        const { pathname } = new URL(request.url);
        if (pathname.includes('/folder/')) {
            const { folderName }: { folderName: string } = await request.json();
            if (names.has(folderName)) return new Response('Conflict', { status: 409 });
            names.add(folderName);
            return Response.json({ id: `d${++made}`, name: folderName });
        }
        if (pathname.includes('/file/')) return Response.json([{ id: `f${++made}`, name: 'canary.txt' }]);
        return Response.json({ success: true });
    });
    return { drive: makeDrive(run), stop };
}

test('the revoke runs again on a kept stack, each time with a canary of its own in the share', async () => {
    const { drive, stop } = shareRun();
    await drive.revokeAll?.();
    await drive.revokeAll?.();
    stop();
    const tokens = drive.canaryTokens().map((canary) => canary.token);
    expect(tokens).toHaveLength(2);
    expect(new Set(tokens).size).toBe(2);
});

test('a move out of a share with no clear answer goes back to the share once a read finds it there', async () => {
    const dir = mkdtempSync(join(root, 'run-'));
    const own = area();
    own.owner = 'u0';
    const share = shareArea();
    share.owner = 'u0';
    delete share.items.g1;
    writeFileSync(join(dir, 'drive.json'), JSON.stringify({ counter: 0, areas: [own, share], canaries: [] }));
    const { run, stop } = fakeRun(dir, (request) => {
        const { pathname } = new URL(request.url);
        if (pathname.endsWith('/path/move')) return new Response('Unavailable', { status: 503 });
        if (pathname.endsWith('/path/g2')) return Response.json({ id: 'g2', parentId: 'S', name: 'g2.bin' });
        return Response.json([]);
    });
    const drive = makeDrive(run);
    const op = (name: string) => drive.ops.find((o) => o.name === name)?.run(run.users[0]);
    await op('moveOut');
    await op('list');
    stop();
    drive.save();
    const saved: { areas: Area[] } = JSON.parse(readFileSync(join(dir, 'drive.json'), 'utf8'));
    expect(saved.areas[0].items.g2).toBeUndefined();
    expect(state(saved.areas[1], 'g2')).toBe('live S');
});

// A `docker` on PATH that takes the copy of the drive check, then reports a torn copy's problem on the first check
// only when `torn`.
function fakeDocker(torn: boolean): string {
    const bin = mkdtempSync(join(root, 'bin-'));
    const first = JSON.stringify([{ label: 'u0', problems: torn ? [{ kind: 'orphan', n: 1, examples: [] }] : [] }]);
    const clean = JSON.stringify([{ label: 'u0', problems: [] }]);
    const script = `#!/bin/sh
cat > /dev/null
case "$*" in *"sh -c"*) exit 0;; esac
if [ -f "${bin}/ran" ]; then echo '${clean}'; else touch "${bin}/ran"; echo '${first}'; fi
`;
    writeFileSync(join(bin, 'docker'), script, { mode: 0o755 });
    return bin;
}

// Drive's final check against a fake Eigen whose path reads answer `statuses` by id, and a fake drive check. Bun.spawn
// finds `docker` on the PATH the process started with, so the check runs in a child given the fake.
// A status answers with a body; 'missing' answers as the API does to an owner whose item is gone: 200, no body.
async function finalWith(
    areas: Area[],
    statuses: Record<string, number | 'missing'>,
    torn = false,
): Promise<Problem[]> {
    const dir = mkdtempSync(join(root, 'run-'));
    writeFileSync(join(dir, 'drive.json'), JSON.stringify({ counter: 0, areas, canaries: [] }));
    const code = `
        import { makeDrive } from '../drive';
        import { fakeRun } from './fake';
        const team = { id: 't'.repeat(32), mounts: [{ name: 'Soak S3', id: 'm', rootPathId: 'r' }] };
        const statuses = ${JSON.stringify(statuses)};
        const { run, stop } = fakeRun(${JSON.stringify(dir)}, (request) => {
            const id = new URL(request.url).pathname.split('/path/')[1] ?? '';
            const status = statuses[id];
            if (status === 'missing') return new Response('', { status: 200 });
            if (status !== undefined) return new Response('{}', { status });
            return Response.json(request.url.includes('my-teams') ? [team] : []);
        });
        console.log(JSON.stringify(await makeDrive(run).final()));
        stop();
    `;
    const env = { ...process.env, PATH: `${fakeDocker(torn)}:${process.env.PATH}` };
    const child = Bun.spawn(['bun', '-e', code], { cwd: import.meta.dir, env, stdout: 'pipe', stderr: 'pipe' });
    const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    if (!out.trim()) throw new Error(err);
    return JSON.parse(out.trim().split('\n').at(-1) ?? '');
}

test('the rows check runs again when a copy of metadata.db may have been torn', async () => {
    expect(await finalWith([], {}, true)).toEqual([]);
}, 20_000);

test('an item deleted for good must be missing: 404, 403, or 200 with no item as its owner reads it', async () => {
    const a = area();
    a.owner = 'u0';
    for (const id of ['f1', 'f2', 'B', 'f3']) a.items[id].state = 'gone';
    delete a.items.A;
    const problems = await finalWith([a], { f1: 404, f2: 503, B: 200, f3: 'missing' });
    expect(problems.map((p) => p.detail)).toEqual([
        'u0 own: f2 f2.bin believed deleted for good, answers 503',
        'u0 own: B B believed deleted for good, answers 200',
    ]);
}, 20_000);
