// How this domain reads an error, rather than how it raises one (that is ApiError, in lib/core).
// The one-line message of a job, a verify failure or a notification is built from it.

import { ApiError } from '../core/errors';

// A storage failure says only "Storage unavailable", and its cause names the file and what the disk said.
export function describeError(error: unknown): string {
    if (!(error instanceof Error)) return String(error);
    if (error instanceof ApiError && error.status === 503 && error.cause !== undefined) {
        return `${error.message}: ${describeError(error.cause)}`;
    }
    return error.message;
}
