// The soak's Drive domain. Its seed gives each user an area on its own `local` drive and one on a team's S3 drive on
// MinIO, a share with each ring neighbour and a canary; its ops upload, list, read back, rename, copy, move, trash,
// restore and delete for good, single or bulk, and keep beliefs of where each item is and what its bytes hash to. An
// owner also changes a share's level for its grantee, whose ops there are judged by that grant's log, and moves a file
// out of a share, which the grantee must no longer read. The final check compares the beliefs with what the API
// answers, then the rows with the bytes through the drive check inside eigen-api, which also counts the pending
// uploads the drains wait for; then every share is revoked and gets a canary for the sweep.

import { join } from 'node:path';
import { BULK_CHANGE_FAILED } from '@workspace/lib/constants/bulk';
import { DEFAULT_MOUNT_ID } from '@workspace/lib/types/mount';
import { teamOwnerId } from '@workspace/lib/types/owner';
import type { Client, Stack } from './client';
import { authPost, must, said } from './client';
import type { Area, ShareLevel } from './drive-beliefs';
import {
    addItem,
    below,
    certainLive,
    copiesIn,
    grantDelta,
    levelIn,
    membersProblem,
    move,
    moveOut,
    nameFits,
    newArea,
    purge,
    rename,
    restorable,
    restore,
    shareAccess,
    trash,
    unsure,
} from './drive-beliefs';
import type { CheckInput, MountReport, PendingReport } from './drive-check';
import type { AccessChange, CanaryToken, Domain, OpSpec, Problem, Run, User } from './lib';
import {
    canaryToken,
    endChange,
    expectedAccess,
    inContainer,
    judge,
    neighbours,
    ownRoot,
    persisted,
    record,
    say,
    settleBulk,
    sha256,
    share,
    startChange,
    TEAM_MOUNT,
    teamDrive,
    UNCERTAIN,
} from './lib';

const EXTENSIONS = ['.bin', '.txt', '.md', ''];
// Where eigen-api keeps its data inside its container, and where a mount's database and bytes sit under it.
export const DATA_ROOT = '/app/data';
const mountPath = (home: string, id: string, mountId: string) => `${home}/${id}/mounts/${mountId}`;
const DRIVE_CHECK = join(import.meta.dir, 'drive-check.ts');
const SHARE_LEVELS: readonly (ShareLevel | 'none')[] = ['rw', 'r', 'none'];

type DriveState = { counter: number; areas: Area[]; canaries: CanaryToken[] };
export type Upload = { file: File; sha: string };

// One path of an owner's drive, such as a share's root or a shared document.
type PathAt = { ownerId: string; mountId: string; pathId: string };

const pathOf = (client: Client, at: PathAt) =>
    client.api.drive({ ownerId: at.ownerId })({ mountId: at.mountId }).path({ pathId: at.pathId });

// The owner gives the grantee another level, logged on the grant from the moment it is sent; the change answers
// 'unknown' as its level when its answer was unclear.
export async function changeGrant(
    run: Run,
    owner: User,
    op: OpSpec,
    at: PathAt,
    grantee: Client,
    log: AccessChange<ShareLevel>[],
    level: ShareLevel | 'none',
): Promise<AccessChange<ShareLevel>> {
    const change = startChange(log, level);
    const answer = await pathOf(owner, at).acl.put(grantDelta(level, grantee.id));
    endChange(change, await judge(run, owner, op, answer));
    return change;
}

// After a change with no clear answer, the stored ACL says which level holds, logged as a change of its own.
export async function settleGrant(
    run: Run,
    owner: User,
    op: OpSpec,
    at: PathAt,
    grantee: Client,
    log: AccessChange<ShareLevel>[],
): Promise<boolean> {
    const answer = await pathOf(owner, at).get();
    if ((await judge(run, owner, op, answer)) !== 'ok' || answer.data === null) return false;
    log.push({ from: op.from, to: Date.now(), level: levelIn(answer.data.acl, grantee.id) });
    return true;
}

// A revoke the final step makes outside chaos, which must answer.
export async function revokeGrant(owner: Client, at: PathAt, grantee: Client, log: AccessChange<ShareLevel>[]) {
    const revoked = startChange(log, 'none');
    await must(`revoke ${grantee.email} on ${at.pathId}`, pathOf(owner, at).acl.put(grantDelta('none', grantee.id)));
    endChange(revoked, 'ok');
}

