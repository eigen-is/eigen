// The soak's Drive domain. Its seed gives each user an area on its own drive, one on a team's S3 drive on MinIO and a
// share with each ring neighbour; its ops upload, list, read back, rename, copy, move, trash, restore and delete for
// good, and keep beliefs of each item's place, name and hash. An owner also changes a share's level or moves a file out
// of it, and the grantee's ops there are judged by the grant's log. The final check compares the beliefs with the API,
// then the rows with the bytes inside eigen-api; then each share is revoked and gets a canary for the sweep.

import { BULK_CHANGE_FAILED } from '@workspace/lib/constants/bulk';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type { DriveACL } from '@workspace/lib/types/drive-access';
import { DEFAULT_MOUNT_ID } from '@workspace/lib/types/mount';
import { teamOwnerId } from '@workspace/lib/types/owner';
import type { ShareLevel } from './access';
import { changeGrant, expectedAccess, levelIn, setGrant, settleGrant } from './access';
import type { Answer, Client } from './client';
import { authPost, must, said } from './client';
import type { Area } from './drive-beliefs';
import {
    addItem,
    below,
    certainLive,
    copiesIn,
    mayMove,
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
    shareAccess,
    trash,
    unsure,
} from './drive-beliefs';
import type { CheckInput, MountReport } from './drive-check';
import type { CanaryToken, Domain, OpSpec, PathAt, Problem, Run, User } from './lib';
import {
    canaryToken,
    inContainer,
    judge,
    neighbours,
    ownRoot,
    persisted,
    record,
    say,
    settleBulk,
    sha256,
    TEAM_MOUNT,
    teamDrive,
    UNCERTAIN,
} from './lib';
import { DATA_ROOT, DRIVE_CHECK, mountPath } from './queues';

const EXTENSIONS = ['.bin', '.txt', '.md', ''];
const SHARE_LEVELS: readonly (ShareLevel | 'none')[] = ['rw', 'r', 'none'];
// The drive check copies metadata.db and then its WAL while the API may write, so one copy may be torn; a real problem
// shows in every try.
const ROWS_CHECK_TRIES = 3;
const ROWS_CHECK_GAP_MS = 3000;

type DriveState = { counter: number; areas: Area[]; canaries: CanaryToken[] };
export type Upload = { file: File; sha: string };

// A multipart upload into one folder, as the drive's upload button sends it.
export function uploadFiles(user: Client, at: Pick<Area, 'owner' | 'mount'>, parent: string, files: readonly File[]) {
    const folder = user.api.drive({ ownerId: at.owner })({ mountId: at.mount }).file({ pathId: parent });
    return folder.post({ file: files });
}

