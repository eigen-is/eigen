// The one Elysia app behind the API: every router, mounted together with what all of them share, such
// as CORS, rate limits, the error handler and the WebSocket options. The server listens with it, tests
// send requests to it directly, and its type is what the Eden clients are built from.

import cors from '@elysiajs/cors';
import { serverTiming } from '@elysiajs/server-timing';
import { RATE_LIMIT_PER_MINUTE } from '@workspace/lib/constants/rate-limit';
import { EXPORT_SUMMARY_HEADER } from '@workspace/lib/types/drive-convert';
import Elysia from 'elysia';
import { rateLimit } from 'elysia-rate-limit';
import { clientIpKey } from './lib/auth/access';
import { auth, getTrustedOrigins } from './lib/auth/auth';
import { caldavRouter } from './lib/caldav/caldav-router';
import { carddavRouter } from './lib/carddav/carddav-router';
import { isProduction } from './lib/config/env';
import { ApiError, handleApiError, payloadTooLarge } from './lib/core/errors';
import { webdavRouter } from './lib/webdav/webdav-router';
import { betterAuth } from './routes/auth';
import { backupRouter } from './routes/backup';
import { calendarRouter } from './routes/calendar';
import { chatRouter } from './routes/chat';
import { collabRouter } from './routes/collab';
import { contactsRouter } from './routes/contacts';
import { demoRouter } from './routes/demo';
import { driveRouter } from './routes/drive';
import { driveContentRouter } from './routes/drive-content';
import { driveListingsRouter } from './routes/drive-listings';
import { driveSharingRouter } from './routes/drive-sharing';
import { editorRouter } from './routes/editor';
import { guestAuthRouter } from './routes/guest-auth';
import { homeRouter } from './routes/home';
import { internalRouter } from './routes/internal';
import { mailRouter } from './routes/mail';
import { metricsRouter } from './routes/metrics';
import { notificationRouter } from './routes/notification';
import { publicRouter } from './routes/public';
import { scimErrorAnswer, scimRouter } from './routes/scim';
import { searchRouter } from './routes/search';
import { serverBackupRouter } from './routes/server-backup';
import { settingsRouter } from './routes/settings';
import { setupRouter } from './routes/setup';
import { spaceRouter } from './routes/space';
import { sseRouter } from './routes/sse';
import { ssoProvidersRouter } from './routes/sso-providers';
import { teamRouter } from './routes/team';
import { usersRouter } from './routes/users';
import { waitlistRouter } from './routes/waitlist';
import { setLoopLabel } from './utils/loop-lag';

const SLOW_REQUEST_MS = 200;
const MAX_WS_FRAME_BYTES = 128 * 1024 * 1024;
// Elysia and better-auth parse a body on the event loop before any login check, so a stranger gets a limit that parses
// fast whatever the body holds.
const MAX_STRANGER_BODY_BYTES = 1024 * 1024;
const MAX_PARSED_BODY_BYTES = 32 * 1024 * 1024;
// Routes without a session login, or that may take over 32 MiB. Each reads its own body, except the delivery from the
// local mail server.
const OWN_BODY_LIMIT =
    /^(\w+ \/(webdav|dav|scim)(\/|$)|POST \/(mail\/deliver\/[^/]+|mail\/[^/]+\/message\/draft\/attachment|admin\/backup\/artifacts|drive\/[^/]+\/[^/]+\/file\/[^/]+(\/import)?)$)/;
// Per request: Elysia's store is shared, so concurrent requests would overwrite one start time.
const requestStarts = new WeakMap<Request, number>();

// /dav serves CalDAV and CardDAV, and a client trusts the account only once it sees the `addressbook` token. /webdav
// keeps its own headers, as REPORT and MKCALENDAR there would advertise verbs it lacks.
const DAV_CAPABILITY_HEADERS = {
    DAV: '1, 2, 3, calendar-access, addressbook',
    Allow: 'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, PROPPATCH, MKCOL, MOVE, COPY, LOCK, UNLOCK, REPORT, MKCALENDAR',
};
const WEBDAV_CAPABILITY_HEADERS = {
    DAV: '1, 2',
    Allow: 'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, PROPPATCH, MKCOL, MOVE, COPY, LOCK, UNLOCK',
};

