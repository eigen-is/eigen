import { describe, expect, spyOn, test } from 'bun:test';
import { APIError } from 'better-auth/api';
import { Elysia, t } from 'elysia';
import { handleApiError, isOutOfMemory } from '../../lib/core/errors';

const app = new Elysia()
    .onError(handleApiError)
    .get('/abandoned', () => {
        throw new DOMException('The operation was aborted.', 'AbortError');
    })
    .get('/broken', () => {
        throw new Error('disk on fire');
    })
    .get('/auth-busy', () => {
        throw new APIError('CONFLICT', { message: 'Home is busy' });
    })
    .get('/auth-broken', () => {
        throw new APIError('BAD_GATEWAY', { message: 'Unable to reach idp.internal:8443' });
    })
    .get('/page', ({ query }) => query.size, { query: t.Object({ size: t.Integer() }) });

describe('handleApiError', () => {
    test('a caller who left mid-wait is a quiet 499, not a logged 500', async () => {
        const logged = spyOn(console, 'error').mockImplementation(() => {});
        try {
            const res = await app.handle(new Request('http://eigen/abandoned'));
            expect(res.status).toBe(499);
            expect(logged).not.toHaveBeenCalled();

            const broken = await app.handle(new Request('http://eigen/broken'));
            expect(broken.status).toBe(500);
            expect(logged).toHaveBeenCalledTimes(1);
        } finally {
            logged.mockRestore();
        }
    });

    test("better-auth's error keeps its status, and a server error's words stay in the log", async () => {
        const logged = spyOn(console, 'error').mockImplementation(() => {});
        try {
            const busy = await app.handle(new Request('http://eigen/auth-busy'));
            expect([busy.status, await busy.text()]).toEqual([409, 'Home is busy']);
            expect(logged).not.toHaveBeenCalled();

            const broken = await app.handle(new Request('http://eigen/auth-broken'));
            expect([broken.status, await broken.text()]).toEqual([502, 'Internal server error']);
            expect(logged).toHaveBeenCalledTimes(1);
        } finally {
            logged.mockRestore();
        }
    });

    test('a schema without a message of its own answers the details as JSON', async () => {
        const res = await app.handle(new Request('http://eigen/page?size=big'));
        expect([res.status, res.headers.get('content-type')]).toEqual([422, 'application/json']);
        expect(await res.json()).toMatchObject({ type: 'validation', on: 'query', property: '/size' });
    });
});

// JSC's own words for every allocation it can refuse with a throw: ArrayBuffers, strings past their length, JSON, zlib.
describe('isOutOfMemory', () => {
    test.each([
        [new RangeError('Out of memory'), true],
        [new RangeError('Out of memory: string too long'), true],
        [new RangeError('Maximum call stack size exceeded.'), false],
        [new RangeError('Invalid array length'), false],
        [new Error('Out of memory'), false],
        ['Out of memory', false],
    ])('%p is %p', (error, expected) => {
        expect(isOutOfMemory(error)).toBe(expected);
    });
});
