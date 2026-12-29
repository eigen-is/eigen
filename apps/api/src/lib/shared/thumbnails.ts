// Resized copies of an image or a video, made off the event loop. generateImagePreview runs one thumbnail Worker per
// picture, for callers such as the screen preview, an avatar or an export. saveThumbnail makes the small still a Drive
// file keeps in its mount's thumbnails folder after an upload or an overwrite, and the rest copy, read and delete it.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { BunFile } from 'bun';
import { Semaphore } from '../../utils/semaphore';
import { isExiftoolCandidate } from '../preview/exiftool-preview';
import { isVideoCandidate } from '../preview/video-preview';
import type { StorageFile } from '../storage';
import { readStorageFile } from '../storage';
import { THUMBNAIL_TIMEOUT_SECONDS } from './thumbnail-timeout';
import type { ImageResult, WorkerInput, WorkerOutput } from './thumbnail-worker';

// Every Worker loads its own sharp, and an export asks for all of its media at once. The cap keeps a large export
// from starting a Worker per picture and running out of memory.
const imageWorkerSemaphore = new Semaphore(4);

type ImageSource = StorageFile | Buffer | string;

const DEFAULT_OPTIONS: WorkerInput['options'] = {
    maxSize: 512,
    quality: 80,
    fit: 'inside',
    format: 'webp',
};

export async function generateImagePreview(
    source: ImageSource,
    mimeType: string,
    fileName: string,
    pathId: string,
    options?: Partial<WorkerInput['options']>,
    signal?: AbortSignal,
): Promise<ImageResult | null> {
    if (!isExiftoolCandidate(mimeType, fileName) && !isVideoCandidate(mimeType)) return null;

    // A file on local disk goes to the Worker as its path, so sharp reads it there. Bytes in memory, and an S3 object
    // read into memory, go as an ArrayBuffer that postMessage hands over rather than copies. A Buffer is copied into
    // one of its own first, because it may share its memory with other Buffers.
    let resolvedSource: string | ArrayBuffer;
    if (typeof source === 'string') {
        resolvedSource = source;
    } else if (Buffer.isBuffer(source)) {
        resolvedSource = new Uint8Array(source).buffer;
    } else if (!('bucket' in source) && source.name) {
        resolvedSource = source.name;
    } else {
        resolvedSource = await readStorageFile(source);
    }

    return imageWorkerSemaphore.run(async () => {
        // The Worker makes it when it needs one. It is removed here, as a Worker terminated at its timeout can't.
        const scratchDir = path.join(os.tmpdir(), `eigen-thumb-${crypto.randomUUID()}`);
        try {
            return await runWorker({
                source: resolvedSource,
                mimeType,
                fileName,
                scratchDir,
                pathId,
                options: { ...DEFAULT_OPTIONS, ...options },
            });
        } finally {
            await fs.promises.rm(scratchDir, { recursive: true, force: true });
        }
    }, signal);
}

function runWorker(input: WorkerInput): Promise<ImageResult | null> {
    return new Promise((resolve) => {
        const worker = new Worker(new URL('./thumbnail-worker', import.meta.url).href);

        const finish = (result: ImageResult | null) => {
            clearTimeout(timeout);
            worker.terminate();
            resolve(result);
        };

        const timeout = setTimeout(() => {
            console.error(`[thumbnail-worker] Timeout for ${input.pathId}`);
            finish(null);
        }, THUMBNAIL_TIMEOUT_SECONDS * 1000);

        worker.onmessage = (event: MessageEvent<WorkerOutput>) => {
            if (!event.data.ok) {
                finish(null);
                return;
            }
            const { ok: _ok, data, ...rest } = event.data;
            finish({ ...rest, data: Buffer.from(data) });
        };

        worker.onerror = (err) => {
            console.error(`[thumbnail-worker] Error for ${input.pathId}:`, err);
            finish(null);
        };

        worker.postMessage(input, input.source instanceof ArrayBuffer ? [input.source] : []);
    });
}

// `signal` drops the thumbnail while it still waits for a Worker, such as when its mount closes.
export async function saveThumbnail(
    thumbsDir: string,
    pathId: string,
    source: ImageSource,
    mimeType: string,
    fileName: string,
    signal: AbortSignal,
): Promise<(ImageResult & { fileName: string }) | null> {
    // A Drive thumbnail is a still, so a grid of GIFs doesn't play. The screen preview keeps the animation.
    const result = await generateImagePreview(source, mimeType, fileName, pathId, { still: true }, signal);
    if (!result) return null;

    await Bun.write(thumbnailPath(thumbsDir, pathId), result.data);
    return { ...result, fileName: thumbnailFileName(pathId) };
}

// Returns the new thumbnail's file name, or null when the source row is stale and its file is gone.
export async function copyThumbnail(
    sourceDir: string,
    sourceFileName: string,
    thumbsDir: string,
    pathId: string,
): Promise<string | null> {
    const source = Bun.file(path.join(sourceDir, sourceFileName));
    if (!(await source.exists())) return null;
    await Bun.write(thumbnailPath(thumbsDir, pathId), source);
    return thumbnailFileName(pathId);
}

// Part of deleting a file, so a thumbnail that can't be removed must not fail the delete.
export async function deleteThumbnail(thumbsDir: string, pathId: string): Promise<void> {
    await fs.promises.rm(thumbnailPath(thumbsDir, pathId), { force: true }).catch(() => {});
}

export async function getThumbnail(thumbsDir: string, pathId: string): Promise<BunFile | null> {
    const file = Bun.file(thumbnailPath(thumbsDir, pathId));
    return (await file.exists()) ? file : null;
}

function thumbnailFileName(pathId: string): string {
    return `${pathId}.webp`;
}

function thumbnailPath(thumbsDir: string, pathId: string): string {
    return path.join(thumbsDir, thumbnailFileName(pathId));
}
