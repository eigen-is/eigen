import { ApiError } from '../../lib/core/errors';

// The status and words a reader refuses a file with, undefined where it reads it. A test compares it to one or the
// other, so any error that isn't a refusal fails the test.
export function refusal(read: () => unknown): [number, string] | undefined {
    try {
        read();
    } catch (error) {
        if (error instanceof ApiError) return [error.status, error.message];
        throw error;
    }
    return undefined;
}
