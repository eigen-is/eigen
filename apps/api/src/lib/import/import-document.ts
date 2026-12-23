// Import into an open document and Convert to a new one, for xlsx, docx and pptx files: the main thread's half, which
// admits the job, hands the bytes to the transform process, then writes the pictures and commits what came back.
// Parsing, guards, recalc and serialization run in the transform process, so an import whose transform fails creates
// and changes nothing. Drive's import and convert routes, for example, call it.

import { batchLog, readSheetsSnapshotJson, writeBookSnapshot } from '@workspace/lib/sheets';
import type { DrivePath } from '@workspace/lib/types/drive';
import {
    DRIVE_MIME_DOC,
    DRIVE_MIME_SHEETS,
    DRIVE_MIME_SLIDES,
    EIGEN_DOC_TYPE_INFO,
    isCollabType,
} from '@workspace/lib/types/drive';
import type { ConvertResult, ConvertTarget, DocumentImportOptions } from '@workspace/lib/types/drive-convert';
import { CONVERT_SOURCES, isConvertSource } from '@workspace/lib/types/drive-convert';
import { readSlidePage } from '@workspace/lib/vector';
import type * as Y from 'yjs';
import { enforceMountQuota } from '../config/enforcement';
import { getPublicOrigin } from '../config/server-config';
import { getMaxUploadSize } from '../config/server-settings';
import { ApiError, payloadTooLarge } from '../core/errors';
import { MAX_DECOMPRESSED_BYTES } from '../core/zip';
import { commitEigendocImport } from '../document/doc';
import { resetSheetsCompactionFailures } from '../document/sheets-compaction';
import { insertSlidesIntoYjs, readSlidesUpdate, replaceSlidesInYjs } from '../document/slides';
import { lossSummary } from '../document/transform/losses';
import type {
    DocImportJob,
    DocImportResult,
    ImportTransformJob,
    SheetsImportJob,
    SlidesImportJob,
    SlidesImportTransformResult,
    TransformMedia,
    TransformWarning,
} from '../document/transform/protocol';
import { toTransferableBuffer } from '../document/transform/protocol';
import type { SheetsImportSnapshot, SheetsInsertBatch } from '../document/transform/run-transform';
import {
    runImportToDocumentUpdate,
    runImportToSlidesUpdate,
    runImportToSnapshotJson,
    runInsertToSheetsBatch,
} from '../document/transform/run-transform';
import type { TransformPriority } from '../document/transform/runner';
import { documentTransformRunner } from '../document/transform/runner';
import type { DriveLike } from '../drive/get-drive';
import type { Mount } from '../mount';
import { CONTAINER_MEDIA_FOLDER } from '../mount/container-dbs';
import type { User } from '../user';
import { IMPORT_MESSAGES, PRESENTATION_EMPTY } from './messages';

