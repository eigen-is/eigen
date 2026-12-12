// The heavy run's extra load, on with HEAVY=1. Its seed gives the heavy file user a deep tree of folders through mkdir,
// tens of thousands of small files through multipart batches and a few big ones near the upload limit, and its final
// check finds each with its name and hash; Mail fills the heavy mail user's INBOX over IMAP. While the users work,
// backups() runs a server backup, then a backup and a verify of each heavy user's home, polled to their end. The seed's
// and the backups' times go into the op log, which the summary reports.

import type { BackupJob } from '@workspace/lib/types/backup';
import { DEFAULT_MOUNT_ID } from '@workspace/lib/types/mount';
import type { Answer } from './client';
import { must, said } from './client';
import type { Upload } from './drive';
import { uploadFiles } from './drive';
import type { Domain, OpSpec, Problem, Run, User } from './lib';
import { inChaos, ownRoot, persisted, poll, record, say, sha256 } from './lib';

const HEAVY_FILES_USER = 0;
export const HEAVY_MAIL_USER = 1;
const HEAVY_FILES = 30_000;
const HEAVY_DEPTH = 8;
const HEAVY_BIG = 3;
// Under the API's upload cap, UPLOAD_CAP_MAX_MB.
const HEAVY_BIG_MB = 500;

// A level stops branching once it holds this many folders, so the depth alone never makes the tree explode.
const WIDEST_LEVEL = 64;
const UPLOAD_BATCH = 100;
const PARALLEL_UPLOADS = 4;
const POLL_MS = 5000;
// A job still running after this long has hung, and the run must still end with a verdict.
const BACKUP_MAX_MIN = 60;

// `parent` indexes the plan, and a parent always comes before its children; -1 is the user's drive root.
type PlannedFolder = { name: string; parent: number; files: number };

// A tree `depth` levels below its root folder, two children to a folder until a level is wide enough, with the
// files spread evenly over every folder.
export function treePlan(files: number, depth: number): PlannedFolder[] {
    const plan: PlannedFolder[] = [{ name: 'heavy', parent: -1, files: 0 }];
    let level = [0];
    for (let d = 1; d <= depth; d++) {
        const next: number[] = [];
        for (const parent of level) {
            for (let k = 0; k < (level.length < WIDEST_LEVEL ? 2 : 1); k++) {
                next.push(plan.length);
                plan.push({ name: `h${d}-${next.length}`, parent, files: 0 });
            }
        }
        level = next;
    }
    for (let f = 0; f < files; f++) plan[f % plan.length].files++;
    return plan;
}

type HeavyFile = { name: string; parent: string; sha: string };

export function makeHeavy(run: Run): Domain {
    const { state, save } = persisted<{ files: Record<string, HeavyFile> }>(run, 'heavy', () => ({ files: {} }));
    const user = run.users[HEAVY_FILES_USER];
    const drive = user.api.drive({ ownerId: user.id })({ mountId: DEFAULT_MOUNT_ID });
    let counter = 0;
    const timed = (op: string, from: number, n: number) =>
        record(run, user, { domain: 'heavy', op, from, n }, { status: 200, cls: 'ok' });

    async function upload(parent: string, files: readonly Upload[]): Promise<void> {
        const rows = await must(
            'heavy upload',
            uploadFiles(
                user,
                { owner: user.id, mount: DEFAULT_MOUNT_ID },
                parent,
                files.map((f) => f.file),
            ),
        );
        for (const [k, row] of rows.entries()) state.files[row.id] = { name: row.name, parent, sha: files[k].sha };
    }

    function small(): Upload {
        const bytes = user.tools.bytes(user.tools.int(1000, 16_000));
        return { file: new File([bytes], `f${++counter}.bin`), sha: sha256(bytes) };
    }

    // One random megabyte repeated behind a random head, so the file is unique without a big file's worth of random.
    function big(): Upload {
        const block = user.tools.bytes(2 ** 20);
        const parts = [user.tools.bytes(64), ...Array.from({ length: HEAVY_BIG_MB }, () => block)];
        const hasher = new Bun.CryptoHasher('sha256');
        for (const part of parts) hasher.update(part);
        return { file: new File(parts, `big${++counter}.bin`), sha: hasher.digest('hex') };
    }

    async function seed(): Promise<void> {
        let from = Date.now();
        const plan = treePlan(HEAVY_FILES, HEAVY_DEPTH);
        const ids: string[] = [];
        for (const folder of plan) {
            const parent = folder.parent < 0 ? await ownRoot(user) : ids[folder.parent];
            const made = await must(
                `heavy mkdir ${folder.name}`,
                drive.folder({ pathId: parent }).post({ folderName: folder.name }),
            );
            ids.push(made.id);
        }
        timed('seed tree', from, plan.length);
        from = Date.now();
        const batches = plan.flatMap((folder, k) =>
            Array.from({ length: Math.ceil(folder.files / UPLOAD_BATCH) }, (_, b) => ({
                parent: ids[k],
                n: Math.min(UPLOAD_BATCH, folder.files - b * UPLOAD_BATCH),
            })),
        );
        for (let b = 0; b < batches.length; b += PARALLEL_UPLOADS) {
            await Promise.all(
                batches
                    .slice(b, b + PARALLEL_UPLOADS)
                    .map(({ parent, n }) => upload(parent, Array.from({ length: n }, small))),
            );
        }
        timed('seed files', from, HEAVY_FILES);
        from = Date.now();
        for (let k = 0; k < HEAVY_BIG; k++) await upload(ids[0], [big()]);
        timed('seed big files', from, HEAVY_BIG);
        save();
        say(`heavy drive seeded: ${plan.length} folders, ${Object.keys(state.files).length} files for u${user.i}`);
    }

    async function final(): Promise<Problem[]> {
        const problems: Problem[] = [];
        const problem = (detail: string) => problems.push({ what: 'heavy files', detail: `u${user.i} ${detail}` });
        for (const [parent, files] of Map.groupBy(Object.entries(state.files), ([, file]) => file.parent)) {
            const answer = await drive.folder({ pathId: parent }).get();
            if (answer.data === null) {
                problem(`listing ${parent} → ${answer.status} ${await said(answer)}`);
                continue;
            }
            const listed = new Map(answer.data.map((path) => [path.id, path]));
            for (const [id, file] of files) {
                const path = listed.get(id);
                if (!path) problem(`${id} ${file.name} believed under ${parent}, missing`);
                else if (path.name !== file.name || path.hash !== file.sha)
                    problem(`${id} is ${path.name} ${path.hash}, uploaded ${file.name} ${file.sha}`);
            }
        }
        return problems;
    }

    return { name: 'heavy', weight: 0, seed, ops: [], canaryTokens: () => [], final, save };
}

