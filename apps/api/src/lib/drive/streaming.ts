// Receives an upload without holding it in memory. It reads a multipart request part by part,
// writes each file to a temp file on the mount, and hashes it on the way. The caller gets the
// temp ids, hashes and sizes, and moves the files into place. The event loop gets a turn after each
// file. On any failure it deletes the temp files it made. A file past `cap`, the upload limit or
// the mount's room if lower, answers 413. Drive calls it when an upload request arrives.

import { ApiError, eventLoopTurn, payloadTooLarge } from '../core';
import type { Mount } from '../mount';
import { MaxFileSizeExceededError, parseMultipartRequest, readPartBody } from '../multipart';
import { writeTempWithHash } from '../storage';

export type StreamResult = {
    tempId: string;
    hash: string;
    size: number;
    mimeType: string;
    fileName: string;
};

export async function streamFilesToTemp(mount: Mount, request: Request, cap: number): Promise<StreamResult[]> {
    const results: StreamResult[] = [];
    const tempIds: string[] = [];

    try {
        const events = parseMultipartRequest(request, { maxFileSize: cap });
        for await (const event of events) {
            if (event.type !== 'part' || !event.filename) continue; // a non-file field's chunks pass by unread
            const tempId = crypto.randomUUID();
            tempIds.push(tempId);
            const { size, hash } = await writeTempWithHash(mount.getTempPath(tempId), readPartBody(events));
            results.push({
                tempId,
                hash,
                size,
                mimeType: event.mediaType || 'application/octet-stream',
                fileName: event.filename,
            });
            await eventLoopTurn();
        }
    } catch (e) {
        await Promise.all(tempIds.map((tempId) => mount.cleanupTemp(tempId)));
        if (e instanceof MaxFileSizeExceededError) throw payloadTooLarge();
        throw e;
    }

    if (results.length === 0) {
        throw new ApiError(400, 'No file found in request');
    }

    return results;
}