// Answers the new document and the summary of what the file held that did not come over, for the dialog before it opens.
// No signal parameter by design: a conversion detaches from the request, so a page reload can't kill a minute of
// transform progress.
export async function convertToDocument(
    drive: DriveLike,
    mount: Mount,
    sourcePath: DrivePath,
    targetType: ConvertTarget,
    user: User,
    maxBytes: number,
): Promise<ConvertResult> {
    const { parentId } = sourcePath;
    if (!parentId) throw new ApiError(400, 'Cannot convert a root file');

    const { format, type } = CONVERT_SOURCES[targetType];
    if (!isConvertSource(sourcePath.name, targetType)) {
        throw new ApiError(400, `Only .${format} files can be converted to ${EIGEN_DOC_TYPE_INFO[type].labelPlural}`);
    }
    // The create checks write too, but only after the transform: a reader would pay for one to get a 403. The new
    // document lands in the folder, so the folder's access decides the lane too.
    const { canWrite, priority } = await drive.readerAccess(sourcePath.mountId, parentId, user);
    if (!canWrite) throw new ApiError(403, 'No write permission');
    // Buffering the source, possibly an S3 GET, is the costliest preparation here, so a job the runner won't admit
    // is refused before it.
    documentTransformRunner.assertAdmissible(priority);
    assertWithinByteCap(sourcePath.size, format);
    // The upload limit may have been higher when the file was stored, so it applies here too.
    if (sourcePath.size > maxBytes) throw payloadTooLarge();

    // The row's size is only a claim, so the read stops one byte past the lower cap and refuses what passes it, without
    // the rest ever being buffered.
    const bytes = await mount.readBytes(sourcePath.id, Math.min(maxBytes, MAX_DECOMPRESSED_BYTES) + 1);
    if (!bytes) throw new ApiError(404, 'File not found');
    if (bytes.byteLength > maxBytes) throw payloadTooLarge();
    assertWithinByteCap(bytes.byteLength, format);
    const buffer = Buffer.from(bytes);
    const name = sourcePath.name.slice(0, -`.${format}`.length);

    if (targetType === 'eigensheets') {
        const { snapshotJson, images, warnings } = await importXlsxSnapshot(buffer, undefined, priority);
        // Refused before the create, so a file whose pictures can't fit makes no document. saveImportedImages charges
        // again.
        await enforceMountQuota(sourcePath.ownerId, sourcePath.mountId, imagesSize(images));
        const newPath = await drive.create(sourcePath.mountId, parentId, name, type, user);
        await fillNewDocument(drive, newPath, user, images, (doc) => writeImportedBook(doc, snapshotJson, undefined));
        return { path: newPath, summary: lossSummary(warnings, 'import') };
    }

    if (targetType === 'eigenslides') {
        // No deck: the new one takes the slide size nearest the file's and the file's width, so a 4:3 file makes a 4:3
        // deck.
        const { update, images, warnings } = await importPptxUpdate(buffer, undefined, priority);
        await enforceMountQuota(sourcePath.ownerId, sourcePath.mountId, imagesSize(images));
        const newPath = await drive.create(sourcePath.mountId, parentId, name, type, user);
        // A file with no slides makes a deck with none, which the Slides editor seeds as it does a new one.
        await fillNewDocument(drive, newPath, user, images, (doc) =>
            replaceSlidesInYjs(doc, readSlidesUpdate(new Uint8Array(update))),
        );
        return { path: newPath, summary: lossSummary(warnings, 'import') };
    }

    const { update, page, style, images, warnings } = await importDocxUpdate(buffer, priority);
    await enforceMountQuota(sourcePath.ownerId, sourcePath.mountId, imagesSize(images));
    const newPath = await drive.create(sourcePath.mountId, parentId, name, type, user);
    await fillNewDocument(drive, newPath, user, images, (doc) =>
        commitEigendocImport(doc, { update: new Uint8Array(update), page, style }),
    );
    return { path: newPath, summary: lossSummary(warnings, 'import') };
}

