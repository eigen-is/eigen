// How this domain reads an error, rather than how it raises one (that is ApiError, in lib/core).
// A job's one-line message and a verify failure both need it.

import { ApiError } from '../core/errors';

// A storage failure says only "Storage unavailable", and its cause names the file and what the disk said.
export function describeError(error: unknown): string {
    if (!(error instanceof Error)) return String(error);
    if (error instanceof ApiError && error.status === 503 && error.cause !== undefined) {
        return `${error.message}: ${describeError(error.cause)}`;
    }
    return error.message;
}
