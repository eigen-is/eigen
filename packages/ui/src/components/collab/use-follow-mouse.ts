// Sends where this tab's mouse is on the document to the people who follow it, for an editor that shares no mouse
// otherwise, such as a sheet. The canvas editors send theirs to everyone. The editor spreads the handlers on the element
// that holds its content, margins included, and names the place under the mouse. FollowedPointer is the other end.

import type { PointerEvent } from 'react';
import { useEffect, useEffectEvent, useRef } from 'react';
import type { WebsocketProvider } from 'y-websocket';
import { useThrottledAwarenessField } from './use-throttled-awareness-field';

const MOUSE_THROTTLE_MS = 50;

type MouseHandlers = { onPointerMove: (event: PointerEvent) => void; onPointerLeave: () => void };

export function useFollowMouse<M>(
    provider: WebsocketProvider | null,
    // Follow's, so a mouse that nobody watches costs nothing.
    publishes: boolean,
    // The thing under a point of the window and the spot from there, as plain data, never pixels of this screen.
    mouseAt: (clientX: number, clientY: number) => M | null,
): MouseHandlers {
    const send = useThrottledAwarenessField<M>(provider, 'mouse', MOUSE_THROTTLE_MS);
    const lastRef = useRef<{ x: number; y: number } | null>(null);
    const sendLast = useEffectEvent(() => {
        if (lastRef.current) send(mouseAt(lastRef.current.x, lastRef.current.y));
    });

    // A mouse that rests while someone starts to follow shows at once.
    useEffect(() => {
        if (!publishes) return;
        sendLast();
        return () => send(null);
    }, [publishes, send]);

    return {
        onPointerMove: ({ clientX, clientY }) => {
            lastRef.current = { x: clientX, y: clientY };
            if (publishes) send(mouseAt(clientX, clientY));
        },
        onPointerLeave: () => {
            lastRef.current = null;
            if (publishes) send(null);
        },
    };
}
