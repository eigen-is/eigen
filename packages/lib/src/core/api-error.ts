// How a failed request reaches the user: AppError reads the server's message and the status from what Eden, a fetch
// or better-auth hands back, naming the status only when the server sent no message of its own. Without an answer it
// says so, for which a plain fetch and better-auth go through fetchServer. getErrorMessage turns an error into the
// toast's text, and onMutationError is the onError every mutation hook passes to show it. wasToasted tells a caller that
// also sees the rejection that a toast already showed it, and isRefusal tells a dialog whether another try could help.

import { toast } from 'sonner';
import { isRecord } from './guards';

const STATUS_MESSAGES: Record<number, string> = {
    400: 'Invalid request',
    401: 'Not signed in',
    403: 'No access',
    404: 'Not found',
    409: 'Conflict',
    413: 'Too large',
    422: 'Invalid request',
    423: 'Locked',
    429: 'Too many requests',
    500: 'Server error',
    503: 'Service unavailable',
    507: 'Not enough storage left',
};

export const SERVER_UNREACHABLE = "Can't reach the server";

export class AppError extends Error {
    public status: number;
    // The machine-readable reason a body named beside its message, such as better-auth's error codes.
    public code?: string;

    // error.status is `unknown`: a route that declares no response schema leaves Eden no codes to enumerate.
    public constructor(response: { error: { status: unknown; value: unknown } | null; status: number }) {
        const errorStatus = response.error?.status;
        const status = typeof errorStatus === 'number' ? errorStatus : response.status;
        const value = response.error?.value;
        // Without an answer Eden hands over what fetch threw, in the browser's own words, such as "Failed to fetch".
        const message = value instanceof TypeError ? SERVER_UNREACHABLE : messageFromBody(value);
        super(message ?? `${STATUS_MESSAGES[status] ?? 'Request failed'} (${status})`);
        this.status = status;
        this.code = isRecord(value) ? readString(value, 'code') : undefined;
    }
}

// In production a rejected schema can arrive as `{ type, on, found }`, with no message to read, and a proxy that can't
// reach the server sends an HTML page, which is none either.
export function messageFromBody(value: unknown): string | undefined {
    if (typeof value === 'string') {
        const text = value.trim();
        return text === '' || text.startsWith('<') ? undefined : text;
    }
    if (isRecord(value)) {
        const first = Array.isArray(value.errors) ? value.errors[0] : null;
        const firstDetail = isRecord(first)
            ? (readString(first, 'summary') ?? readString(first, 'message'))
            : undefined;
        return readString(value, 'message') ?? readString(value, 'summary') ?? firstDetail;
    }
    return value === null || value === undefined || Array.isArray(value) ? undefined : String(value);
}

function readString(source: Record<string, unknown>, key: string): string | undefined {
    const field = source[key];
    return typeof field === 'string' && field.trim() !== '' ? field.trim() : undefined;
}

// A plain fetch or an XHR has no Eden to read its error body: a message is plain text, a rejected schema's details
// are JSON.
export function appErrorFromBody(status: number, contentType: string | null, body: string): AppError {
    const value: unknown = contentType?.includes('application/json') ? JSON.parse(body) : body;
    return new AppError({ status, error: { status, value } });
}

export async function appErrorFrom(response: Response): Promise<AppError> {
    return appErrorFromBody(response.status, response.headers.get('content-type'), await response.text());
}

// better-auth's client answers a refusal with a plain object, never an Error. `fallback` is the words when it gave none,
// as what a mutation's toast says; a query's error state already says what failed to load.
export function authFailure(
    { status, message, code }: { status: number; message?: string; code?: string },
    fallback?: string,
): AppError {
    return new AppError({ status, error: { status, value: { message: message ?? fallback, code } } });
}

// 503 is what Eden gives a request without an answer.
export const unreachableError = () => new AppError({ status: 503, error: { status: 503, value: SERVER_UNREACHABLE } });

// Without an answer fetch throws a TypeError. An abort is none and keeps its own error.
export async function fetchServer(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    try {
        return await fetch(input, init);
    } catch (error) {
        throw error instanceof TypeError ? unreachableError() : error;
    }
}

// The retry every preview that runs a transform shares: the runner's queue is bounded, so its "busy"
// (503) is worth another go, while a file the parser refuses fails the same way every time.
export function retryWhenTransformBusy(failureCount: number, error: Error): boolean {
    return failureCount < 3 && error instanceof AppError && error.status === 503;
}

// The statuses of the server's settled no, such as a team it won't delete: asking again gets the same answer. A conflict
// (409), a busy server or a lost connection may go through on another try.
const REFUSAL_STATUSES = new Set([400, 403, 404, 422, 423]);

// One id a bulk request named and the server could not change, with its reason. The request itself was handled, so
// this is a settled no as well.
export class BulkRefusalError extends Error {}

export function isRefusal(error: unknown): boolean {
    return error instanceof BulkRefusalError || (error instanceof AppError && REFUSAL_STATUSES.has(error.status));
}

export function getErrorMessage(error: unknown): string {
    if (error instanceof Error) return error.message;
    return String(error);
}

// Errors a toast has already been shown for, so a caller that also sees the rejection can swallow exactly those and
// let anything else surface, without telling the user twice.
const toastedErrors = new WeakSet<object>();

function markToasted(error: unknown): void {
    if (error !== null && typeof error === 'object') toastedErrors.add(error);
}

export function onMutationError(error: unknown): void {
    markToasted(error);
    toast.error(getErrorMessage(error));
}

// A 412: what the write loaded changed elsewhere first.
export function isStaleWrite(error: unknown): boolean {
    return error instanceof AppError && error.status === 412;
}

// A stale write reloads the data behind the form and says so in its own toast. The error counts as toasted either way,
// so a dialog that awaits the write doesn't log it again.
export function onEtagWriteError(error: unknown, staleMessage: string, reload: () => void): void {
    if (!isStaleWrite(error)) {
        onMutationError(error);
        return;
    }
    reload();
    markToasted(error);
    toast.error(staleMessage);
}

export function wasToasted(error: unknown): boolean {
    return error !== null && typeof error === 'object' && toastedErrors.has(error);
}

// For a form with no dialog to take the rejection: a toast has told the user, and anything else must still surface.
export function rethrowUntoasted(error: unknown): void {
    if (!wasToasted(error)) throw error;
}
