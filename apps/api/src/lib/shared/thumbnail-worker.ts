// The thumbnail Worker: one image or video in, a resized preview out, posted back to the main thread that started it.
// It tries sharp first, then a HEIC decode, then the preview exiftool finds embedded in the file, or for a video a
// frame ffmpeg grabs. The main thread runs one Worker per image under a semaphore, names a scratch folder
// for each that it removes afterwards, and terminates it at its timeout.

/// <reference path="./heic-convert.d.ts" />
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ImageDimensions } from '@workspace/lib/types/drive';
import { extractEmbeddedPreview } from '../preview/exiftool-preview';
import { sharpResize } from './sharp-resize';
import { THUMBNAIL_TIMEOUT_SECONDS } from './thumbnail-timeout';
import { extractVideoFrame } from './video-thumbnail';

export type ThumbnailFormat = 'webp' | 'jpeg' | 'png' | 'gif';

// The messages between this Worker and the main thread. The main thread imports these types only, so this module
// and its sharp import never load there.
export type WorkerInput = {
    source: string | ArrayBuffer;
    mimeType: string;
    fileName: string;
    scratchDir: string;
    pathId: string;
    // A still keeps only the first frame, even in a format that can hold animation.
    options: { maxSize: number; quality: number; fit: 'inside' | 'cover'; format: ThumbnailFormat; still?: boolean };
};

export type WorkerOutput = ({ ok: true; data: ArrayBuffer } & Omit<ImageResult, 'data'>) | { ok: false };

export type ImageResult = ImageDimensions & {
    data: Buffer;
    hasAlpha: boolean;
    frameCount: number;
    duration?: number;
};

// Terminating this Worker at THUMBNAIL_TIMEOUT_SECONDS leaves a child such as exiftool or ffmpeg running, so their
// calls share a deadline this much earlier, with time left to resize what they found.
const SUBPROCESS_SPARE_MS = 5_000;

declare var self: Worker;

self.onmessage = async (event: MessageEvent<WorkerInput>) => {
    const deadline = Date.now() + THUMBNAIL_TIMEOUT_SECONDS * 1000 - SUBPROCESS_SPARE_MS;
    try {
        const result = event.data.mimeType.startsWith('video/')
            ? await processVideo(event.data, deadline)
            : await processImage(event.data, deadline);
        if (result) {
            const data = new Uint8Array(result.data).buffer;
            postMessage({ ...result, ok: true, data } satisfies WorkerOutput, [data]);
        } else {
            postMessage({ ok: false } satisfies WorkerOutput);
        }
    } catch (e) {
        console.error(`[thumbnail-worker] Failed for ${event.data.pathId}:`, e);
        postMessage({ ok: false } satisfies WorkerOutput);
    }
};

// ffmpeg reads a video from a path, so a video arriving as bytes gets no thumbnail. An upload always hands over the
// path of its temp file.
async function processVideo(input: WorkerInput, deadline: number): Promise<ImageResult | null> {
    if (typeof input.source !== 'string') return null;

    makeScratchDir(input);
    const frame = await extractVideoFrame(input.source, input.scratchDir, deadline);
    if (!frame) return null;

    const resized = await sharpResize(frame.data, input.options);
    if (!resized) return null;

    return { ...resized, duration: frame.duration };
}

async function processImage(input: WorkerInput, deadline: number): Promise<ImageResult | null> {
    const source = typeof input.source === 'string' ? input.source : Buffer.from(input.source);

    const result = await sharpResize(source, input.options);
    if (result) return result;

    if (input.mimeType === 'image/heic' || input.mimeType === 'image/heif') {
        const jpeg = await heicToJpeg(source);
        if (jpeg) {
            const converted = await sharpResize(jpeg, input.options);
            if (converted) return converted;
        }
    }

    // exiftool reads a file on disk.
    makeScratchDir(input);
    let filePath = source;
    if (typeof filePath !== 'string') {
        filePath = path.join(input.scratchDir, 'source');
        await Bun.write(filePath, source);
    }
    const preview = await extractEmbeddedPreview(filePath, input.scratchDir, deadline);
    return preview === null ? null : sharpResize(preview, input.options);
}

// Only for its owner, because other users of the machine may share the system's temp folder.
function makeScratchDir(input: WorkerInput): void {
    fs.mkdirSync(input.scratchDir, { mode: 0o700 });
}

async function heicToJpeg(source: Buffer | string): Promise<Buffer | null> {
    try {
        const { default: convert } = await import('heic-convert');
        const buffer = typeof source === 'string' ? Buffer.from(await Bun.file(source).arrayBuffer()) : source;
        return await convert({ buffer, format: 'JPEG', quality: 0.8 });
    } catch {
        return null;
    }
}
