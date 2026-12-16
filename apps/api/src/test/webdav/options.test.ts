import { describe, expect, test } from 'bun:test';
import { app } from '../setup';

describe('WebDAV OPTIONS', () => {
    test('advertises DAV: 1, 2 capability', async () => {
        const res = await app.handle(new Request('http://localhost/webdav/', { method: 'OPTIONS' }));
        expect(res.status).toBe(204);
        expect(res.headers.get('DAV')).toBe('1, 2');
        expect(res.headers.get('Allow')).toBe(
            'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, PROPPATCH, MKCOL, MOVE, COPY, LOCK, UNLOCK',
        );
    });
});
