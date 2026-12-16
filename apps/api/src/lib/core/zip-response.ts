// The answer of a zip that is made while it is sent, such as a Drive folder's download or a whole mailbox. It holds the
// Home until the last byte or the first error, and one signal ends it when the browser leaves or the Home closes. The
// caller has refused whoever may not download before it calls zipResponse, and passes the walk that yields the entries.

import { ApiError } from './errors';
import { contentDisposition, servedFileHeaders } from './http';
import { streamBody } from './stream';
import type { ZipStreamEntry } from './zip';
import { streamZip } from './zip';

const ZIP_TYPE = 'application/zip';

export async function zipResponse(
    fileName: string,
    hold: (onClosing: () => void) => (() => void) | Promise<() => void>,
    closedMessage: string,
    entries: (signal: AbortSignal) => AsyncIterable<ZipStreamEntry>,
): Promise<Response> {
    const headers = {
        'Content-Type': ZIP_TYPE,
        'Content-Disposition': contentDisposition('attachment', fileName),
        'Cache-Control': 'private, no-store',
        ...servedFileHeaders(ZIP_TYPE, 'attachment'),
    };

    const abort = new AbortController();
    const release = await hold(() => abort.abort(new ApiError(503, closedMessage)));
    // At once, as the generator's `finally` waits for whatever the walk is busy with.
    abort.signal.addEventListener('abort', release, { once: true });
    async function* chunks() {
        try {
            yield* streamZip(entries(abort.signal));
        } finally {
            release();
        }
    }
    return new Response(streamBody(chunks(), abort), { headers });
}
