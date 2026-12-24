// The WebDAV server of a Drive mount, which a computer opens as a network folder at /webdav/<ownerId>/<mountId>/.
// Each route signs the client in with an app password, reads the path and the headers its method needs, and hands them
// to that method's handler, such as handleGet or handleLock. The app mounts it beside the CalDAV and CardDAV routers.
// Nothing above a mount answers, so a client that walks up from its URL gets a 404.

import Elysia from 'elysia';
import { authenticateBasic } from '../auth/protocol-auth';
import { readBoundedBodyBytes } from '../core/http';
import { handleLock, handleUnlock } from './locks';
import { handleCopy, handleMove } from './move-copy';
import { decodeHref } from './path';
import { handleResourcePropfind } from './propfind';
import { handleProppatch } from './proppatch';
import { handleDelete, handleGet, handleMkcol, handlePut } from './resource';
import { MAX_XML_BODY_BYTES } from './xml';

// RFC 4918: a missing Depth means infinity.
function parseDepth(header: string | null): '0' | '1' | 'infinity' {
    return header === '0' || header === '1' ? header : 'infinity';
}

// Elysia leaves a wildcard param percent-encoded, and most clients end a folder's URL with a slash.
function pathStrFromParams(star: string | undefined): string {
    const rest = (star ?? '').replace(/\/+$/, '');
    return rest.length === 0 ? '/' : `/${decodeHref(rest)}`;
}

export const webdavRouter = new Elysia({ name: 'webdav', prefix: '/webdav' })
    .route('PROPFIND', '/:ownerId/:mountId', async ({ request, params }) => {
        const user = await authenticateBasic(request);
        const depth = parseDepth(request.headers.get('Depth'));
        return handleResourcePropfind({
            user,
            ownerId: params.ownerId,
            mountId: params.mountId,
            pathStr: '/',
            depth,
            body: await readBoundedBodyBytes(request, MAX_XML_BODY_BYTES),
        });
    })
    .route('PROPFIND', '/:ownerId/:mountId/*', async ({ request, params }) => {
        const user = await authenticateBasic(request);
        const depth = parseDepth(request.headers.get('Depth'));
        return handleResourcePropfind({
            user,
            ownerId: params.ownerId,
            mountId: params.mountId,
            pathStr: pathStrFromParams(params['*']),
            depth,
            body: await readBoundedBodyBytes(request, MAX_XML_BODY_BYTES),
        });
    })
    .route('GET', '/:ownerId/:mountId/*', async ({ request, params }) => {
        const user = await authenticateBasic(request);
        return handleGet({
            user,
            ownerId: params.ownerId,
            mountId: params.mountId,
            pathStr: pathStrFromParams(params['*']),
            rangeHeader: request.headers.get('Range'),
            ifMatch: request.headers.get('If-Match'),
            ifNoneMatch: request.headers.get('If-None-Match'),
        });
    })
    .route('PUT', '/:ownerId/:mountId/*', async ({ request, params }) => {
        const user = await authenticateBasic(request);
        const len = request.headers.get('Content-Length');
        return handlePut({
            user,
            ownerId: params.ownerId,
            mountId: params.mountId,
            pathStr: pathStrFromParams(params['*']),
            body: request.body,
            contentLength: len ? Number(len) : null,
            ifMatch: request.headers.get('If-Match'),
            ifNoneMatch: request.headers.get('If-None-Match'),
            ifHeader: request.headers.get('If'),
        });
    })
    .route('MKCOL', '/:ownerId/:mountId/*', async ({ request, params }) => {
        const user = await authenticateBasic(request);
        const len = Number(request.headers.get('Content-Length') ?? 0);
        return handleMkcol({
            user,
            ownerId: params.ownerId,
            mountId: params.mountId,
            pathStr: pathStrFromParams(params['*']),
            contentLength: len,
            ifHeader: request.headers.get('If'),
        });
    })
    .route('DELETE', '/:ownerId/:mountId/*', async ({ request, params }) => {
        const user = await authenticateBasic(request);
        return handleDelete({
            user,
            ownerId: params.ownerId,
            mountId: params.mountId,
            pathStr: pathStrFromParams(params['*']),
            ifHeader: request.headers.get('If'),
        });
    })
    .route('MOVE', '/:ownerId/:mountId/*', async ({ request, params }) => {
        const user = await authenticateBasic(request);
        return handleMove({
            user,
            ownerId: params.ownerId,
            mountId: params.mountId,
            pathStr: pathStrFromParams(params['*']),
            requestUrl: request.url,
            destinationHeader: request.headers.get('Destination'),
            overwrite: (request.headers.get('Overwrite') ?? 'T').toUpperCase() !== 'F',
            ifHeader: request.headers.get('If'),
        });
    })
    .route('COPY', '/:ownerId/:mountId/*', async ({ request, params, server }) => {
        const user = await authenticateBasic(request);
        // A deep copy stays silent until it lands, longer than the server's idle timeout.
        server?.timeout(request, 0);
        return handleCopy({
            user,
            ownerId: params.ownerId,
            mountId: params.mountId,
            pathStr: pathStrFromParams(params['*']),
            requestUrl: request.url,
            destinationHeader: request.headers.get('Destination'),
            overwrite: (request.headers.get('Overwrite') ?? 'T').toUpperCase() !== 'F',
            ifHeader: request.headers.get('If'),
            depth: parseDepth(request.headers.get('Depth')),
        });
    })
    .route('PROPPATCH', '/:ownerId/:mountId/*', async ({ request, params }) => {
        const user = await authenticateBasic(request);
        return handleProppatch({
            user,
            ownerId: params.ownerId,
            mountId: params.mountId,
            pathStr: pathStrFromParams(params['*']),
            body: await readBoundedBodyBytes(request, MAX_XML_BODY_BYTES),
            ifHeader: request.headers.get('If'),
        });
    })
    .route('LOCK', '/:ownerId/:mountId/*', async ({ request, params }) => {
        const user = await authenticateBasic(request);
        return handleLock({
            user,
            ownerId: params.ownerId,
            mountId: params.mountId,
            pathStr: pathStrFromParams(params['*']),
            body: await readBoundedBodyBytes(request, MAX_XML_BODY_BYTES),
            timeoutHeader: request.headers.get('Timeout'),
            ifHeader: request.headers.get('If'),
            depthHeader: request.headers.get('Depth'),
        });
    })
    .route('UNLOCK', '/:ownerId/:mountId/*', async ({ request, params }) => {
        const user = await authenticateBasic(request);
        return handleUnlock({
            user,
            ownerId: params.ownerId,
            mountId: params.mountId,
            pathStr: pathStrFromParams(params['*']),
            lockTokenHeader: request.headers.get('Lock-Token'),
        });
    });
