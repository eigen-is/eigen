// The soak's Drive domain. Its seed gives each user an area on its own `local` drive and one on a team's S3 drive on
// MinIO, a share with each ring neighbour and a canary; its ops upload, list, read back, rename, copy, move, trash,
// restore and delete for good, single or bulk, and keep beliefs of where each item is and what its bytes hash to. The
// final check compares the beliefs with what the API answers, then the rows with the bytes through the drive check
// inside eigen-api. run.ts makes it with makeDrive and runs its ops in each user's loop.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { CheckInput, MountReport } from './drive-check';
import type { CanaryToken, Domain, OpSpec, Problem, Run, User } from './lib';
import { inChaos, inContainer, judge, reach, record, said, saidRaw, say, sha256 } from './lib';

type ItemState = 'live' | 'trashed' | 'gone';

export type Item = {
    id: string;
    type: 'file' | 'folder';
    name: string;
    parent: string;
    sha?: string;
    state: ItemState;
    // On a trash root, the folder it left; the order of trashes is seq.
    trashedFrom?: string;
    seq?: number;
    // A restore may take a free name beside the old one.
    free?: boolean;
    // An op on it got no clear answer, so the final check accepts either state.
    uncertain?: boolean;
};

export type Area = {
    kind: 'own' | 'team' | 'share';
    user: number;
    owner: string;
    mount: string;
    mountRoot: string;
    root: string;
    s3: boolean;
    seq: number;
    items: Record<string, Item>;
};

type NewItem = Pick<Item, 'id' | 'type' | 'name' | 'parent' | 'sha'>;

export function newArea(spec: Omit<Area, 'items' | 'seq'>): Area {
    return { ...spec, seq: 0, items: {} };
}

export function addItem(area: Area, item: NewItem): void {
    area.items[item.id] = { ...item, state: 'live' };
}

export function rename(area: Area, id: string, name: string): void {
    area.items[id].name = name;
    area.items[id].free = false;
}

export function move(area: Area, ids: readonly string[], target: string, failed: readonly string[]): void {
    for (const id of ids) if (!failed.includes(id)) area.items[id].parent = target;
}

// The item and everything under it by parent; a trash root hangs under the mount root, so it is no part of it.
function below(area: Area, id: string): string[] {
    const found = [id];
    for (let i = 0; i < found.length; i++) {
        for (const item of Object.values(area.items)) if (item.parent === found[i]) found.push(item.id);
    }
    return found;
}

// below() and the trash roots that left a folder in it, which a delete for good takes along.
function takenAlong(area: Area, id: string): string[] {
    const found = below(area, id);
    for (let i = 0; i < found.length; i++) {
        for (const item of Object.values(area.items)) {
            if (item.trashedFrom === found[i] && !found.includes(item.id)) found.push(...below(area, item.id));
        }
    }
    return found;
}

export function trash(area: Area, ids: readonly string[], failed: readonly string[]): void {
    for (const id of ids) {
        const item = area.items[id];
        if (failed.includes(id) || item.state !== 'live') continue;
        for (const under of below(area, id).slice(1)) {
            if (area.items[under].state === 'live') area.items[under].state = 'trashed';
        }
        Object.assign(item, { state: 'trashed', trashedFrom: item.parent, parent: area.mountRoot, seq: ++area.seq });
    }
}

// The folder a restore goes back to, as the mount picks it: the one it left while live, else the mount root.
function landing(area: Area, from: string): string | 'uncertain' {
    if (from === area.root || from === area.mountRoot) return from;
    const folder = area.items[from];
    if (folder.uncertain) return 'uncertain';
    return folder.state === 'live' ? from : area.mountRoot;
}