// A server backup, then a backup and a verify of each heavy user's home: one at a time, as a home's job meets a 409
// while the server backup holds its slot.
export async function backups(run: Run): Promise<void> {
    const admin = run.admin.api.admin;
    await backup(run, run.users[HEAVY_FILES_USER], 'server backup', () =>
        admin['server-backup'].post({ level: 'full' }),
    );
    for (const user of [run.users[HEAVY_FILES_USER], run.users[HEAVY_MAIL_USER]]) {
        const artifact = await backup(run, user, 'home backup', () => admin.backup.home({ ownerId: user.id }).post());
        if (artifact) await backup(run, user, 'verify', () => admin.backup.artifacts({ name: artifact }).verify.post());
    }
}

// Starts a job and polls it to its end. One that fails, doesn't verify, is lost or ends done with warnings, its own or
// its archive's, is a FAIL_BACKUP, unless a restart or a kill fell inside it; so is one that never ends.
async function backup(
    run: Run,
    user: User,
    name: string,
    start: () => Promise<Answer<{ jobId: string }>>,
): Promise<string | undefined> {
    const op: OpSpec = { domain: 'heavy', op: name, from: Date.now() };
    const started = await start();
    let answer: Answer<BackupJob> = { ...started, data: null };
    if (started.data !== null) {
        const jobs = run.admin.api.admin.backup.jobs({ id: started.data.jobId });
        const until = Date.now() + BACKUP_MAX_MIN * 60_000;
        answer = await poll(
            until,
            POLL_MS,
            () => jobs.get(),
            (a) => a.data?.state !== 'running',
        );
    }
    const job = answer.data;
    if (job?.state === 'running') {
        const detail = `still running after ${BACKUP_MAX_MIN} min`;
        record(run, user, op, { status: answer.status, cls: 'FAIL_BACKUP', detail });
        return undefined;
    }
    if (job?.state === 'done') {
        const warnings = [...(job.warnings ?? []), ...(await archiveWarnings(run, job))];
        const detail = warnings.join('; ').slice(0, 300);
        record(run, user, op, {
            status: answer.status,
            cls: detail ? 'FAIL_BACKUP' : 'ok',
            detail: detail || undefined,
        });
        return job.artifact;
    }
    const cls = inChaos({ from: op.from, to: Date.now(), s3: false }, run.windows) ? 'chaos' : 'FAIL_BACKUP';
    record(run, user, op, { status: answer.status, cls, detail: job?.error ?? (await said(answer)) });
    return undefined;
}

// What a home backup's archive lacks of the home, from the warnings its manifest carries.
async function archiveWarnings(run: Run, job: BackupJob): Promise<string[]> {
    if (job.kind !== 'backup') return [];
    const listed = await run.admin.api.admin.backup.artifacts.get({ query: { ownerId: job.ownerId } });
    if (listed.data === null) return [`the artifacts list → ${listed.status} ${await said(listed)}`];
    return listed.data.artifacts.find((artifact) => artifact.name === job.artifact)?.manifest?.warnings ?? [];
}