export const app = new Elysia({
    // Bun's router matches the path as sent, `..` and all, where a hook reads it resolved: one could pass a check for
    // another route.
    systemRouter: false,
    // Elysia builds Bun's WebSocket handler from the root app's options only, and ignores them on a plugin such as
    // collabRouter.
    websocket: {
        perMessageDeflate: true,
        // Bun's 16 MB default counts the decoded frame, below a large workbook's whole-state update, which would close
        // the socket with code 1009.
        maxPayloadLength: MAX_WS_FRAME_BYTES,
        closeOnBackpressureLimit: true,
        // A whole-state sync, the largest frame Eigen sends, fits; a socket further behind has stopped reading.
        backpressureLimit: MAX_WS_FRAME_BYTES,
    },
})
    // serverTiming() leaks phase timings in response headers, so it is dev-only surface.
    .use((app) => (isProduction() ? app : app.use(serverTiming())))
    // Elysia reads the whole body of a HEAD to count it, while Bun sends a GET's answer to a HEAD without its body. It
    // stays the same Request: on a copy, server.timeout() and server.requestIP() do nothing.
    .onRequest(({ request }) => {
        if (request.method === 'HEAD') Object.defineProperty(request, 'method', { value: 'GET' });
    })
    // DAV clients read the capability headers off OPTIONS, which CORS would answer first.
    .onRequest(({ request }) => {
        if (request.method !== 'OPTIONS') return;
        const pathname = new URL(request.url).pathname;
        if (pathname.startsWith('/webdav')) {
            return new Response(null, { status: 204, headers: WEBDAV_CAPABILITY_HEADERS });
        }
        if (pathname.startsWith('/dav')) {
            return new Response(null, { status: 204, headers: DAV_CAPABILITY_HEADERS });
        }
    })
    .use(
        cors({
            origin: getTrustedOrigins(),
            methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
            credentials: true,
            allowedHeaders: ['Content-Type', 'Authorization', 'If-None-Match'],
            // The dev client is cross-origin, names a download from Content-Disposition, toasts an export's summary
            // and asks for a document's stored state again by its ETag.
            exposeHeaders: ['Content-Disposition', EXPORT_SUMMARY_HEADER, 'ETag'],
        }),
    )
    // CORS stops no form post and no WebSocket, so another site's page could use a person's login or sign them in to an
    // account of its own. DAV reads no cookie, and its clients may name an origin.
    .onRequest(({ request: { headers, method, url } }) => {
        // To a browser a name behind odd whitespace, such as the byte A0, is no __Host- name, so a sibling subdomain can
        // set it. A cookie that looks like ours and is not must never reach the sign-in.
        if (/[^\S\t ][\t ]*__Host-/.test(headers.get('cookie') ?? '')) {
            throw new ApiError(
                400,
                "Another site set a false login cookie. Clear this site's cookies and sign in again",
            );
        }
        const origin = headers.get('origin');
        if (origin === null || getTrustedOrigins().includes(origin)) return;
        if (!headers.has('upgrade') && ['GET', 'OPTIONS'].includes(method)) return;
        const { pathname } = new URL(url);
        if (pathname.startsWith('/webdav') || pathname.startsWith('/dav')) return;
        throw new ApiError(403, 'Only a page of this server may do this');
    })
    // By route, not by content type: Elysia guesses the parser from one letter of the type, so a made-up one is parsed too.
    .onRequest(async ({ request: { headers, method, url } }) => {
        const chunked = headers.has('transfer-encoding');
        const length = Number(headers.get('content-length'));
        if (!chunked && length <= MAX_STRANGER_BODY_BYTES) return;
        if (OWN_BODY_LIMIT.test(`${method} ${new URL(url).pathname}`)) return;
        // A chunked body names no size to check.
        if (chunked) throw new ApiError(411, 'Send the size of the body');
        if (length > MAX_PARSED_BODY_BYTES) throw payloadTooLarge();
        if (!(await auth.api.getSession({ headers }))) throw new ApiError(401, 'Unauthorized');
    })
    .use(
        rateLimit({
            duration: 60_000,
            max: RATE_LIMIT_PER_MINUTE,
            // Else the plugin gives a request back for every one refused, counted or not, and so lifts the limit.
            countFailedRequest: true,
            generator: (request, server) => clientIpKey(request, server),
            skip: (request) => {
                const path = new URL(request.url).pathname;
                // /p/avatar is public, cached and fetched in bulk. A 429 on the session check reads as signed out in
                // the app, and better-auth limits that route itself.
                return (
                    path === '/health' ||
                    path === '/auth/get-session' ||
                    path.startsWith('/sse/') ||
                    path.startsWith('/p/avatar/')
                );
            },
        }),
    )
    .onBeforeHandle(({ request, path }) => {
        requestStarts.set(request, Bun.nanoseconds());
        setLoopLabel(`${request.method} ${path}`);
    })
    .onAfterResponse(({ request, path, set }) => {
        const start = requestStarts.get(request);
        if (start === undefined) return;
        const ms = (Bun.nanoseconds() - start) / 1_000_000;
        if (ms > SLOW_REQUEST_MS) {
            console.warn(`[slow] ${request.method} ${path} ${ms.toFixed(1)}ms → ${set.status}`);
        }
    })
    .use(betterAuth)
    .use(setupRouter)
    .use(guestAuthRouter)

    .use(mailRouter)
    .use(contactsRouter)
    .use(calendarRouter)
    .use(teamRouter)
    .use(settingsRouter)
    .use(ssoProvidersRouter)
    .use(backupRouter)
    .use(serverBackupRouter)
    .use(waitlistRouter)
    .use(spaceRouter)
    .use(publicRouter)
    .use(usersRouter)
    .use(demoRouter)
    .use(driveRouter)
    .use(driveListingsRouter)
    .use(driveSharingRouter)
    .use(driveContentRouter)
    .use(homeRouter)
    .use(collabRouter)
    .use(chatRouter)
    .use(editorRouter)
    .use(notificationRouter)
    .use(searchRouter)
    .use(sseRouter)
    .use(internalRouter)
    .use(metricsRouter)
    .use(scimRouter)
    .use(caldavRouter)
    .use(carddavRouter)
    .use(webdavRouter)

    // Destructured, because Elysia reads which context keys a hook names, and a whole context makes it parse every body.
    .onError(({ error, code, set, request }) =>
        scimErrorAnswer({ set, request }, handleApiError({ error, code, set, request })),
    )
    .get('/', () => 'eigen|api>')
    .get('/health', () => 'OK');

export type App = typeof app;
