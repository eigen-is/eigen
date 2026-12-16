// Zips several Drive paths, such as a folder or a selection: serveZip streams the zip to the browser while it is made,
// and compressPaths writes it into the folder the paths are in. The route hands both the drive its caller may read.
// Every folder is listed and every file resolved through that drive right before it goes in, so nobody gets a file they
// can't open. What can't go in, such as an Eigen document, is named in a note at the end of the zip. Both end with the
// session that asked for them.

import type { DrivePath, EigenDocType } from '@workspace/lib/types/drive';
import { DRIVE_TYPE_FOLDER, exportFormatsFor, isDocumentType, stripEigenExtension } from '@workspace/lib/types/drive';
import { fitName } from '@workspace/lib/validation';
import { getMountRoom } from '../config/enforcement';
import { ApiError, eventLoopTurn, insufficientStorage, storageUnavailable } from '../core';
import type { ZipStreamEntry } from '../core/zip';
import { streamZip } from '../core/zip';
import { zipResponse } from '../core/zip-response';
import type { Mount } from '../mount';
import { readFreshest } from '../mount/temp-files';
import { openStorageFile } from '../storage';
import type { User } from '../user';
import { getSessionUser } from '../user';
import type { DriveLike } from './get-drive';
import type { LinkDrive } from './link-drive';
import { uniqueNames } from './naming';

type ReadDrive = DriveLike | LinkDrive;

// What goes in a zip, and how many of the ids asked for the caller may not read.
type Picked = { mount: Mount; picks: DrivePath[]; refused: number };

// A path with the name it has in the zip, its folders included.
type ZipItem = { path: DrivePath; name: string };

const NOTE_NAME = 'Not in this zip.txt';

// The longest path in the zip. A Mac can't unpack one past 1,024 bytes, and the writer keeps every path in memory.
const MAX_PATH_BYTES = 900;

// `gone` covers both a deleted path and one closed to the caller, so the note never says which.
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
    const { mount, picks, refused } = await resolvePicks(drive, mountId, ids);
    return zipResponse(
        await zipFileName(drive, mountId, picks),
        (onClosing) => drive.holdHome(onClosing),
        'The drive closed during a download',
        (signal) => zipEntries(drive, mount, picks, refused, sessionId, signal),
    );
}

// The zip lands beside the first pick, named as Finder names it.
export async function compressPaths(
    drive: DriveLike,
    mountId: string,
    ids: readonly string[],
    user: User,
    sessionId: string,
): Promise<DrivePath> {
    const abort = new AbortController();
    const release = drive.holdHome(() => abort.abort());
    try {
        const { mount, picks, refused } = await resolvePicks(drive, mountId, ids);
        const [{ name, parentId }] = picks;
        if (parentId === null) throw new ApiError(400, "A whole drive can't be compressed");
        const room = await getMountRoom(mount.ownerId, mountId);
        if (room <= 0) throw insufficientStorage();
        const zip = streamZip(zipEntries(drive, mount, picks, refused, sessionId, abort.signal));
        const zipName = picks.length === 1 ? fitName(name, '.zip') : 'Archive.zip';
        const bytes = withinRoom(zip, room);
        return await drive.createFileFromData(mountId, parentId, zipName, 'application/zip', bytes, user);
    } finally {
        release();
    }
}

// The size of a zip is known only once it is written.
async function* withinRoom(chunks: AsyncGenerator<Uint8Array>, room: number): AsyncGenerator<Uint8Array> {
    let size = 0;
    for await (const chunk of chunks) {
        size += chunk.length;
        if (size > room) throw insufficientStorage();
        yield chunk;
    }
}

async function resolvePicks(drive: ReadDrive, mountId: string, ids: readonly string[]): Promise<Picked> {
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
    return { mount, picks, refused: refusals.length };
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
            throw new ApiError(401, 'The session ended before the zip was done');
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
            const file = await unlessRefused(openFile(drive, mount, path.id, name, signal));
            if (!file) {
                note.push(`${name}: ${LEFT_OUT.gone}`);
            } else if (file === 'lost') {
                lost++;
                note.push(`${name}: ${LEFT_OUT.lost}`);
            } else {
                if (file.data) read++;
                yield file;
            }
        }
    }
    // A disk that is not mounted looks like a drive whose every file is missing.
    if (lost > 0 && read === 0) throw storageUnavailable(new Error(`mount ${mount.id}: no file could be read`));
    if (refused > 0) note.push(`${refused === 1 ? '1 item' : `${refused} items`} you can't open.`);
    if (note.length === 0) return;
    const data = new TextEncoder().encode(`Not in this zip:\n\n${note.join('\n')}\n`);
    yield { name: NOTE_NAME, modified: new Date(), data };
}

// The picks at the top of the zip. Two can have one name, as a search finds items of many folders.
function topItems(picks: readonly DrivePath[]): ZipItem[] {
    const nameOf = uniqueNames();
    nameOf(NOTE_NAME);
    // A document takes no name in the zip.
    return picks.map((path) => ({ path, name: isDocumentType(path.type) ? path.name : nameOf(path.name) }));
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
): Promise<ZipStreamEntry | 'lost'> {
    return mount.withTreeShared(async () => {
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
    });
}