// A multipart upload into one folder, as the drive's upload button sends it.
export function uploadFiles(user: Client, at: Pick<Area, 'owner' | 'mount'>, parent: string, files: readonly File[]) {
    const folder = user.api.drive({ ownerId: at.owner })({ mountId: at.mount }).file({ pathId: parent });
    return folder.post({ file: files });
}

// The pending uploads of every mount, which a queue anywhere, such as a document's, holds, and how many of them were
// enqueued at or before `since`.
export async function pendingUploads(stack: Stack, since: number): Promise<PendingReport[]> {
    const input: CheckInput = { mode: 'pending', root: DATA_ROOT, mounts: mountPath('{home,team}', '*', '*'), since };
    return JSON.parse(await inContainer(stack, DRIVE_CHECK, JSON.stringify(input)));
}

export function makeDrive(run: Run): Domain {
    const { state, save } = persisted<DriveState>(run, 'drive', () => ({ counter: 0, areas: [], canaries: [] }));
    const next = () => ++state.counter;
    const userOf = (area: Area): User => run.users[area.user];
    const ownerOf = (area: Area): User => {
        const owner = run.users.find((user) => user.id === area.owner);
        if (!owner) throw new Error(`no soak user owns the share ${area.root}`);
        return owner;
    };
    const tree = (area: Area, client: Client = userOf(area)) =>
        client.api.drive({ ownerId: area.owner })({ mountId: area.mount });
    // What a grantee's op on a share may count on through its span; undefined off a share.
    const accessOf = (area: Area, op: OpSpec, write: boolean) =>
        shareAccess(area, { from: op.from, to: Date.now() }, run.windows, write);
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

    const randomFiles = (user: User, area: Area, n: number, maxSize: number, extensions: readonly string[]) =>
        Array.from({ length: n }, (): Upload => {
            const bytes = user.tools.bytes(user.tools.int(100, maxSize));
            const name = `${area.kind}-u${user.i}-${next()}${user.tools.pick(extensions)}`;
            return { file: new File([bytes], name), sha: sha256(bytes) };
        });

    // Another user may have touched a shared folder, so a plain refusal is no FAIL; the server's own crash is.
    const settle = (
        area: Area,
        op: OpSpec,
        user: User,
        answer: Parameters<typeof settleBulk>[3],
        ids: readonly string[],
        risk?: Parameters<typeof unsure>[2],
    ) =>
        settleBulk(
            run,
            user,
            op,
            answer,
            ids,
            (unsureIds) => unsure(area, unsureIds, risk),
            (f) => f.message === BULK_CHANGE_FAILED,
        );

    async function upload(user: User, area: Area): Promise<void> {
        const { tools } = user;
        const parent = tools.pick(folders(area));
        const n = tools.rand() < 0.6 ? 1 : tools.int(2, 6);
        const files = randomFiles(user, area, n, area.s3 ? 256_000 : 64_000, EXTENSIONS);
        const op = spec(area, 'upload', files.length);
        const answer = await uploadFiles(
            user,
            area,
            parent,
            files.map((f) => f.file),
        );
        if ((await judge(run, user, op, answer, accessOf(area, op, true))) !== 'ok' || answer.data === null) return;
        const rows = answer.data;
        if (rows.length !== files.length) {
            record(run, user, op, {
                status: 200,
                cls: 'FAIL_OUTCOME',
                detail: `${rows.length} rows for ${files.length} files`,
            });
        }
        for (const row of rows) {
            const sent = files.find((f) => nameFits(f.file.name, row.name));
            addItem(area, { id: row.id, type: 'file', name: row.name, parent, sha: sent?.sha });
        }
    }

    async function readBack(user: User, area: Area): Promise<void> {
        const known = certainLive(area).filter((item) => item.sha !== undefined);
        if (known.length === 0) return upload(user, area);
        const item = user.tools.pick(known);
        const op = spec(area, 'read back');
        const answer = await user.fetch(`/drive/${area.owner}/${area.mount}/file/${item.id}/download`);
        // A file gone from the area meanwhile is one its owner moved out of the share during the read.
        const access = item.id in area.items ? accessOf(area, op, false) : 'race';
        if ((await judge(run, user, op, answer, access)) !== 'ok') return;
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
        const op = spec(area, 'list');
        const answer = await tree(area)
            .folder({ pathId: user.tools.pick(folders(area)) })
            .get();
        await judge(run, user, op, answer, accessOf(area, op, false));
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
        const parents = new Set(certainLive(area).map((item) => item.parent));
        const from = user.tools.pick(folders(area).filter((f) => parents.has(f)));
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
        // The server copies in the order asked, so the copies follow the chosen items it did not refuse.
        const sources = chosen.filter((item) => !failed.some((f) => f.id === item.id));
        for (const [k, made] of copies.entries()) {
            const source = sources[k];
            if (!source || source.type !== made.type || !nameFits(source.name, made.name)) {
                const detail = `the copy ${made.type} ${made.name} answers for ${source?.type} ${source?.name}`;
                record(run, user, op, { status: 200, cls: 'FAIL_OUTCOME', detail });
                continue;
            }
            addItem(area, { id: made.id, type: source.type, name: made.name, parent: target, sha: source.sha });
            if (made.type === 'folder') await adoptCopy(user, area, op, source.id, made.id);
        }
    }

    // A copied folder holds a copy of each item believed under its source, by the name it has there, which become
    // beliefs of their own; a listing without a clear answer leaves the copy uncertain.
    async function adoptCopy(user: User, area: Area, op: OpSpec, sourceId: string, copyId: string): Promise<void> {
        const sources = childrenOf(area, sourceId);
        if (sources.length === 0) return;
        const listing = await tree(area).folder({ pathId: copyId }).get();
        if (listing.data === null) {
            unsure(area, [copyId]);
            return;
        }
        const copies = copiesIn(sources, listing.data);
        for (const source of sources) {
            const made = copies.get(source.id);
            if (!made) {
                const detail = `the copy ${copyId} of ${sourceId} lacks ${source.type} ${source.name}`;
                record(run, user, op, { status: 200, cls: 'FAIL_OUTCOME', detail });
                continue;
            }
            addItem(area, { id: made.id, type: source.type, name: made.name, parent: copyId, sha: source.sha });
            if (source.type === 'folder') await adoptCopy(user, area, op, source.id, made.id);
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
            'moved',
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
        if (!failed) return;
        const names = new Map<string, string>();
        await Promise.all(
            ids
                .filter((id) => !failed.includes(id))
                .map(async (id) => {
                    const path = await tree(area).path({ pathId: id }).get();
                    if (path.data) names.set(id, path.data.name);
                }),
        );
        restore(area, ids, failed, names);
    }

    async function purgeSome(user: User, area: Area): Promise<void> {
        const roots = trashRoots(area).map((item) => item.id);
        if (roots.length === 0) return trashSome(user, area);
        const ids = user.tools.sample(roots, user.tools.subsetSize(roots.length, run.knobs.maxBulk));
        const op = spec(area, 'delete for good', ids.length);
        const failed = await settle(area, op, user, await tree(area).trash.delete.post({ ids }), ids, 'gone');
        if (failed) purge(area, ids, failed);
    }

    // A grantee whose share is certainly revoked tries what it may no longer do: download a file, find the share
    // among what is shared with it, or be told it may read or write there.
    async function probe(user: User, area: Area): Promise<void> {
        const files = certainLive(area).filter((item) => item.type === 'file');
        if (files.length > 0) {
            const op = spec(area, 'probe download');
            const id = user.tools.pick(files).id;
            const answer = await user.fetch(`/drive/${area.owner}/${area.mount}/file/${id}/download`);
            await judge(run, user, op, answer, accessOf(area, op, false));
        }
        const listed = spec(area, 'probe shared with me');
        const shared = await user.api.drive({ ownerId: user.id }).shared['with-me'].get();
        const lists = shared.data?.some((path) => path.id === area.root);
        if ((await judge(run, user, listed, shared)) === 'ok' && lists && accessOf(area, listed, false) === 'none') {
            const detail = `lists ${area.root} after its revoke`;
            record(run, user, listed, { status: shared.status, cls: 'LEAK', detail });
        }
        const asked = spec(area, 'probe permissions');
        const permissions = await tree(area).path({ pathId: area.root }).permissions.get();
        const may = permissions.data && (permissions.data.canRead || permissions.data.canWrite);
        if ((await judge(run, user, asked, permissions)) === 'ok' && may && accessOf(area, asked, false) === 'none') {
            const detail = `${area.root} permissions ${JSON.stringify(permissions.data)} after its revoke`;
            record(run, user, asked, { status: permissions.status, cls: 'LEAK', detail });
        }
    }

    // The owner's shares, each a direct child of its home root, which it never trashes, as a trash revokes it.
    const sharesOf = (user: User) => state.areas.filter((area) => area.kind === 'share' && area.owner === user.id);

    const rootOf = (area: Area): PathAt => ({ ownerId: area.owner, mountId: area.mount, pathId: area.root });

    async function changeShare(user: User): Promise<void> {
        const area = user.tools.pick(sharesOf(user));
        const grantee = userOf(area);
        const settled = () => settleGrant(run, user, spec(area, 'grant read'), rootOf(area), grantee, area.access);
        if (area.access.at(-1)?.level === 'unknown' && !(await settled())) return;
        const now = Date.now();
        const current = expectedAccess(area.access, { from: now, to: now }, run.windows);
        const level = user.tools.pick(SHARE_LEVELS.filter((l) => l !== current));
        const op = spec(area, `grant ${level}`);
        const change = await changeGrant(run, user, op, rootOf(area), grantee, area.access, level);
        if (change.level !== 'unknown') await checkMembers(user, area, change.to);
    }

    // The members and the access check the share dialog reads must agree with the level the grantee certainly has.
    async function checkMembers(owner: User, area: Area, changed: number): Promise<void> {
        const grantee = userOf(area);
        const path = tree(area, owner).path({ pathId: area.root });
        const op = spec(area, 'grant members');
        const members = await path['effective-members'].get();
        if ((await judge(run, owner, op, members)) !== 'ok' || members.data === null) return;
        const checked = await path['access-check'].post({ emails: [grantee.email] });
        if ((await judge(run, owner, op, checked)) !== 'ok' || checked.data === null) return;
        // The reads went out after the change's answer, in the same millisecond at worst.
        const level = expectedAccess(area.access, { from: changed + 1, to: Date.now() + 1 }, run.windows);
        if (level === 'race') return;
        const reads = checked.data.recipients[0]?.hasReadAccess;
        const problem =
            membersProblem(members.data, owner.id, grantee.id, level) ??
            (reads === (level !== 'none') ? null : `the access check says read ${reads}, believed ${level}`);
        if (problem) record(run, owner, op, { status: 200, cls: 'FAIL_OUTCOME', detail: problem });
    }

    // The owner moves a file out of a share into its own area, where no grant reaches it, so the grantee's next read of
    // it must be refused at once.
    async function moveOutOfShare(user: User): Promise<void> {
        const area = user.tools.pick(sharesOf(user));
        const own = state.areas.find((a) => a.kind === 'own' && a.user === user.i);
        const files = certainLive(area).filter((item) => item.type === 'file');
        if (!own || files.length === 0) return changeShare(user);
        const item = user.tools.pick(files);
        const from = item.parent;
        const target = user.tools.pick(folders(own));
        const op = spec(area, 'move out');
        moveOut(area, own, item.id, target);
        const answer = await tree(area, user).path.move.put({ ids: [item.id], targetParentId: target });
        const unsureIds = (ids: readonly string[]) => unsure(own, ids, 'moved');
        const failed = await settleBulk(
            run,
            user,
            op,
            answer,
            [item.id],
            unsureIds,
            (f) => f.message === BULK_CHANGE_FAILED,
        );
        if (failed === null) return;
        if (failed.length > 0) {
            if (!own.items[item.id].uncertain) moveOut(own, area, item.id, from);
            return;
        }
        const grantee = userOf(area);
        const read = spec(area, 'moved out read');
        await judge(run, grantee, read, await tree(area).path({ pathId: item.id }).get(), 'none');
    }

    // A neighbour's share takes uploads, listings and read-backs, judged by its grant, or probes once that is
    // certainly gone; the other ops stay in the user's own areas.
    const areaFor = (user: User, withShare: boolean): Area =>
        user.tools.pick(state.areas.filter((area) => area.user === user.i && (withShare || area.kind !== 'share')));
    const on =
        (act: (user: User, area: Area) => Promise<void>, withShare = false) =>
        (user: User) => {
            const area = areaFor(user, withShare);
            const now = Date.now();
            if (shareAccess(area, { from: now, to: now }, run.windows, false) === 'none') return probe(user, area);
            return act(user, area);
        };

    async function makeFolder(user: User, at: Pick<Area, 'owner' | 'mount'>, parent: string, name: string) {
        const folder = user.api.drive({ ownerId: at.owner })({ mountId: at.mount }).folder({ pathId: parent });
        return (await must(`mkdir ${name}`, folder.post({ folderName: name }))).id;
    }

    // The token in the folder's name too, so a final check run again on a kept stack adds one beside it.
    async function canary(user: User, at: Pick<Area, 'owner' | 'mount'>, parent: string, label: string) {
        const token = canaryToken(user);
        const folder = await makeFolder(user, at, parent, `${label} canary ${token}`);
        const text = `The soak's canary ${token}. No one but its owner may read it.`;
        const file = new File([text], `canary ${token}.txt`);
        const [row] = await must('canary upload', uploadFiles(user, at, folder, [file]));
        const base = `/drive/${at.owner}/${at.mount}`;
        state.canaries.push({
            token,
            owner: user.i,
            searchable: true,
            team: at.owner !== user.id,
            paths: [`${base}/path/${row.id}`, `${base}/file/${row.id}/download`, `${base}/folder/${folder}`],
        });
    }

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
        await must(
            'add the S3 team mount',
            admin.api
                .team({ ownerId: teamOwnerId(team.id) })
                .mount.post({ name: TEAM_MOUNT, storageType: 's3', maxSizeMB: 100_000, s3Config: run.stack.s3 }),
        );
        const onTeam = await teamDrive(run.users[0]);

        const fill = async (user: User, area: Area, parent: string, n: number) => {
            const files = randomFiles(user, area, n, 16_000, ['.bin']);
            const rows = await must(
                'seed upload',
                uploadFiles(
                    user,
                    area,
                    parent,
                    files.map((f) => f.file),
                ),
            );
            for (const [k, row] of rows.entries())
                addItem(area, { id: row.id, type: 'file', name: row.name, parent, sha: files[k].sha });
        };
        const teamAt = { owner: onTeam.ownerId, mount: onTeam.mountId };
        await Promise.all(
            run.users.map(async (user) => {
                const home = await ownRoot(user);
                const own = { owner: user.id, mount: DEFAULT_MOUNT_ID };
                const areas = [
                    newArea({
                        kind: 'own',
                        user: user.i,
                        ...own,
                        mountRoot: home,
                        root: await makeFolder(user, own, home, 'mix'),
                        s3: false,
                    }),
                    newArea({
                        kind: 'team',
                        user: user.i,
                        ...teamAt,
                        mountRoot: onTeam.rootId,
                        root: await makeFolder(user, teamAt, onTeam.rootId, `u${user.i}`),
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
                await canary(user, own, home, `u${user.i}`);
                for (const j of neighbours(user.i, run.users.length)) {
                    const folder = await makeFolder(user, own, home, `share-to-u${j}`);
                    const area = newArea({ kind: 'share', user: j, ...own, mountRoot: home, root: folder, s3: false });
                    const granted = startChange(area.access, 'rw');
                    await share(user, folder, run.users[j]);
                    endChange(granted, 'ok');
                    await fill(user, area, folder, 2);
                    state.areas.push(area);
                }
            }),
        );
        await canary(run.users[0], teamAt, onTeam.rootId, 'team');
        for (const area of state.areas.filter((a) => a.kind === 'share')) {
            await must(`u${area.user} lists its share`, tree(area).folder({ pathId: area.root }).get());
        }
        save();
        say(`drive seeded: team ${onTeam.teamId}, S3 mount ${onTeam.mountId}, ${state.areas.length} areas`);
    }

    // A share reads as its owner, as the grantee's access may be gone by now.
    async function finalArea(area: Area): Promise<Problem[]> {
        const reader = area.kind === 'share' ? ownerOf(area) : userOf(area);
        const problems: Problem[] = [];
        const where = `u${area.user} ${area.kind}`;
        const problem = (detail: string) => problems.push({ what: 'drive beliefs', detail: `${where}: ${detail}` });
        const items = Object.values(area.items);
        // An uncertain item may be anywhere, live or trashed, but only a delete for good may have taken it.
        for (const item of items.filter((i) => i.uncertain)) {
            problems.push({ what: UNCERTAIN, detail: `${where} ${item.type} ${item.id}` });
            if (item.mayBeGone || item.state === 'gone') continue;
            const answer = await tree(area, reader).path({ pathId: item.id }).get();
            if (!answer.data?.id)
                problem(`uncertain ${item.type} ${item.id} ${item.name} answers ${answer.status}, gone`);
        }
        const certain = items.filter((i) => !i.uncertain);
        const parents = new Set(certain.filter((i) => i.state === 'live').map((i) => i.parent));
        for (const parent of parents) {
            const answer = await tree(area, reader).folder({ pathId: parent }).get();
            if (answer.data === null) {
                problem(`listing ${parent} → ${answer.status} ${await said(answer)}`);
                continue;
            }
            const listed = new Map(answer.data.map((path) => [path.id, path]));
            for (const item of certain.filter((i) => i.state === 'live' && i.parent === parent)) {
                const path = listed.get(item.id);
                if (!path) problem(`${item.type} ${item.id} ${item.name} believed live under ${parent}, missing`);
                else if (path.name !== item.name) problem(`${item.id} is named ${path.name}, believed ${item.name}`);
                else if (item.sha !== undefined && path.hash !== null && path.hash !== item.sha)
                    problem(`${item.id} ${item.name} hashes ${path.hash}, uploaded ${item.sha}`);
            }
        }
        const roots = certain.filter((i) => i.state === 'trashed' && i.trashedFrom !== undefined);
        if (roots.length > 0) {
            const answer = await tree(area, reader).trash.get();
            const inTrash = new Set((answer.data ?? []).map((path) => path.id));
            for (const item of roots)
                if (!inTrash.has(item.id)) problem(`${item.id} ${item.name} believed in the trash, not there`);
        }
        for (const item of certain.filter(
            (i) => i.state === 'gone' || (i.state === 'trashed' && i.trashedFrom === undefined),
        )) {
            const answer = await tree(area, reader).path({ pathId: item.id }).get();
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
                    item.state !== 'gone' && !item.mayBeGone && item.sha !== undefined
                        ? [{ id: item.id, sha: item.sha }]
                        : [],
                );
        const onTeam = await teamDrive(run.users[0]);
        const input: CheckInput = {
            mode: 'rows',
            mounts: [
                ...run.users.map((user) => ({
                    label: `u${user.i}`,
                    dir: `${DATA_ROOT}/${mountPath('home', user.id, DEFAULT_MOUNT_ID)}`,
                    believed: believedOn(user.id),
                })),
                {
                    label: 'team',
                    dir: `${DATA_ROOT}/${mountPath('team', onTeam.teamId, onTeam.mountId)}`,
                    s3: run.stack.s3,
                    believed: believedOn(onTeam.ownerId),
                },
            ],
        };
        const reports: MountReport[] = JSON.parse(await inContainer(run.stack, DRIVE_CHECK, JSON.stringify(input)));
        for (const report of reports) {
            for (const p of report.problems) {
                const detail = `${report.label} ${p.kind} ×${p.n}: ${JSON.stringify(p.examples)}`;
                problems.push({ what: 'drive rows vs bytes', detail });
            }
        }
        return problems;
    }

    // Each share goes to none for good and gets a canary inside, which its grantee may no longer reach.
    async function revokeAll(): Promise<void> {
        for (const area of state.areas.filter((a) => a.kind === 'share')) {
            const owner = ownerOf(area);
            await revokeGrant(owner, rootOf(area), userOf(area), area.access);
            await canary(owner, area, area.root, `share-to-u${area.user}`);
        }
        save();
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
            { name: 'share', weight: 12, run: changeShare },
            { name: 'moveOut', weight: 5, run: moveOutOfShare },
        ],
        canaryTokens: () => state.canaries,
        final,
        revokeAll,
        save,
    };
}