// Answers the summary of what the file held that did not come over, for the toast. A replace saves a version first, so
// the document as it was is one restore away in its version history.
export async function importIntoDocument(
    drive: DriveLike,
    path: DrivePath,
    buffer: Buffer,
    { mode, afterFrameId }: DocumentImportOptions,
    user: User,
    priority: TransformPriority,
    signal?: AbortSignal,
): Promise<string | null> {
    // The container's type gates the dispatch, as exportDocument's does. The mime type is the caller's on an upload,
    // so a plain file wearing an Eigen mime type gets the 400 rather than a transform over the caller's bytes.
    const containerMime = isCollabType(path.type) ? path.mimeType : '';
    const commit = { drive, path, user, signal };
    if (containerMime === DRIVE_MIME_SHEETS) {
        // A job the runner won't admit is refused before the workbook is read and before the upload is copied: a view
        // over a larger pool is copied out, and IPC copies it again. The runner checks again when it runs the job.
        documentTransformRunner.assertAdmissible(priority);
        assertWithinByteCap(buffer.byteLength, 'xlsx');
        if (mode === 'insert') {
            const { batch, images, warnings } = await insertXlsxSheets(drive, path, buffer, priority, signal);
            await commitImport(commit, images, false, (doc) => batchLog(doc).push([batch]));
            return lossSummary(warnings, 'import');
        }
        // The book is one generation past the one it replaces.
        const current = readSheetsSnapshotJson((await drive.getCollabDocument(path.mountId, path.id)).doc);
        const { snapshotJson, images, warnings } = await importXlsxSnapshot(buffer, current, priority, signal);
        await commitImport(commit, images, true, (doc) => {
            writeImportedBook(doc, snapshotJson, current);
            resetSheetsCompactionFailures(path);
        });
        return lossSummary(warnings, 'import');
    }

    if (containerMime === DRIVE_MIME_DOC) {
        // The file's page setup, Normal style and bands can't sit beside the doc's, so a docx only ever replaces.
        if (mode !== 'replace') throw new ApiError(400, 'A document import replaces the document');
        documentTransformRunner.assertAdmissible(priority);
        assertWithinByteCap(buffer.byteLength, 'docx');
        const { update, page, style, images, warnings } = await importDocxUpdate(buffer, priority, signal);
        await commitImport(commit, images, true, (doc) => {
            commitEigendocImport(doc, { update: new Uint8Array(update), page, style });
        });
        return lossSummary(warnings, 'import');
    }

    if (containerMime === DRIVE_MIME_SLIDES) {
        // Refused before the deck is opened for its page. An insert fits a file of another size into the deck's frame,
        // letterboxed. A replace takes the slide size nearest the file's and the file's width, as Convert does.
        documentTransformRunner.assertAdmissible(priority);
        assertWithinByteCap(buffer.byteLength, 'pptx');
        const deck =
            mode === 'insert' ? readSlidePage((await drive.getCollabDocument(path.mountId, path.id)).doc) : undefined;
        const { update, images, warnings } = await importPptxUpdate(buffer, deck, priority, signal);
        // A file with no slides has no pictures either, so nothing is saved or written.
        const scene = readSlidesUpdate(new Uint8Array(update));
        if (scene.frames.length === 0) return PRESENTATION_EMPTY;
        await commitImport(commit, images, mode === 'replace', (doc) => {
            if (mode === 'replace') replaceSlidesInYjs(doc, scene);
            else insertSlidesIntoYjs(doc, scene, afterFrameId);
        });
        return lossSummary(warnings, 'import');
    }

    throw new ApiError(400, `Import into ${path.mimeType} is not supported`);
}

// Every format commits in one order: the pictures before the write that names them, since an open tab looks each name
// up once, and the document opened last, since it can close during any earlier await and a write into it is lost.
async function commitImport(
    { drive, path, user, signal }: { drive: DriveLike; path: DrivePath; user: User; signal?: AbortSignal },
    images: TransformMedia[],
    replace: boolean,
    write: (doc: Y.Doc) => void,
): Promise<void> {
    signal?.throwIfAborted();
    if (replace) await drive.saveVersion(path.mountId, path.id);
    await saveImportedImages(drive, path, images, user);
    await requireWritePermission(drive, path, user);
    write((await drive.getCollabDocument(path.mountId, path.id)).doc);
}

// The transforms below run a job their caller admitted and found within the byte cap.
function importXlsxSnapshot(
    buffer: Buffer,
    current: string | undefined,
    priority: TransformPriority,
    signal?: AbortSignal,
): Promise<SheetsImportSnapshot> {
    const job: SheetsImportJob = {
        kind: 'import',
        sourceFormat: 'xlsx',
        targetType: 'eigensheets',
        maxMediaBytes: getMaxUploadSize(),
        current,
    };
    return runImportToSnapshotJson(job, toTransferableBuffer(buffer), { priority, signal });
}

// The one way a workbook's state is replaced, as a restore replaces it: the book whole and the log emptied with it,
// only over the snapshot the book was built on. A fold or another replacement since makes this one stale.
function writeImportedBook(doc: Y.Doc, snapshot: string, base: string | undefined): void {
    if (!writeBookSnapshot(doc, snapshot, base, null))
        throw new ApiError(409, 'The workbook changed during the import');
}

