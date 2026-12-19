// The error a promise rejects with, and the status, or status and message, of a refusal, for a test of a domain call that refuses or fails
// rather than a route that answers. Such a promise may settle an event-loop turn late, as a backup, a restore or a
// large storage read does. It loads no app, so a unit test that imports it stays cheap.

import { ApiError } from '../lib/core/errors';

// Handed a promise that settles after an event-loop turn, `expect(...).rejects` sleeps until the next timer fires,
// often past the test's timeout.
export async function rejectionOf(promise: Promise<unknown>): Promise<Error> {
    const outcome = await promise.then(
        () => undefined,
        (error: unknown) => error,
    );
    if (!(outcome instanceof Error)) throw new Error(`Expected a rejection with an Error, got ${String(outcome)}`);
    return outcome;
}

export async function statusOf(promise: Promise<unknown>): Promise<number> {
    const error = await rejectionOf(promise);
    if (!(error instanceof ApiError)) throw new Error(`Expected an ApiError, got ${error.name}: ${error.message}`);
    return error.status;
}

export async function refusal(promise: Promise<unknown>): Promise<{ status: number; message: string }> {
    const error = await rejectionOf(promise);
    if (!(error instanceof ApiError)) throw new Error(`Expected an ApiError, got ${error.name}: ${error.message}`);
    return { status: error.status, message: error.message };
}