export function restore(area: Area, ids: readonly string[], failed: readonly string[]): void {
    const order = [...ids].sort((a, b) => (area.items[b].seq ?? 0) - (area.items[a].seq ?? 0));
    for (const id of order) {
        const item = area.items[id];
        if (failed.includes(id) || item.trashedFrom === undefined) continue;
        const to = landing(area, item.trashedFrom);
        if (to === 'uncertain') {
            unsure(area, [id]);
            continue;
        }
        Object.assign(item, { state: 'live', parent: to, free: true, trashedFrom: undefined, seq: undefined });
        for (const under of below(area, id).slice(1)) {
            const child = area.items[under];
            if (child.state === 'trashed' && child.trashedFrom === undefined) child.state = 'live';
        }
    }
}

export function purge(area: Area, ids: readonly string[], failed: readonly string[]): void {
    for (const id of ids) {
        if (failed.includes(id) || area.items[id].state !== 'trashed') continue;
        for (const gone of takenAlong(area, id)) area.items[gone].state = 'gone';
    }
}

export function unsure(area: Area, ids: readonly string[]): void {
    for (const id of ids) for (const under of takenAlong(area, id)) area.items[under].uncertain = true;
}

// Trash roots to restore at once whose landing no other chosen root holds, so the order of the restore can't matter.
export function restorable(area: Area, ids: readonly string[]): string[] {
    return ids.filter((id) => {
        const from = area.items[id].trashedFrom;
        return !ids.some((other) => other !== id && from !== undefined && below(area, other).includes(from));
    });
}

export function certainLive(area: Area): Item[] {
    return Object.values(area.items).filter((item) => item.state === 'live' && !item.uncertain);
}

// `name` or the numbered name a create picks beside it, such as `photo (2).jpg`.
export function nameFits(name: string, actual: string, free: boolean): boolean {
    if (actual === name) return true;
    if (!free) return false;
    const dot = name.lastIndexOf('.');
    const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    return (
        actual.startsWith(`${base} (`) &&
        actual.endsWith(`)${ext}`) &&
        /^ \(\d+\)$/.test(actual.slice(base.length, actual.length - ext.length))
    );
}

const CHANGE_FAILED = 'The item could not be changed';
const EXTENSIONS = ['.bin', '.txt', '.md', ''];

type DriveState = { teamOwner: string; teamMount: string; counter: number; areas: Area[]; canaries: CanaryToken[] };

