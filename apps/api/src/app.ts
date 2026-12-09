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
import { getTrustedOrigins } from './lib/auth/auth';
import { caldavRouter } from './lib/caldav/caldav-router';
import { carddavRouter } from './lib/carddav/carddav-router';
import { isProduction } from './lib/config/env';
import { handleApiError } from './lib/core/errors';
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
import { notificationRouter } from './routes/notification';
import { publicRouter } from './routes/public';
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

const SLOW_REQUEST_MS = 200;
// Per request: Elysia's store is shared, so concurrent requests would overwrite one start time.
const requestStarts = new WeakMap<Request, number>();

// The /dav tree serves both CalDAV and CardDAV: class-3, calendar-access + addressbook, REPORT, MKCALENDAR on
// top of WebDAV. Clients check for the `addressbook` token before trusting the account (sabre/Radicale shape).
// MKADDRESSBOOK is deliberately absent — one fixed book per user, we 403 it. Advertising REPORT/MKCALENDAR on
// /webdav would lie about supported verbs, so that tree keeps its own headers.
const DAV_CAPABILITY_HEADERS = {
    DAV: '1, 2, 3, calendar-access, addressbook',
    Allow: 'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, PROPPATCH, MKCOL, MOVE, COPY, LOCK, UNLOCK, REPORT, MKCALENDAR',
};
const WEBDAV_CAPABILITY_HEADERS = {
    DAV: '1, 2',
    Allow: 'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, PROPPATCH, MKCOL, MOVE, COPY, LOCK, UNLOCK',
};

export const app = new Elysia({
    // WebSocket server options MUST live on the root instance: Elysia builds
    // Bun.serve's `websocket` handler from `app.config.websocket` (+ listen
    // options) only — `websocket` config set on a `.use()`d plugin (e.g.
    // collabRouter) is silently ignored. perMessageDeflate only negotiates the
    // extension; Bun deflates just the frames sent with compress=true
    // (CollabDocument's sendFrame). `true` is the shared compressor, as a
    // dedicated one holds ~282 KB of zlib state per socket; no frame may end
    // the deflate stream (BFINAL), as Safari then drops the connection.
    websocket: {
        perMessageDeflate: true,
        // Bun's 16MB default is measured on the decoded frame — below the ~48MB
        // worst-case sheets snapshot sync, which would close the socket with code 1009.
        maxPayloadLength: 128 * 1024 * 1024,
    },
})
    // serverTiming() leaks phase timings in response headers, so it is dev-only surface.
    .use((app) => (isProduction() ? app : app.use(serverTiming())))
    // Handle CalDAV/WebDAV OPTIONS before CORS intercepts them — DAV clients need capability headers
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
    .use(
        rateLimit({
            duration: 60_000,
            max: RATE_LIMIT_PER_MINUTE,
            generator: (request, server) => clientIpKey(request, server),
            skip: (request) => {
                const path = new URL(request.url).pathname;
                // /p/avatar is public, cached and fetched in bulk. A 429 on the session check reads as signed out in
                // the app, and better-auth limits that route itself.
                return (
                    path === '/health' ||
                    path === '/auth/get-session' ||
                    path.endsWith('/events') ||
                    path.startsWith('/p/avatar/')
                );
            },
        }),
    )
    .onBeforeHandle(({ request }) => {
        requestStarts.set(request, Bun.nanoseconds());
    })
    .onAfterResponse(({ request, set }) => {
        const start = requestStarts.get(request);
        if (start === undefined) return;
        const ms = (Bun.nanoseconds() - start) / 1_000_000;
        if (ms > SLOW_REQUEST_MS) {
            console.warn(
                `[slow] ${request.method} ${new URL(request.url).pathname} ${ms.toFixed(1)}ms → ${set.status}`,
            );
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
    .use(caldavRouter)
    .use(carddavRouter)
    .use(webdavRouter)

    .onError(handleApiError)
    .get('/', () => 'eigen|api>')
    .get('/health', () => 'OK');

export type App = typeof app;
