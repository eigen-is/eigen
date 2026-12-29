// Answers a request for the bytes of one Drive file: the headers, a conditional 304, a byte range or the
// whole body. A route, such as a download, calls serveFile once its route's drive has checked access. It
// also owns the name a file leaves Drive under, such as an attachment's when mail takes a file from Drive.

import { DRIVE_TYPE_FILE } from '@workspace/lib/types';
import type { DrivePath } from '@workspace/lib/types/drive';
import { originalMediaName } from '@workspace/lib/validation';
import { ApiError } from '../core';
import { computeEtag, contentDisposition, matchesIfNoneMatch, rangeResponse, servedFileHeaders } from '../core/http';
import type { Mount } from '../mount';
import { isInsideDocument } from './acl';

export async function serveFile(
    mount: Mount,
    path: DrivePath,
    disposition: 'attachment' | 'inline',
    range: string | null,
    ifNoneMatch: string | null,
): Promise<Response> {
    if (path.type !== DRIVE_TYPE_FILE) throw new ApiError(404, 'File not found');
    const etag = computeEtag(path);
    const headers: Record<string, string> = {
        'Content-Type': path.mimeType,
        'Content-Disposition': contentDisposition(disposition, await downloadName(mount, path)),
        // The client asks again on every use, and the ETag makes that a cheap 304.
        'Cache-Control': 'private, no-cache',
        ETag: etag,
        // A media player seeks by byte range instead of downloading the whole file again.
        'Accept-Ranges': 'bytes',
        ...servedFileHeaders(path.mimeType, disposition),
    };

    // RFC 7232 §6: a matching conditional GET returns 304 regardless of Range.
    if (ifNoneMatch && matchesIfNoneMatch(ifNoneMatch, etag)) {
        return new Response(null, { status: 304, headers });
    }

    return rangeResponse(headers, path.size, range, {
        slice: async (start, end) => {
            const slice = await mount.readRange(path.id, start, end);
            if (!slice) throw new ApiError(404, 'File not found');
            // A BunFile or S3File passed as it is loses the slice bounds on its way out, and its stream keeps them.
            return slice.stream();
        },
        full: async () => {
            const file = await mount.readFile(path.id);
            if (!file) throw new ApiError(404, 'File not found');
            // An S3File can't be a Response body as it is, so it goes in as a stream. A BunFile works either way.
            return 'bucket' in file ? file.stream() : file;
        },
    });
}

// A file downloads under the name Drive shows. Inside a document nobody chose the stored name, which can have a number
// or a new picture's mark added to it, so a file there downloads under the name the person's own file had.
export async function downloadName(mount: Mount, path: DrivePath): Promise<string> {
    const uploadedAs = originalMediaName(path.details?.originalName ?? path.name);
    if (uploadedAs === path.name) return path.name;
    return isInsideDocument(await mount.getBreadcrumb(path.id)) ? uploadedAs : path.name;
}
