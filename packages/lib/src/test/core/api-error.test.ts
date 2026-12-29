import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { homeApi } from '../../core/api';
import { AppError, appErrorFrom, getErrorMessage, isRefusal } from '../../core/api-error';
import { authClient } from '../../core/auth/hooks/use-auth-client';
import { fetchImportBlob } from '../../core/transfer';

describe('AppError messages', () => {
    test('reads the message a body carries', () => {
        const error = new AppError({
            error: { status: 507, value: { message: 'Not enough storage left' } },
            status: 507,
        });

        expect(getErrorMessage(error)).toBe('Not enough storage left');
    });

    test('reads a plain string body — what every ApiError returns', () => {
        const error = new AppError({ error: { status: 409, value: 'A file with that name exists' }, status: 409 });

        expect(getErrorMessage(error)).toBe('A file with that name exists');
    });

    test('falls back to the response status when the error carries none', () => {
        const error = new AppError({ error: { status: undefined, value: 'Boom' }, status: 500 });

        expect(error.status).toBe(500);
        expect(getErrorMessage(error)).toBe('Boom');
    });

    test("production's message-less validation body reads as a plain rejection", () => {
        const error = new AppError({
            error: { status: 422, value: { type: 'validation', on: 'body', found: { name: 3 } } },
            status: 422,
        });

        expect(getErrorMessage(error)).toBe('Invalid request (422)');
    });

    test("development's validation body reads its message", () => {
        const error = new AppError({
            error: {
                status: 422,
                value: {
                    type: 'validation',
                    on: 'body',
                    property: '/name',
                    message: 'Expected string',
                    summary: "Expected property 'name' to be string but found: 3",
                    found: { name: 3 },
                },
            },
            status: 422,
        });

        expect(getErrorMessage(error)).toBe('Expected string');
    });

    test('a validation body with only a summary reads the summary', () => {
        const error = new AppError({
            error: {
                status: 422,
                value: { type: 'validation', on: 'query', summary: "Expected 'limit' to be number" },
            },
            status: 422,
        });

        expect(getErrorMessage(error)).toBe("Expected 'limit' to be number");
    });

    test('a validation body with only an errors array reads the first error', () => {
        const error = new AppError({
            error: {
                status: 422,
                value: {
                    type: 'validation',
                    on: 'query',
                    errors: [{ path: '/limit', message: 'Expected number', summary: "Expected 'limit' to be number" }],
                },
            },
            status: 422,
        });

        expect(getErrorMessage(error)).toBe("Expected 'limit' to be number");
    });

    test("the server's own message shows without its status", () => {
        const error = new AppError({
            error: { status: 400, value: 'Folders can be nested at most 256 levels deep' },
            status: 400,
        });

        expect(getErrorMessage(error)).toBe('Folders can be nested at most 256 levels deep');
        expect(error.message).toBe('Folders can be nested at most 256 levels deep');
    });

    test('a message-less error still shows its status', () => {
        const error = new AppError({ error: { status: 403, value: '  ' }, status: 403 });

        expect(getErrorMessage(error)).toBe('No access (403)');
        expect(error.message).toBe('No access (403)');
    });

    test("a proxy's HTML error page reads as the status, not as markup", () => {
        const page = '<html>\r\n<head><title>502 Bad Gateway</title></head>\r\n<body>nginx</body>\r\n</html>';
        const error = new AppError({ error: { status: 502, value: page }, status: 502 });

        expect(getErrorMessage(error)).toBe('Request failed (502)');
    });

    test('an empty body falls back to the status', () => {
        const error = new AppError({ error: { status: 404, value: {} }, status: 404 });

        expect(getErrorMessage(error)).toBe('Not found (404)');
    });

    test('an array body falls back to the status instead of stringifying itself', () => {
        const error = new AppError({ error: { status: 500, value: [{ message: 'nope' }] }, status: 500 });

        expect(getErrorMessage(error)).toBe('Server error (500)');
    });

    test('no error payload at all falls back to the status', () => {
        const error = new AppError({ error: null, status: 500 });

        expect(getErrorMessage(error)).toBe('Server error (500)');
    });

    test('an unmapped status falls back to a generic message', () => {
        const error = new AppError({ error: null, status: 418 });

        expect(getErrorMessage(error)).toBe('Request failed (418)');
    });
});

// A plain fetch has no Eden to read its error body, such as an import's upload of a file's raw bytes.
describe('appErrorFrom a fetch response', () => {
    test("a refused request's JSON body reads as the server's message", async () => {
        const body = JSON.stringify({ message: 'You can only view this document' });
        const response = new Response(body, { status: 403, headers: { 'content-type': 'application/json' } });

        const error = await appErrorFrom(response);

        expect(error).toBeInstanceOf(AppError);
        expect(error.status).toBe(403);
        expect(error.message).toBe('You can only view this document');
    });

    test('a plain-text body reads as its text', async () => {
        const error = await appErrorFrom(new Response('A file with that name exists', { status: 409 }));

        expect(error.status).toBe(409);
        expect(error.message).toBe('A file with that name exists');
    });
});

// fetch throws in the browser's own words then, "Failed to fetch" in Chrome and "Load failed" in Safari.
describe('a request that gets no answer', () => {
    afterEach(() => mock.restore());

    const requests: [string, () => Promise<unknown>][] = [
        ['through Eden', async () => Promise.reject(new AppError(await homeApi({ ownerId: 'u1' }).size.get()))],
        ['through better-auth', () => authClient.getSession()],
        ['through a plain fetch', () => fetchImportBlob('http://localhost/file')],
    ];

    test.each(requests)("%s says the server can't be reached, and is worth another try", async (_how, request) => {
        spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
        const error = await request().catch((caught: unknown) => caught);
        expect(getErrorMessage(error)).toBe("Can't reach the server");
        expect(isRefusal(error)).toBe(false);
    });

    test('a request its caller aborted keeps its own error', async () => {
        const aborted = new DOMException('The operation was aborted.', 'AbortError');
        spyOn(globalThis, 'fetch').mockRejectedValue(aborted);
        expect(await fetchImportBlob('http://localhost/file').catch((caught: unknown) => caught)).toBe(aborted);
    });
});

// A refusal is the server's settled no, such as deleting the organization's default team: asking again gets the same
// answer. A conflict, a busy server or a lost connection may go through on another try.
test('a refusal is a 400, 403, 404, 422 or 423, and nothing a retry could change', () => {
    const withStatus = (status: number) => new AppError({ error: { status, value: 'No' }, status });
    expect([400, 403, 404, 422, 423].filter((status) => !isRefusal(withStatus(status)))).toEqual([]);
    expect([409, 429, 500, 503].map((status) => isRefusal(withStatus(status)))).toEqual([false, false, false, false]);
    expect(isRefusal(new Error('Failed to fetch'))).toBe(false);
});
