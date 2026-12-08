// Holds the signed-in tab's one event stream from its user's own Home, and hands every event to
// handleSSEvent, which refreshes the queries the event names. The app's provider stack mounts it once.
// It reconnects with a growing delay after the stream closes on an HTTP error, refetches what is on screen
// once it is back, and tells the restart notice's store whether the stream is down.

import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@workspace/lib/auth';
import type { SSEvent } from '@workspace/lib/types/sse';
import { useEffect } from 'react';
import { getSSEEventsUrl } from '../../api';
import { reviveTimestamp } from '../../revive-timestamp';
import { readRestartNotice, setStreamDown } from '../restart-notice';
import { handleSSEvent } from '../sse-handlers';

const FIRST_RETRY_DELAY_MS = 1000;
const MAX_RETRY_DELAY_MS = 30_000;
// A server that announced its restart comes back within minutes, so the tab looks for it more often.
const MAX_RETRY_DELAY_MS_AFTER_NOTICE = 5000;

export function useSSE(): void {
    const { isAuthenticated, user } = useAuth();
    const queryClient = useQueryClient();
    const userId = user?.id;

    useEffect(() => {
        if (!isAuthenticated || !userId) return;

        const url = getSSEEventsUrl(userId);
        let eventSource: EventSource | null = null;
        let retryTimer: ReturnType<typeof setTimeout> | undefined;
        let retryDelay = FIRST_RETRY_DELAY_MS;
        let stopped = false;
        let opened = false;

        const connect = () => {
            if (stopped) return;

            const source = new EventSource(url, { withCredentials: true });
            eventSource = source;

            // Every domain missed its events while the stream was down. Only the active queries refetch.
            source.onopen = () => {
                retryDelay = FIRST_RETRY_DELAY_MS;
                setStreamDown(false);
                if (opened) void queryClient.invalidateQueries();
                opened = true;
            };

            source.onmessage = (message) => {
                try {
                    const event: SSEvent = JSON.parse(message.data, reviveTimestamp);
                    handleSSEvent(event, queryClient, userId);
                } catch (e) {
                    console.error('SSE event failed', e);
                }
            };

            source.onerror = () => {
                if (stopped) return;
                setStreamDown(true);
                // EventSource reconnects by itself after a network error, but not after an HTTP error such as a 502.
                if (source.readyState === EventSource.CLOSED) {
                    source.close();
                    const jitter = retryDelay * 0.2 * Math.random();
                    retryTimer = setTimeout(connect, retryDelay + jitter);
                    const maxDelay = readRestartNotice().notice ? MAX_RETRY_DELAY_MS_AFTER_NOTICE : MAX_RETRY_DELAY_MS;
                    retryDelay = Math.min(retryDelay * 2, maxDelay);
                }
            };
        };

        connect();

        return () => {
            stopped = true;
            clearTimeout(retryTimer);
            eventSource?.close();
        };
    }, [isAuthenticated, userId, queryClient]);
}
