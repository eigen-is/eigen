// The API's errors. ApiError carries the HTTP status a route answers, and handleApiError, the app's
// error handler, turns it into that response, as it does better-auth's own APIError. The helpers here
// build the common ones, such as a storage outage or a body too large, and StaleWriteError is the
// failed precondition of an overwrite.

import { isAPIError } from '@better-auth/core/utils/is-api-error';
import type { Context } from 'elysia';

export class ApiError extends Error {
    public constructor(
        public status: number,
        message: string,
        options?: ErrorOptions,
    ) {
        super(message, options);
    }
}

// The one 503 a storage outage answers; an ApiError already on its way out passes through.
export function storageUnavailable(cause?: unknown): ApiError {
    if (cause instanceof ApiError) return cause;
    return new ApiError(503, 'Storage unavailable', cause === undefined ? undefined : { cause });
}

// A stored object that is gone for good, after the temp and the staged copy were checked: 410, as the row
// still resolves.
export function storageGone(cause?: unknown): ApiError {
    return new ApiError(410, 'Stored data not found', cause === undefined ? undefined : { cause });
}

// The one 413 a body or a read past its cap answers.
export function payloadTooLarge(): ApiError {
    return new ApiError(413, 'Upload too large');
}

// The one 507 a full budget answers, a drive's or a home's data.
export function insufficientStorage(): ApiError {
    return new ApiError(507, 'Not enough storage left');
}

// JSC's words, with or without a detail, for an allocation it refused with a throw rather than an abort. The catches
// that would turn it into a bad file, a dropped part or a skipped blob let it through, so the transform process answers
// it. DOCUMENT-TRANSFORMS.md § Out of memory is the job's, not the server's, names them and why the rest may swallow it.
export function isOutOfMemory(error: unknown): error is RangeError {
    return error instanceof RangeError && error.message.startsWith('Out of memory');
}

// An overwrite whose If-Match the file's etag no longer matches. WebDAV answers it as a 412, and the
// inline editor as a conflict.
export class StaleWriteError extends ApiError {
    public constructor(public readonly currentEtag: string) {
        super(412, 'File changed since it was loaded');
    }
}

type ErrorHandlerContext = { error: unknown; code: unknown; set: Context['set']; request: Request };

export function handleApiError({ error, code, set, request }: ErrorHandlerContext): string | undefined {
    // A body that fails its schema or does not parse is the caller's mistake, answered by Elysia as 422 or 400.
    if (code === 'VALIDATION' || code === 'PARSE') return;
    if (error instanceof ApiError) {
        set.status = error.status;
        if (error.status === 401) {
            const pathname = new URL(request.url).pathname;
            if (pathname.startsWith('/dav')) {
                set.headers['WWW-Authenticate'] = 'Basic realm="Eigen DAV"';
            } else if (pathname.startsWith('/webdav')) {
                set.headers['WWW-Authenticate'] = 'Basic realm="Eigen Drive"';
            }
        }
        return error.message;
    }
    // better-auth's own error, from an auth.api call in a route or a hook Eigen gives it, such as a busy home's 409.
    if (isAPIError(error)) {
        set.status = error.statusCode;
        if (error.statusCode < 500) return error.message;
        console.error('API Error:', error);
        return 'Internal server error';
    }
    // A caller who left mid-wait: nobody reads the answer, and nothing went wrong on our side.
    if (error instanceof Error && error.name === 'AbortError') {
        set.status = 499;
        return 'Client closed request';
    }
    console.error('API Error:', error);
    set.status = 500;
    return 'Internal server error';
}
