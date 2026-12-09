// The soak's Drive domain. Its seed gives each user an area on its own `local` drive and one on a team's S3 drive on
// MinIO, a share with each ring neighbour and a canary; its ops upload, list, read back, rename, copy, move, trash,
// restore and delete for good, single or bulk, and keep beliefs of where each item is and what its bytes hash to. The
// final check compares the beliefs with what the API answers, then the rows with the bytes through the drive check
// inside eigen-api. run.ts makes it with makeDrive and runs its ops in each user's loop.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BULK_CHANGE_FAILED } from '@workspace/lib/constants/bulk';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { CheckInput, MountReport } from './drive-check';
import type { CanaryToken, Domain, OpSpec, Problem, Run, User } from './lib';
import {
    authPost,
    canaryToken,
    inContainer,
    judge,
    neighbours,
    record,
    said,
    say,
    settleBulk,
    sha256,
    TEAM_MOUNT,
} from './lib';

type ItemState = 'live' | 'trashed' | 'gone';

export type Item = {
    id: string;
    type: 'file' | 'folder';
    name: string;
    parent: string;
    sha?: string;
    state: ItemState;
    // On a trash root, the folder it left.
    trashedFrom?: string;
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
    items: Record<string, Item>;
};

type NewItem = Pick<Item, 'id' | 'type' | 'name' | 'parent' | 'sha'>;

export function newArea(spec: Omit<Area, 'items'>): Area {
    return { ...spec, items: {} };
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
        Object.assign(item, { state: 'trashed', trashedFrom: item.parent, parent: area.mountRoot });
    }
}

// The folder a restore goes back to, as the mount picks it: the one it left while live, else the mount root.
function landing(area: Area, from: string): string | 'uncertain' {
    if (from === area.root || from === area.mountRoot) return from;
    const folder = area.items[from];
    if (folder.uncertain) return 'uncertain';
    return folder.state === 'live' ? from : area.mountRoot;
}

