// Answers a download of several Drive paths, such as a folder or a selection, as one zip that is streamed while it is
// made. The route hands serveZip the drive its caller may read. Every folder is listed and every file resolved through
// that drive right before it goes in, so nobody gets a file they can't open, and the mount only gives the bytes of a
// file the drive answered. What can't go in, such as an Eigen document, is named in a note at the end of the zip. The
// download ends with the session that asked for it.

import type { DrivePath, EigenDocType } from '@workspace/lib/types/drive';
import { DRIVE_TYPE_FOLDER, exportFormatsFor, isDocumentType, stripEigenExtension } from '@workspace/lib/types/drive';
import { ApiError, eventLoopTurn, storageUnavailable, streamBody } from '../core';
import { contentDisposition, servedFileHeaders } from '../core/http';
import type { ZipStreamEntry } from '../core/zip';
import { streamZip } from '../core/zip';
import type { Mount } from '../mount';
import { foldName } from '../mount/names';
import { readFreshest } from '../mount/temp-files';
import { openStorageFile } from '../storage';
import { getSessionUser } from '../user';
import type { DriveLike } from './get-drive';
import type { LinkDrive } from './link-drive';
import { getUniqueFileName } from './naming';

type ReadDrive = DriveLike | LinkDrive;

// A path with the name it has in the zip, its folders included.
type ZipItem = { path: DrivePath; name: string };

const ZIP_TYPE = 'application/zip';
const NOTE_NAME = 'Not in this download.txt';

// The longest path in the zip. A Mac can't unpack one past 1,024 bytes, and the writer keeps every path in memory.
const MAX_PATH_BYTES = 900;

// One line for a path that is gone and one closed to the caller, so the note never says which.
const LEFT_OUT = {
    gone: 'removed or no longer shared with you.',
    lost: 'its contents are missing on the server.',
};

// A visitor has no session, so theirs is null.
export async function serveZip(
    drive: ReadDrive,
    mountId: string,
    ids: readonly string[],
    sessionId: string | null,
): Promise<Response> {
    const found: { mount: Mount; path: DrivePath }[] = [];
    const refusals: ApiError[] = [];
    for (const id of new Set(ids)) {
        try {
            found.push(await drive.resolveFile(mountId, id));
        } catch (error) {
            if (!isRefusal(error)) throw error;
            refusals.push(error);
        }
        await eventLoopTurn();
    }
    if (found.length === 0) throw refusals[0];
    const [{ mount }] = found;
    const picks = await withoutNested(
        drive,
        mountId,
        found.map(({ path }) => path),
    );
    const headers = {
        'Content-Type': ZIP_TYPE,
        'Content-Disposition': contentDisposition('attachment', await zipFileName(drive, mountId, picks)),
        'Cache-Control': 'private, no-store',
        ...servedFileHeaders(ZIP_TYPE, 'attachment'),
    };

    const abort = new AbortController();
    const release = await drive.holdHome(() => abort.abort(new ApiError(503, 'The drive closed during a download')));
    // At once, as the generator's `finally` waits for whatever the walk is busy with.
    abort.signal.addEventListener('abort', release, { once: true });
    async function* chunks() {
        try {
            yield* streamZip(zipEntries(drive, mount, picks, refusals.length, sessionId, abort.signal));
        } finally {
            release();
        }
    }
    return new Response(streamBody(chunks(), abort), { headers });
}

function isRefusal(error: unknown): error is ApiError {
    return error instanceof ApiError && (error.status === 403 || error.status === 404);
}

function unlessRefused<T>(read: Promise<T>): Promise<T | null> {
    return read.catch((error: unknown) => {
        if (isRefusal(error)) return null;
        throw error;
    });
}

// A picked folder brings everything below it but the inside of a document, so a pick in there would go in twice.
async function withoutNested(drive: ReadDrive, mountId: string, picks: DrivePath[]): Promise<DrivePath[]> {
    const picked = new Set(picks.map((path) => path.id));
    const covered = new Map<string | null, boolean>();
    for (const { id, parentId } of picks) {
        if (covered.has(parentId)) continue;
        const crumbs = await unlessRefused(drive.breadCrumb(mountId, id));
        await eventLoopTurn();
        // A drive can answer a path that is gone with no crumbs.
        if (!crumbs?.length) continue;
        const nearest = crumbs
            .slice(0, -1)
            .findLast((crumb) => picked.has(crumb.id) || crumb.type !== DRIVE_TYPE_FOLDER);
        covered.set(parentId, nearest?.type === DRIVE_TYPE_FOLDER);
    }
    return picks.filter((path) => !covered.get(path.parentId));
}

