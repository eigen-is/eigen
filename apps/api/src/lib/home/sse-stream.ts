// The event stream of one user's own Home, which the SSE route hands to a signed-in tab. It passes on every event
// the Home broadcasts and holds the Home, so the Home stays open while the tab is. When the Home closes anyway, such
// as for a restore or the shutdown, the stream ends and the browser reconnects to the next Home. It opens with the
// server's restart notice, or word that there is none, and the data epochs. A keepalive every 15 seconds keeps a proxy
// from closing it, sends the epochs again and ends the stream once its session is gone. A tab that stops reading is
// dropped, and catches up when it reconnects.

import type { SSEvent } from '@workspace/lib/types/sse';
import { sse } from 'elysia';
import { buildRestartNoticeEvent } from '../config/restart-notice';
import { getSessionUser } from '../user';
import type { Home } from './home';
import { buildDataEpochsEvent } from './sse-events';

// A named event with no data: the browser never dispatches it to onmessage, but its bytes keep a proxy awake.
const keepaliveItem = () => sse({ event: 'keepalive' });
const KEEPALIVE_INTERVAL_MS = 15_000;
// Far above a burst, which yields to the event loop every few hundred events, and at about 1 KB a mail row it holds a
// stalled tab to some 10 MB.
const MAX_BACKLOG = 10_000;

type StreamItem = SSEvent | ReturnType<typeof keepaliveItem>;

// Throws the Home's 503 when it is closing, so the route answers with it and the browser retries.
export function createSSEStream(home: Home, sessionId: string): ReadableStream<StreamItem> {
    const userId = home.user.id;
    let streamController: ReadableStreamDefaultController<StreamItem> | null = null;
    let keepalive: Timer | undefined;
    let releaseHome: (() => void) | undefined;
    let isClosed = false;

    // Runs once, whichever way the stream ends: the client leaves or stops reading, the Home closes, the session ends,
    // or a send fails.
    const teardown = () => {
        if (isClosed) return;
        isClosed = true;
        clearInterval(keepalive);
        home.unsubscribeSSE(send);
        releaseHome?.();
    };

    const send = (item: StreamItem) => {
        if (isClosed || streamController === null) return;
        try {
            streamController.enqueue(item);
        } catch {
            teardown();
            return;
        }
        // Bun stops pulling from a stalled socket, such as a sleeping laptop's, so the queue would grow until the
        // socket times out. An error drops the queue, where a close would keep it.
        if ((streamController.desiredSize ?? 0) < -MAX_BACKLOG) {
            teardown();
            streamController.error(new Error(`[SSE] ${userId} stopped reading its stream`));
        }
    };

    // On open and with every keepalive, so a tab hears a restore of another home it reads, such as a team's.
    const announceDataEpochs = () =>
        buildDataEpochsEvent(userId)
            .then(send)
            .catch((e) => console.error(`[SSE] Failed to announce data epochs for ${userId}:`, e));

    return new ReadableStream({
        start: (controller) => {
            streamController = controller;
            // Elysia calls cancel only when the client leaves, never when the stream closes itself, so the
            // teardown runs here first.
            const end = () => {
                if (isClosed) return;
                teardown();
                controller.close();
            };
            releaseHome = home.hold(end);
            home.subscribeSSE(send);
            send(keepaliveItem());
            // With none too, so a tab that reconnects to a restarted server drops the notice it held.
            send(buildRestartNoticeEvent());
            announceDataEpochs();

            keepalive = setInterval(() => {
                send(keepaliveItem());
                announceDataEpochs();
                getSessionUser(sessionId)
                    .then((user) => {
                        if (!user) end();
                    })
                    .catch((e) => console.error(`[SSE] Failed to read the session of ${userId}:`, e));
            }, KEEPALIVE_INTERVAL_MS);
        },
        cancel: teardown,
    });
}