export function makeDrive(run: Run): Domain {
    const { state, save } = persisted<DriveState>(run, 'drive', () => ({ counter: 0, areas: [], canaries: [] }));
    const next = () => ++state.counter;
    const userOf = (area: Area): User => run.users[area.user];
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
        answer: Answer<BulkResult>,
        ids: readonly string[],
        unsureOf = (unsureIds: readonly string[]) => unsure(area, unsureIds),
    ) => settleBulk(run, user, op, answer, ids, unsureOf, (f) => f.message === BULK_CHANGE_FAILED);

    // Reads where each item an unclear move left between two folders sits, which nothing but this user's loop can
    // have changed since; one that stayed in a share goes back to it. False when a read got no clear answer.
    async function settleMoves(user: User, area: Area, report: (detail: string, status: number) => void) {
        const pending = Object.values(area.items).filter((item) => item.orUnder !== undefined);
        const answered = await Promise.all(
            pending.map(async (item) => {
                const op = spec(area, 'settle move');
                const answer = await tree(area, user).path({ pathId: item.id }).get();
                if (answer.status !== 404 && ((await judge(run, user, op, answer)) !== 'ok' || answer.data === null))
                    return false;
                const problem = settleMove(area, item.id, answer.data ?? undefined);
                if (problem) report(problem, answer.status);
                const share = sharesOf(user).find((s) => s.root === item.parent || item.parent in s.items);
                if (share) moveOut(area, share, item.id, item.parent);
                return true;
            }),
        );
        return answered.every(Boolean);
    }

    // Before an op in an area; an op whose area holds a move no read settled waits for the next turn.
    const settledBefore = (user: User, area: Area) =>
        settleMoves(user, area, (detail, status) =>
            record(run, user, spec(area, 'settle move'), { status, cls: 'FAIL_OUTCOME', detail }),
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
        const answer = await tree(area).path.move.put({ ids, targetParentId: target });
        const failed = await settle(area, op, user, answer, ids, (unclear) => mayMove(area, unclear, target));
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
        restore(area, ids, failed);
        // The mount may give a restored item a free name, such as `x (2).md`, so each is read back.
        await Promise.all(
            ids
                .filter((id) => !failed.includes(id))
                .map(async (id) => {
                    const path = await tree(area).path({ pathId: id }).get();
                    if (path.data === null) return mayMove(area, [id], area.items[id].orUnder ?? area.mountRoot);
                    const problem = settleMove(area, id, path.data);
                    if (problem) record(run, user, op, { status: path.status, cls: 'FAIL_OUTCOME', detail: problem });
                }),
        );
    }

    async function purgeSome(user: User, area: Area): Promise<void> {
        const roots = trashRoots(area).map((item) => item.id);
        if (roots.length === 0) return trashSome(user, area);
        const ids = user.tools.sample(roots, user.tools.subsetSize(roots.length, run.knobs.maxBulk));
        const op = spec(area, 'delete for good', ids.length);
        const answer = await tree(area).trash.delete.post({ ids });
        const failed = await settle(area, op, user, answer, ids, (unclear) => unsure(area, unclear, 'gone'));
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
    const sharesOf = (user: User) => state.areas.filter((area) => area.kind === 'share' && area.by === user.i);

    const rootOf = (area: Area): PathAt => ({ ownerId: area.owner, mountId: area.mount, pathId: area.root });

    async function changeShare(user: User): Promise<void> {
        const area = user.tools.pick(sharesOf(user));
        const grantee = userOf(area);
        const levelOf = (acl: readonly DriveACL[] | null) => levelIn(acl, grantee.id);
        if (!(await settleGrant(run, user, spec(area, 'grant read'), rootOf(area), area.access, levelOf))) return;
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
        if (!(await settledBefore(user, own))) return;
        const item = user.tools.pick(files);
        const from = item.parent;
        const target = user.tools.pick(folders(own));
        const op = spec(area, 'move out');
        moveOut(area, own, item.id, target);
        const answer = await tree(area, user).path.move.put({ ids: [item.id], targetParentId: target });
        const failed = await settle(own, op, user, answer, [item.id], (unclear) => mayMove(own, unclear, from));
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
        async (user: User) => {
            const area = areaFor(user, withShare);
            if (!(await settledBefore(user, area))) return;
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
                        by: user.i,
                        ...own,
                        mountRoot: home,
                        root: await makeFolder(user, own, home, 'mix'),
                        s3: false,
                    }),
                    newArea({
                        kind: 'team',
                        user: user.i,
                        by: user.i,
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
                    const area = newArea({
                        kind: 'share',
                        user: j,
                        by: user.i,
                        ...own,
                        mountRoot: home,
                        root: folder,
                        s3: false,
                    });
                    await setGrant(user, rootOf(area), run.users[j], area.access, 'rw');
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
        const reader = run.users[area.by];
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
            if (item.state === 'gone' && answer.status !== 404 && answer.status !== 403)
                problem(`${item.id} ${item.name} believed deleted for good, answers ${answer.status}`);
            if (item.state === 'trashed' && !path?.trashedAt)
                problem(
                    `${item.id} ${item.name} believed trashed with its folder, answers ${answer.status} ${path?.trashedAt ?? 'live'}`,
                );
        }
        return problems;
    }

    // Every move is settled first, as one may hand an item back to a share another area's check reads.
    async function final(): Promise<Problem[]> {
        const problems: Problem[] = [];
        await Promise.all(
            state.areas.map(async (area) => {
                const problem = (detail: string) =>
                    problems.push({ what: 'drive beliefs', detail: `u${area.user} ${area.kind}: ${detail}` });
                if (!(await settleMoves(run.users[area.by], area, problem)))
                    problem('a read of an unclear move failed');
            }),
        );
        problems.push(...(await Promise.all(state.areas.map(finalArea))).flat());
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
        for (const report of await checkRows(input)) {
            for (const p of report.problems) {
                const detail = `${report.label} ${p.kind} ×${p.n}: ${JSON.stringify(p.examples)}`;
                problems.push({ what: 'drive rows vs bytes', detail });
            }
        }
        return problems;
    }

    async function checkRows(input: CheckInput, triesLeft = ROWS_CHECK_TRIES - 1): Promise<MountReport[]> {
        try {
            const reports: MountReport[] = JSON.parse(await inContainer(run.stack, DRIVE_CHECK, JSON.stringify(input)));
            if (triesLeft === 0 || reports.every((report) => report.problems.length === 0)) return reports;
        } catch (e) {
            if (triesLeft === 0) throw e;
        }
        await Bun.sleep(ROWS_CHECK_GAP_MS);
        return checkRows(input, triesLeft - 1);
    }

    // Each share goes to none for good and gets a canary inside, which its grantee may no longer reach.
    async function revokeAll(): Promise<void> {
        for (const area of state.areas.filter((a) => a.kind === 'share')) {
            const owner = run.users[area.by];
            await setGrant(owner, rootOf(area), userOf(area), area.access, 'none');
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