// Named after the one picked folder or the folder the picks share, whose name only someone who may open it gets.
async function zipFileName(drive: ReadDrive, mountId: string, picks: readonly DrivePath[]): Promise<string> {
    const [first] = picks;
    if (picks.length === 1 && first.type === DRIVE_TYPE_FOLDER) return `${first.name}.zip`;
    const { parentId } = first;
    const shared = parentId !== null && picks.every((path) => path.parentId === parentId);
    const parent = shared ? await unlessRefused(drive.getPath(mountId, parentId)) : null;
    return `${parent?.name ?? 'Download'}.zip`;
}

// Depth first, one listing and one file at a time, so a slow browser slows the reads. A path that is gone or closed by
// the time the walk gets there goes in the note, while a storage failure ends the zip with an error.
async function* zipEntries(
    drive: ReadDrive,
    mount: Mount,
    picks: readonly DrivePath[],
    refused: number,
    sessionId: string | null,
    signal: AbortSignal,
): AsyncGenerator<ZipStreamEntry> {
    const note: string[] = [];
    let read = 0;
    let lost = 0;
    const rest = topItems(picks).reverse();
    for (let item = rest.pop(); item; item = rest.pop()) {
        const { path, name } = item;
        await eventLoopTurn();
        if (sessionId !== null && !(await getSessionUser(sessionId))) {
            throw new ApiError(401, 'The session ended during a download');
        }
        if (Buffer.byteLength(name) > MAX_PATH_BYTES) {
            const below = path.type === DRIVE_TYPE_FOLDER ? ', and so is everything in it' : '';
            note.push(`${name}: its path is too long for a zip${below}.`);
        } else if (isDocumentType(path.type)) {
            note.push(documentLine(name, path.type));
        } else if (path.type === DRIVE_TYPE_FOLDER) {
            const children = await unlessRefused(drive.getFolderContents(mount.id, path.id));
            if (!children) {
                note.push(`${name}: ${LEFT_OUT.gone}`);
                continue;
            }
            yield { name: `${name}/`, modified: path.updatedAt };
            for (const child of children.reverse()) rest.push({ path: child, name: `${name}/${child.name}` });
        } else {
            const file = await openFile(drive, mount, path.id, name, signal);
            if (typeof file !== 'string') {
                if (file.data) read++;
                yield file;
                continue;
            }
            if (file === 'lost') lost++;
            note.push(`${name}: ${LEFT_OUT[file]}`);
        }
    }
    // A disk that is not mounted looks like a drive whose every file is missing.
    if (lost > 0 && read === 0) throw storageUnavailable(new Error(`mount ${mount.id}: no file could be read`));
    if (refused > 0) note.push(`${refused === 1 ? '1 item' : `${refused} items`} you can't open.`);
    if (note.length === 0) return;
    const data = new TextEncoder().encode(`Not in this download:\n\n${note.join('\n')}\n`);
    yield { name: NOTE_NAME, modified: new Date(), data };
}

// The picks at the top of the zip. Two can have one name, as a search finds items of many folders, so the second is
// numbered. The name given last is kept per name, so thousands of one name don't each count from the start.
function topItems(picks: readonly DrivePath[]): ZipItem[] {
    const given = new Map([[foldName(NOTE_NAME), NOTE_NAME]]);
    return picks.map((path) => {
        // A document takes no name in the zip.
        if (isDocumentType(path.type)) return { path, name: path.name };
        const folded = foldName(path.name);
        const last = given.get(folded);
        const name = last === undefined ? path.name : getUniqueFileName(last, (free) => given.has(foldName(free)));
        given.set(folded, name).set(foldName(name), name);
        return { path, name };
    });
}

// What becomes of an Eigen document, board or chat: a line in the note.
function documentLine(name: string, type: EigenDocType): string {
    const reason =
        exportFormatsFor(type).length > 0
            ? 'an Eigen document. Open it and use Download to save it as a file.'
            : "this can't be downloaded.";
    return `${stripEigenExtension(name)}: ${reason}`;
}

// The tree lock covers the open alone, as on `local` a rename of a folder above would make the file look gone.
function openFile(
    drive: ReadDrive,
    mount: Mount,
    id: string,
    name: string,
    signal: AbortSignal,
): Promise<ZipStreamEntry | keyof typeof LEFT_OUT> {
    return mount.withTreeShared(async () => {
        try {
            // Through the drive again, as the listing can be a while ago and the access can have ended since.
            const { size, updatedAt: modified } = (await drive.resolveFile(mount.id, id)).path;
            const storageKey = await mount.getStorageKey(id);
            try {
                const data = await readFreshest(mount, storageKey, (file) => openStorageFile(file, { signal }));
                return { name, modified, size, data };
            } catch (error) {
                if (!(error instanceof ApiError) || error.status !== 410) throw error;
                // Off `local` a delete for good can take the row and its object during the open.
                await mount.getActivePath(id);
                return size === 0 ? { name, modified } : 'lost';
            }
        } catch (error) {
            if (isRefusal(error)) return 'gone';
            throw error;
        }
    });
}