// The ids come through restorable(), so no item lands in a folder another of them brings back, and order can't matter.
export function restore(area: Area, ids: readonly string[], failed: readonly string[]): void {
    for (const id of ids) {
        const item = area.items[id];
        if (failed.includes(id) || item.trashedFrom === undefined) continue;
        const to = landing(area, item.trashedFrom);
        if (to === 'uncertain') {
            unsure(area, [id]);
            continue;
        }
        Object.assign(item, { state: 'live', parent: to, free: true, trashedFrom: undefined });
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

const EXTENSIONS = ['.bin', '.txt', '.md', ''];

type DriveState = { teamId: string; teamMount: string; counter: number; areas: Area[]; canaries: CanaryToken[] };
type Upload = { name: string; bytes: Uint8Array<ArrayBuffer>; sha: string };

export function makeDrive(run: Run): Domain {
    const file = join(run.dir, 'drive.json');
    let state: DriveState = existsSync(file)
        ? JSON.parse(readFileSync(file, 'utf8'))
        : { teamId: '', teamMount: '', counter: 0, areas: [], canaries: [] };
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
        const answer = await call;
        if (answer.data === null) throw new Error(`${what}: ${answer.status} ${await said(answer)}`);
        return answer.data;
    }

    function uploadFiles(
        user: User,
        at: Pick<Area, 'owner' | 'mount'>,
        parent: string,
        files: readonly Pick<Upload, 'name' | 'bytes'>[],
    ) {
        const form = new FormData();
        for (const f of files) form.append('file', new File([f.bytes], f.name));
        return user.fetch(`/drive/${at.owner}/${at.mount}/file/${parent}`, { method: 'POST', body: form });
    }

    const randomFiles = (user: User, area: Area, n: number, maxSize: number, extensions: readonly string[]) =>
        Array.from({ length: n }, (): Upload => {
            const bytes = user.tools.bytes(user.tools.int(100, maxSize));
            const name = `${area.kind}-u${user.i}-${next()}${user.tools.pick(extensions)}`;
            return { name, bytes, sha: sha256(bytes) };
        });

    // Another user may have touched a shared folder, so a plain refusal is no FAIL; the server's own crash is.
    const settle = (
        area: Area,
        op: OpSpec,
        user: User,
        answer: Parameters<typeof settleBulk>[3],
        ids: readonly string[],
    ) =>
        settleBulk(
            run,
            user,
            op,
            answer,
            ids,
            (unsureIds) => unsure(area, unsureIds),
            (f) => f.message === BULK_CHANGE_FAILED,
        );

    async function upload(user: User, area: Area): Promise<void> {
        const { tools } = user;
        const parent = tools.pick(folders(area));
        const n = tools.rand() < 0.6 ? 1 : tools.int(2, 6);
        const files = randomFiles(user, area, n, area.s3 ? 256_000 : 64_000, EXTENSIONS);
        const op = spec(area, 'upload', files.length);
        const answer = await uploadFiles(user, area, parent, files);
        if ((await judge(run, user, op, answer)) !== 'ok') return;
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
        const answer = await user.fetch(`/drive/${area.owner}/${area.mount}/file/${item.id}/download`);
        if ((await judge(run, user, op, answer)) !== 'ok') return;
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
        const answer = await tree(area)
            .folder({ pathId: user.tools.pick(folders(area)) })
            .get();
        await judge(run, user, spec(area, 'list'), answer);
    }

    async function mkdir(user: User, area: Area): Promise<void> {
        const parent = user.tools.pick(folders(area));
        const name = `d-u${user.i}-${next()}`;
        const op = spec(area, 'mkdir');
        const answer = await tree(area).folder({ pathId: parent }).post({ folderName: name });
        if ((await judge(run, user, op, answer)) === 'ok' && answer.data) {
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
        const answer = await tree(area).path({ pathId: item.id }).rename.put({ newName: name });
        if ((await judge(run, user, op, answer)) === 'ok') rename(area, item.id, name);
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
        const answer = await tree(area).path.copy.post({
            ids: chosen.map((item) => item.id),
            targetOwnerId: area.owner,
            targetMountId: area.mount,
            targetParentId: target,
        });
        if ((await settle(area, op, user, answer, [])) === null || answer.data === null) return;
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
        const failed = await settle(
            area,
            op,
            user,
            await tree(area).path.move.put({ ids, targetParentId: target }),
            ids,
        );
        if (failed) move(area, ids, target, failed);
    }

    async function trashSome(user: User, area: Area): Promise<void> {
        const picked = selection(user, area, 0.3);
        if (!picked) return upload(user, area);
        const ids = picked.chosen.map((item) => item.id);
        const op = spec(area, 'trash', ids.length);
        const failed = await settle(area, op, user, await tree(area).path.delete.post({ ids }), ids);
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
        const failed = await settle(area, op, user, await tree(area).trash.restore.post({ ids }), ids);
        if (failed) restore(area, ids, failed);
    }

    async function purgeSome(user: User, area: Area): Promise<void> {
        const roots = trashRoots(area).map((item) => item.id);
        if (roots.length === 0) return trashSome(user, area);
        const ids = user.tools.sample(roots, user.tools.subsetSize(roots.length, run.knobs.maxBulk));
        const op = spec(area, 'delete for good', ids.length);
        const failed = await settle(area, op, user, await tree(area).trash.delete.post({ ids }), ids);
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
        const organizationId = config.orgId;
        const created = await authPost(admin, 'organization/create-team', {
            name: `Soak ${run.stack.run}`,
            organizationId,
        });
        const team: { id: string } = await created.json();
        for (const user of run.users) {
            await authPost(admin, 'organization/add-team-member', { teamId: team.id, userId: user.id, organizationId });
        }
        const teamOwner = `team_${team.id}`;
        const mount = await must(
            'add the S3 team mount',
            admin.api
                .team({ ownerId: teamOwner })
                .mount.post({ name: TEAM_MOUNT, storageType: 's3', maxSizeMB: 100_000, s3Config: run.stack.s3 }),
        );
        state = { ...state, teamId: team.id, teamMount: mount.id };
        const teamRoot = await must(
            'team root',
            run.users[0].api.drive({ ownerId: teamOwner })({ mountId: mount.id }).root.get(),
        );

        const makeFolder = async (user: User, at: Pick<Area, 'owner' | 'mount'>, parent: string, name: string) => {
            const folder = user.api.drive({ ownerId: at.owner })({ mountId: at.mount }).folder({ pathId: parent });
            return (await must(`mkdir ${name}`, folder.post({ folderName: name }))).id;
        };
        const fill = async (user: User, area: Area, parent: string, n: number) => {
            const files = randomFiles(user, area, n, 16_000, ['.bin']);
            const answer = await uploadFiles(user, area, parent, files);
            if (answer.status !== 200) throw new Error(`seed upload: ${answer.status} ${await said(answer)}`);
            const rows: DrivePath[] = await answer.json();
            for (const [k, row] of rows.entries())
                addItem(area, { id: row.id, type: 'file', name: row.name, parent, sha: files[k].sha });
        };
        const canary = async (user: User, at: Pick<Area, 'owner' | 'mount'>, parent: string, label: string) => {
            const token = canaryToken(user);
            const folder = await makeFolder(user, at, parent, `${label}-canary`);
            const bytes = new TextEncoder().encode(`The soak's canary ${token}. No one but its owner may read it.`);
            const answer = await uploadFiles(user, at, folder, [{ name: `canary ${token}.txt`, bytes }]);
            if (answer.status !== 200) throw new Error(`canary upload: ${answer.status} ${await said(answer)}`);
            const [row]: DrivePath[] = await answer.json();
            const base = `/drive/${at.owner}/${at.mount}`;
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
                const own = { owner: user.id, mount: 'default' };
                const team = { owner: teamOwner, mount: mount.id };
                const areas = [
                    newArea({
                        kind: 'own',
                        user: user.i,
                        ...own,
                        mountRoot: home.id,
                        root: await makeFolder(user, own, home.id, 'mix'),
                        s3: false,
                    }),
                    newArea({
                        kind: 'team',
                        user: user.i,
                        ...team,
                        mountRoot: teamRoot.id,
                        root: await makeFolder(user, team, teamRoot.id, `u${user.i}`),
                        s3: true,
                    }),
                ];
                for (const area of areas) {
                    for (const name of ['a', 'b']) {
                        const id = await makeFolder(user, area, area.root, name);
                        addItem(area, { id, type: 'folder', name, parent: area.root });
                    }
                    await fill(user, area, area.root, area.s3 ? 5 : 10);
                    state.areas.push(area);
                }
                await canary(user, own, home.id, `u${user.i}`);
                for (const j of neighbours(user.i, run.users.length)) {
                    const folder = await makeFolder(user, own, home.id, `share-to-u${j}`);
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
                        ...own,
                        mountRoot: home.id,
                        root: folder,
                        s3: false,
                    });
                    await fill(user, area, folder, 2);
                    state.areas.push(area);
                }
            }),
        );
        await canary(run.users[0], { owner: teamOwner, mount: mount.id }, teamRoot.id, 'team');
        for (const area of state.areas.filter((a) => a.kind === 'share')) {
            await must(`u${area.user} lists its share`, tree(area).folder({ pathId: area.root }).get());
        }
        save();
        say(`drive seeded: team ${team.id}, S3 mount ${mount.id}, ${state.areas.length} areas`);
    }

    function save(): void {
        writeFileSync(file, JSON.stringify(state));
    }

    async function finalArea(area: Area): Promise<Problem[]> {
        const problems: Problem[] = [];
        const where = `u${area.user} ${area.kind}`;
        const problem = (detail: string) => problems.push({ what: 'drive beliefs', detail: `${where}: ${detail}` });
        const items = Object.values(area.items);
        for (const item of items.filter((i) => i.uncertain)) {
            problems.push({ what: 'uncertain', detail: `${where} ${item.type} ${item.id}` });
        }
        const certain = items.filter((i) => !i.uncertain);
        const parents = new Set(certain.filter((i) => i.state === 'live').map((i) => i.parent));
        for (const parent of parents) {
            const answer = await tree(area).folder({ pathId: parent }).get();
            if (answer.data === null) {
                problem(`listing ${parent} → ${answer.status} ${await said(answer)}`);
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
            const answer = await tree(area).trash.get();
            const inTrash = new Set((answer.data ?? []).map((path) => path.id));
            for (const item of roots)
                if (!inTrash.has(item.id)) problem(`${item.id} ${item.name} believed in the trash, not there`);
        }
        for (const item of certain.filter(
            (i) => i.state === 'gone' || (i.state === 'trashed' && i.trashedFrom === undefined),
        )) {
            const answer = await tree(area).path({ pathId: item.id }).get();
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
                    believed: believedOn(user.id),
                })),
                {
                    label: 'team',
                    dir: `/app/data/team/${state.teamId}/mounts/${state.teamMount}`,
                    s3: run.stack.s3,
                    believed: believedOn(`team_${state.teamId}`),
                },
            ],
        };
        const reports: MountReport[] = JSON.parse(
            await inContainer(run.stack, join(import.meta.dir, 'drive-check.ts'), JSON.stringify(input)),
        );
        for (const report of reports) {
            for (const p of report.problems) {
                const detail = `${report.label} ${p.kind} ×${p.n}: ${JSON.stringify(p.examples)}`;
                problems.push({ what: 'drive rows vs bytes', detail });
            }
        }
        save();
        return problems;
    }

    return {
        name: 'drive',
        weight: 45,
        seed,
        ops: [
            { name: 'upload', weight: 20, run: on(upload, true) },
            { name: 'readBack', weight: 10, run: on(readBack, true) },
            { name: 'list', weight: 5, run: on(list, true) },
            { name: 'mkdir', weight: 5, run: on(mkdir) },
            { name: 'rename', weight: 10, run: on(renameOne) },
            { name: 'copy', weight: 10, run: on(copy) },
            { name: 'move', weight: 12, run: on(moveSome) },
            { name: 'trash', weight: 12, run: on(trashSome) },
            { name: 'restore', weight: 8, run: on(restoreSome) },
            { name: 'purge', weight: 6, run: on(purgeSome) },
        ],
        canaryTokens: () => state.canaries,
        final,
        save,
    };
}