// The transform loads the workbook, builds the tabs and lands them on it, so the load never holds the main thread.
async function insertXlsxSheets(
    drive: DriveLike,
    path: DrivePath,
    buffer: Buffer,
    priority: TransformPriority,
    signal?: AbortSignal,
): Promise<SheetsInsertBatch> {
    const { doc } = await drive.getCollabDocument(path.mountId, path.id);
    return runInsertToSheetsBatch(
        { kind: 'import', sourceFormat: 'xlsx', targetType: 'eigensheets', maxMediaBytes: getMaxUploadSize() },
        { snapshot: readSheetsSnapshotJson(doc), entries: batchLog(doc).toArray() },
        toTransferableBuffer(buffer),
        { priority, signal },
    );
}

function importDocxUpdate(buffer: Buffer, priority: TransformPriority, signal?: AbortSignal): Promise<DocImportResult> {
    const job: DocImportJob = {
        kind: 'import',
        sourceFormat: 'docx',
        targetType: 'eigendoc',
        publicOrigin: getPublicOrigin(),
        maxMediaBytes: getMaxUploadSize(),
    };
    return runImportToDocumentUpdate(job, toTransferableBuffer(buffer), { priority, signal });
}

function importPptxUpdate(
    buffer: Buffer,
    deck: SlidesImportJob['deck'],
    priority: TransformPriority,
    signal?: AbortSignal,
): Promise<SlidesImportTransformResult & { warnings: TransformWarning[] }> {
    return runImportToSlidesUpdate(
        { kind: 'import', sourceFormat: 'pptx', targetType: 'eigenslides', deck, maxMediaBytes: getMaxUploadSize() },
        toTransferableBuffer(buffer),
        { priority, signal },
    );
}

// openZip refuses an archive past the byte cap anyway. Refused here, a file that large is never read or copied to the
// transform. The upload cap allows up to a gigabyte, and a convert reads a stored file of any size.
function assertWithinByteCap(bytes: number, format: ImportTransformJob['sourceFormat']): void {
    if (bytes > MAX_DECOMPRESSED_BYTES) throw new ApiError(413, IMPORT_MESSAGES[format].tooLarge);
}

// The route checked write before it buffered, but the job can queue and transform for minutes, long enough for a share
// to be revoked. getCollabDocument checks only read, so the commit needs a write check of its own.
async function requireWritePermission(drive: DriveLike, path: DrivePath, user: User): Promise<void> {
    if (!(await drive.canWrite(path.mountId, path.id, user))) throw new ApiError(403, 'No write permission');
}

// Through Drive, as an upload is, for the ACL check, the drive event and the thumbnail. The quota is charged for all
// of them before the first is written, and each import's own name prefix makes every one a create.
async function saveImportedImages(
    drive: DriveLike,
    docPath: DrivePath,
    images: TransformMedia[],
    user: User,
): Promise<void> {
    if (images.length === 0) return;
    const mediaFolder = await drive.getChildByName(docPath.mountId, docPath.id, CONTAINER_MEDIA_FOLDER);
    if (!mediaFolder) throw new ApiError(500, 'Document media folder not found');
    await enforceMountQuota(docPath.ownerId, docPath.mountId, imagesSize(images));
    for (const image of images) {
        const data = Buffer.from(image.data);
        await drive.createFileFromData(docPath.mountId, mediaFolder.id, image.name, image.contentType, data, user);
    }
}

function imagesSize(images: TransformMedia[]): number {
    return images.reduce((sum, image) => sum + image.data.byteLength, 0);
}

// A convert that fails after its create, such as on quota another write spent, trashes the document it made, so the
// error it answers leaves no half-filled document behind.
async function fillNewDocument(
    drive: DriveLike,
    newPath: DrivePath,
    user: User,
    images: TransformMedia[],
    write: (doc: Y.Doc) => void,
): Promise<void> {
    try {
        await saveImportedImages(drive, newPath, images, user);
        write((await drive.getCollabDocument(newPath.mountId, newPath.id)).doc);
    } catch (error) {
        await drive.deletePath(newPath.mountId, newPath.id, user).catch((deleteError: unknown) => {
            console.warn(`[import] convert cleanup failed for ${newPath.id}:`, deleteError);
        });
        throw error;
    }
}