export function makeDrive(run: Run): Domain {
    const file = join(run.dir, 'drive.json');
    let state: DriveState = existsSync(file)
        ? JSON.parse(readFileSync(file, 'utf8'))
        : { teamOwner: '', teamMount: '', counter: 0, areas: [], canaries: [] };
    const next = () => ++state.counter;
    const userOf = (area: Area): User => run.users[area.user];
    const tree = (area: Area) => userOf(area).api.drive({ ownerId: area.owner })({ mountId: area.mount });
    const spec = (area: Area, op: string, n = 1): OpSpec => ({
        domain: 'drive',
        op: `${area.kind} ${op}`,
        from: Date.now(),
        n,
        s3: area.s3,
    });
    const folders = (area: Area) => [
        area.root,
        ...certainLive(area)
            .filter((i) => i.type === 'folder')
            .map((i) => i.id),
    ];
    const childrenOf = (area: Area, folder: string) => certainLive(area).filter((item) => item.parent === folder);

    async function must<T>(
        what: string,
        call: Promise<{ data: T | null; status: number; error: unknown }>,
    ): Promise<T> {
        const answer = await reach(call);
        if (answer.data === null) throw new Error(`${what}: ${answer.status} ${said(answer)}`);
        return answer.data;
    }

    async function uploadFiles(
        user: User,
        area: Area,
        parent: string,
        files: { name: string; bytes: Uint8Array<ArrayBuffer> }[],
    ) {
        const form = new FormData();
        for (const f of files) form.append('file', new File([f.bytes], f.name));
        return reach(user.fetch(`/drive/${area.owner}/${area.mount}/file/${parent}`, { method: 'POST', body: form }));
    }

    // A bulk's answer: refused items stay as they were, unless chaos may have half changed them; a crash is a FAIL.
    function settle(
        area: Area,
        op: OpSpec,
        user: User,
        answer: { status: number; data: BulkResult | null; error: unknown },
        ids: readonly string[],
    ): string[] | null {
        const cls = judge(run, user, op, answer.status, said(answer));
        if (cls !== 'ok' || answer.data === null) {
            unsure(area, ids);
            return null;
        }
        const failed = answer.data.failed;
        if (failed.length === 0) return [];
        const crashed = failed.some((f) => f.message === CHANGE_FAILED);
        const chaos = inChaos({ from: op.from, to: Date.now(), s3: area.s3 }, run.windows);
        record(
            run,
            user,
            { ...op, op: `${op.op}-refused`, n: failed.length },
            {
                status: answer.status,
                cls: crashed ? 'FAIL_OUTCOME' : 'ok',
                detail: JSON.stringify(failed.slice(0, 3)),
            },
        );
        const refused = failed.map((f) => f.id);
        if (crashed || chaos) unsure(area, refused);
        return refused;
    }

    async function upload(user: User, area: Area): Promise<void> {
        const { tools } = user;
        const parent = tools.pick(folders(area));
        const files = Array.from({ length: tools.rand() < 0.6 ? 1 : tools.int(2, 6) }, () => {
            const bytes = tools.bytes(tools.int(100, area.s3 ? 256_000 : 64_000));
            return { name: `${area.kind}-u${user.i}-${next()}${tools.pick(EXTENSIONS)}`, bytes, sha: sha256(bytes) };
        });
        const op = spec(area, 'upload', files.length);
        const answer = await uploadFiles(user, area, parent, files);
        if (judge(run, user, op, answer.status, await saidRaw(answer)) !== 'ok' || !(answer instanceof Response))
            return;
        const rows: DrivePath[] = await answer.json();
        if (rows.length !== files.length) {
            record(run, user, op, {
                status: 200,
                cls: 'FAIL_OUTCOME',
                detail: `${rows.length} rows for ${files.length} files`,
            });
        }
        for (const row of rows) {
            const sent = files.find((f) => nameFits(f.name, row.name, true));
            addItem(area, { id: row.id, type: 'file', name: row.name, parent, sha: sent?.sha });
        }
    }

    async function readBack(user: User, area: Area): Promise<void> {
        const known = certainLive(area).filter((item) => item.sha !== undefined);
        if (known.length === 0) return upload(user, area);
        const item = user.tools.pick(known);
        const op = spec(area, 'read back');
        const answer = await reach(user.fetch(`/drive/${area.owner}/${area.mount}/file/${item.id}/download`));
        if (judge(run, user, op, answer.status, await saidRaw(answer)) !== 'ok' || !(answer instanceof Response))
            return;
        const got = sha256(await answer.arrayBuffer());
        if (got !== item.sha) {
            record(run, user, op, {
                status: 200,
                cls: 'FAIL_OUTCOME',
                detail: `${item.id} ${item.name}: sha ${got.slice(0, 12)}, uploaded ${item.sha?.slice(0, 12)}`,
            });
        }
    }

    async function list(user: User, area: Area): Promise<void> {
        const answer = await reach(
            tree(area)
                .folder({ pathId: user.tools.pick(folders(area)) })
                .get(),
        );
        judge(run, user, spec(area, 'list'), answer.status, said(answer));
    }

    async function mkdir(user: User, area: Area): Promise<void> {
        const parent = user.tools.pick(folders(area));
        const name = `d-u${user.i}-${next()}`;
        const op = spec(area, 'mkdir');
        const answer = await reach(tree(area).folder({ pathId: parent }).post({ folderName: name }));
        if (judge(run, user, op, answer.status, said(answer)) === 'ok' && answer.data) {
            addItem(area, { id: answer.data.id, type: 'folder', name: answer.data.name, parent });
        }
    }

    async function renameOne(user: User, area: Area): Promise<void> {
        const items = certainLive(area);
        if (items.length === 0) return upload(user, area);
        const item = user.tools.pick(items);
        const dot = item.name.lastIndexOf('.');
        const name = `r-u${user.i}-${next()}${item.type === 'file' && dot > 0 ? item.name.slice(dot) : ''}`;
        const op = spec(area, 'rename');
        const answer = await reach(tree(area).path({ pathId: item.id }).rename.put({ newName: name }));
        if (judge(run, user, op, answer.status, said(answer)) === 'ok') rename(area, item.id, name);
        else unsure(area, [item.id]);
    }

    // Some children of one folder, as a person selects them, and the folders they may go to: not into themselves.
    function selection(user: User, area: Area, folderShare: number) {
        const from = user.tools.pick(folders(area).filter((f) => childrenOf(area, f).length > 0));
        if (from === undefined) return null;
        const pool = childrenOf(area, from).filter((item) => item.type === 'file' || user.tools.rand() < folderShare);
        const chosen = user.tools.sample(pool, user.tools.subsetSize(pool.length, run.knobs.maxBulk));
        if (chosen.length === 0) return null;
        const inside = new Set(chosen.flatMap((item) => below(area, item.id)));
        return { from, chosen, targets: folders(area).filter((f) => !inside.has(f)) };
    }

    async function copy(user: User, area: Area): Promise<void> {
        const picked = selection(user, area, 0.2);
        if (!picked) return upload(user, area);
        const { chosen, targets } = picked;
        const target = user.tools.pick(targets);
        const op = spec(area, 'copy', chosen.length);
        const answer = await reach(
            tree(area).path.copy.post({
                ids: chosen.map((item) => item.id),
                targetOwnerId: area.owner,
                targetMountId: area.mount,
                targetParentId: target,
            }),
        );
        if (settle(area, op, user, answer, []) === null || answer.data === null) return;
        const { copies, failed } = answer.data;
        if (copies.length + failed.length !== chosen.length) {
            record(run, user, op, {
                status: 200,
                cls: 'FAIL_OUTCOME',
                detail: `${copies.length} copies and ${failed.length} refused of ${chosen.length}`,
            });
        }
        for (const made of copies) {
            const source = chosen.find((item) => item.type === made.type && nameFits(item.name, made.name, true));
            if (!source) {
                record(run, user, op, {
                    status: 200,
                    cls: 'FAIL_OUTCOME',
                    detail: `a copy ${made.name} of no chosen item`,
                });
                continue;
            }
            addItem(area, { id: made.id, type: source.type, name: made.name, parent: target, sha: source.sha });
        }
    }

    async function moveSome(user: User, area: Area): Promise<void> {
        const picked = selection(user, area, 0.3);
        if (!picked) return upload(user, area);
        const targets = picked.targets.filter((f) => f !== picked.from);
        if (targets.length === 0) return;
        const target = user.tools.pick(targets);
        const ids = picked.chosen.map((item) => item.id);
        const op = spec(area, 'move', ids.length);
        const failed = settle(
            area,
            op,
            user,
            await reach(tree(area).path.move.put({ ids, targetParentId: target })),
            ids,
        );
        if (failed) move(area, ids, target, failed);
    }

    async function trashSome(user: User, area: Area): Promise<void> {
        const picked = selection(user, area, 0.3);
        if (!picked) return upload(user, area);
        const ids = picked.chosen.map((item) => item.id);
        const op = spec(area, 'trash', ids.length);
        const failed = settle(area, op, user, await reach(tree(area).path.delete.post({ ids })), ids);
        if (failed) trash(area, ids, failed);
    }

    const trashRoots = (area: Area) =>
        Object.values(area.items).filter(
            (item) => item.state === 'trashed' && item.trashedFrom !== undefined && !item.uncertain,
        );

    async function restoreSome(user: User, area: Area): Promise<void> {
        const roots = trashRoots(area).map((item) => item.id);
        if (roots.length === 0) return trashSome(user, area);
        const ids = restorable(area, user.tools.sample(roots, user.tools.subsetSize(roots.length, run.knobs.maxBulk)));
        const op = spec(area, 'restore', ids.length);
        const failed = settle(area, op, user, await reach(tree(area).trash.restore.post({ ids })), ids);
        if (failed) restore(area, ids, failed);
    }

    async function purgeSome(user: User, area: Area): Promise<void> {
        const roots = trashRoots(area).map((item) => item.id);
        if (roots.length === 0) return trashSome(user, area);
        const ids = user.tools.sample(roots, user.tools.subsetSize(roots.length, run.knobs.maxBulk));
        const op = spec(area, 'delete for good', ids.length);
        const failed = settle(area, op, user, await reach(tree(area).trash.delete.post({ ids })), ids);
        if (failed) purge(area, ids, failed);
    }

    // A neighbour's share takes uploads, listings and read-backs; the other ops stay in the user's own areas.
    const areaFor = (user: User, withShare: boolean): Area =>
        user.tools.pick(state.areas.filter((area) => area.user === user.i && (withShare || area.kind !== 'share')));
    const on =
        (act: (user: User, area: Area) => Promise<void>, withShare = false) =>
        (user: User) =>
            act(user, areaFor(user, withShare));

    async function seed(): Promise<void> {
        const admin = run.admin;
        const config = await must('GET /p/config', admin.api.p.config.get());
        const created = await admin.fetch('/auth/organization/create-team', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: `Soak ${run.stack.run}`, organizationId: config.orgId }),
        });
        if (created.status !== 200) throw new Error(`create team: ${created.status} ${await created.text()}`);
        const team: { id: string } = await created.json();
        for (const user of run.users) {
            const added = await admin.fetch('/auth/organization/add-team-member', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ teamId: team.id, userId: user.id, organizationId: config.orgId }),
            });
            if (added.status !== 200)
                throw new Error(`add u${user.i} to the team: ${added.status} ${await added.text()}`);
        }
        const teamOwner = `team_${team.id}`;
        run.owners.add(teamOwner);
        const mount = await must(
            'add the S3 team mount',
            admin.api
                .team({ ownerId: teamOwner })
                .mount.post({ name: 'Soak S3', storageType: 's3', maxSizeMB: 100_000, s3Config: run.stack.s3 }),
        );
        state = { ...state, teamOwner, teamMount: mount.id };
        const teamRoot = await must(
            'team root',
            run.users[0].api.drive({ ownerId: teamOwner })({ mountId: mount.id }).root.get(),
        );
        if (teamRoot === null) throw new Error('the team drive has no root');

        const mkdir_ = async (user: User, owner: string, mountId: string, parent: string, name: string) =>
            (
                await must(
                    `mkdir ${name}`,
                    user.api
                        .drive({ ownerId: owner })({ mountId })
                        .folder({ pathId: parent })
                        .post({ folderName: name }),
                )
            ).id;
        const fill = async (user: User, area: Area, parent: string, n: number) => {
            const files = Array.from({ length: n }, () => {
                const bytes = user.tools.bytes(user.tools.int(200, 16_000));
                return { name: `${area.kind}-u${user.i}-${next()}.bin`, bytes, sha: sha256(bytes) };
            });
            const answer = await uploadFiles(user, area, parent, files);
            if (!(answer instanceof Response) || answer.status !== 200)
                throw new Error(`seed upload: ${answer.status}`);
            const rows: DrivePath[] = await answer.json();
            for (const [k, row] of rows.entries())
                addItem(area, { id: row.id, type: 'file', name: row.name, parent, sha: files[k].sha });
        };
        const canary = async (user: User, owner: string, mountId: string, parent: string, label: string) => {
            const token = `cnry${Array.from(user.tools.bytes(8), (b) => b.toString(16).padStart(2, '0')).join('')}`;
            const folder = await mkdir_(user, owner, mountId, parent, `${label}-canary`);
            const form = new FormData();
            form.append(
                'file',
                new File([`The soak's canary ${token}. No one but its owner may read it.`], `canary ${token}.txt`),
            );
            const answer = await user.fetch(`/drive/${owner}/${mountId}/file/${folder}`, {
                method: 'POST',
                body: form,
            });
            if (answer.status !== 200) throw new Error(`canary upload: ${answer.status} ${await answer.text()}`);
            const [row]: DrivePath[] = await answer.json();
            const base = `/drive/${owner}/${mountId}`;
            state.canaries.push({
                token,
                owner: user.i,
                searchable: true,
                paths: [`${base}/path/${row.id}`, `${base}/file/${row.id}/download`, `${base}/folder/${folder}`],
            });
        };

        await Promise.all(
            run.users.map(async (user) => {
                const home = await must(
                    'own root',
                    user.api.drive({ ownerId: user.id })({ mountId: 'default' }).root.get(),
                );
                if (home === null) throw new Error(`u${user.i} has no drive root`);
                const own = newArea({
                    kind: 'own',
                    user: user.i,
                    owner: user.id,
                    mount: 'default',
                    mountRoot: home.id,
                    root: await mkdir_(user, user.id, 'default', home.id, 'mix'),
                    s3: false,
                });
                const shared = newArea({
                    kind: 'team',
                    user: user.i,
                    owner: teamOwner,
                    mount: mount.id,
                    mountRoot: teamRoot.id,
                    root: await mkdir_(user, teamOwner, mount.id, teamRoot.id, `u${user.i}`),
                    s3: true,
                });
                for (const area of [own, shared]) {
                    for (const name of ['a', 'b']) {
                        addItem(area, {
                            id: await mkdir_(user, area.owner, area.mount, area.root, name),
                            type: 'folder',
                            name,
                            parent: area.root,
                        });
                    }
                    await fill(user, area, area.root, area.s3 ? 5 : 10);
                    state.areas.push(area);
                }
                await canary(user, user.id, 'default', home.id, `u${user.i}`);
                const neighbours = new Set([
                    (user.i + 1) % run.users.length,
                    (user.i + run.users.length - 1) % run.users.length,
                ]);
                neighbours.delete(user.i);
                for (const j of neighbours) {
                    const folder = await mkdir_(user, user.id, 'default', home.id, `share-to-u${j}`);
                    await must(
                        `share to u${j}`,
                        user.api
                            .drive({ ownerId: user.id })({ mountId: 'default' })
                            .path({ pathId: folder })
                            .acl.put({ add: [{ id: run.users[j].id, read: true, write: true }] }),
                    );
                    const area = newArea({
                        kind: 'share',
                        user: j,
                        owner: user.id,
                        mount: 'default',
                        mountRoot: home.id,
                        root: folder,
                        s3: false,
                    });
                    await fill(user, area, folder, 2);
                    state.areas.push(area);
                }
            }),
        );
        await canary(run.users[0], teamOwner, mount.id, teamRoot.id, 'team');
        for (const area of state.areas.filter((a) => a.kind === 'share')) {
            await must(
                `u${area.user} lists its share`,
                userOf(area)
                    .api.drive({ ownerId: area.owner })({ mountId: area.mount })
                    .folder({ pathId: area.root })
                    .get(),
            );
        }
        save();
        say(`drive seeded: team ${teamOwner}, S3 mount ${mount.id}, ${state.areas.length} areas`);
    }

    function save(): void {
        writeFileSync(file, JSON.stringify(state));
    }

    async function finalArea(area: Area): Promise<Problem[]> {
        const problems: Problem[] = [];
        const where = `u${area.user} ${area.kind}`;
        const problem = (detail: string) =>
            problems.push({ what: 'drive beliefs', detail: `${where}: ${detail}`, tolerated: false });
        const items = Object.values(area.items);
        for (const item of items.filter((i) => i.uncertain)) {
            problems.push({ what: 'uncertain', detail: `${where} ${item.type} ${item.id}`, tolerated: true });
        }
        const certain = items.filter((i) => !i.uncertain);
        const parents = new Set(certain.filter((i) => i.state === 'live').map((i) => i.parent));
        for (const parent of parents) {
            const answer = await reach(tree(area).folder({ pathId: parent }).get());
            if (answer.data === null) {
                problem(`listing ${parent} → ${answer.status} ${said(answer)}`);
                continue;
            }
            const listed = new Map(answer.data.map((path) => [path.id, path]));
            for (const item of certain.filter((i) => i.state === 'live' && i.parent === parent)) {
                const path = listed.get(item.id);
                if (!path) problem(`${item.type} ${item.id} ${item.name} believed live under ${parent}, missing`);
                else if (!nameFits(item.name, path.name, item.free ?? false))
                    problem(`${item.id} is named ${path.name}, believed ${item.name}`);
                else if (item.sha !== undefined && path.hash !== item.sha)
                    problem(`${item.id} ${item.name} hashes ${path.hash}, uploaded ${item.sha}`);
            }
        }
        const roots = certain.filter((i) => i.state === 'trashed' && i.trashedFrom !== undefined);
        if (roots.length > 0) {
            const answer = await reach(tree(area).trash.get());
            const inTrash = new Set((answer.data ?? []).map((path) => path.id));
            for (const item of roots)
                if (!inTrash.has(item.id)) problem(`${item.id} ${item.name} believed in the trash, not there`);
        }
        for (const item of certain.filter(
            (i) => i.state === 'gone' || (i.state === 'trashed' && i.trashedFrom === undefined),
        )) {
            const answer = await reach(tree(area).path({ pathId: item.id }).get());
            const path = answer.data;
            if (item.state === 'gone' && path?.id)
                problem(`${item.id} ${item.name} believed deleted for good, still there`);
            if (item.state === 'trashed' && !path?.trashedAt)
                problem(
                    `${item.id} ${item.name} believed trashed with its folder, answers ${answer.status} ${path?.trashedAt ?? 'live'}`,
                );
        }
        return problems;
    }

    async function final(): Promise<Problem[]> {
        const problems = (await Promise.all(state.areas.map(finalArea))).flat();
        const believedOn = (owner: string) =>
            state.areas
                .filter((area) => area.owner === owner)
                .flatMap((area) => Object.values(area.items))
                .flatMap((item) =>
                    item.state !== 'gone' && !item.uncertain && item.sha !== undefined
                        ? [{ id: item.id, sha: item.sha }]
                        : [],
                );
        const input: CheckInput = {
            mode: 'rows',
            mounts: [
                ...run.users.map((user) => ({
                    label: `u${user.i}`,
                    dir: `/app/data/home/${user.id}/mounts/default`,
                    storage: 'local' as const,
                    believed: believedOn(user.id),
                })),
                {
                    label: 'team',
                    dir: `/app/data/team/${state.teamOwner.slice('team_'.length)}/mounts/${state.teamMount}`,
                    storage: 's3',
                    s3: run.stack.s3,
                    believed: believedOn(state.teamOwner),
                },
            ],
        };
        const reports: MountReport[] = JSON.parse(
            await inContainer(run.stack, join(import.meta.dir, 'drive-check.ts'), JSON.stringify(input)),
        );
        for (const report of reports) {
            if (report.err)
                problems.push({
                    what: 'drive rows vs bytes',
                    detail: `${report.label}: ${report.err}`,
                    tolerated: false,
                });
            for (const p of report.problems) {
                problems.push({
                    what: 'drive rows vs bytes',
                    detail: `${report.label} ${p.kind} ×${p.n}: ${JSON.stringify(p.examples)}`,
                    tolerated: false,
                });
            }
        }
        save();
        return problems;
    }

    return {
        name: 'drive',
        seed,
        ops: {
            upload: { weight: 20, run: on(upload, true) },
            readBack: { weight: 10, run: on(readBack, true) },
            list: { weight: 5, run: on(list, true) },
            mkdir: { weight: 5, run: on(mkdir) },
            rename: { weight: 10, run: on(renameOne) },
            copy: { weight: 10, run: on(copy) },
            move: { weight: 12, run: on(moveSome) },
            trash: { weight: 12, run: on(trashSome) },
            restore: { weight: 8, run: on(restoreSome) },
            purge: { weight: 6, run: on(purgeSome) },
        },
        canaryTokens: () => state.canaries,
        final,
        save,
    };
}
