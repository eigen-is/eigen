// Sends where this tab's mouse is on the document to the people who follow it, for an editor that shares no mouse
// otherwise, such as a sheet. The canvas editors send theirs to everyone. The editor spreads the handlers on the element
// that holds its content, margins included, and names the place under the mouse. The place is asked again while the mouse
// rests, since a scroll moves the content under it. FollowedPointer is the other end.

import type { Point } from '@workspace/lib/vector';
import type { PointerEvent } from 'react';
import { useEffectEvent, useLayoutEffect, useRef } from 'react';
import type { WebsocketProvider } from 'y-websocket';
import { FOLLOW_SEND_MS } from './use-follow';
import { useThrottledAwarenessField } from './use-throttled-awareness-field';

const MOUSE_THROTTLE_MS = 50;
const NOWHERE = JSON.stringify(null);

type MouseHandlers = { onPointerMove: (event: PointerEvent) => void; onPointerLeave: () => void };

export function useFollowMouse<M>(
    provider: WebsocketProvider | null,
    // Follow's, so a mouse that nobody watches costs nothing.
    publishes: boolean,
    // The thing under a point of the window and the spot from there, as plain data, never pixels of this screen.
    mouseAt: (clientX: number, clientY: number) => M | null,
): MouseHandlers {
    const send = useThrottledAwarenessField<M>(provider, 'mouse', MOUSE_THROTTLE_MS);
    const lastRef = useRef<Point | null>(null);
    const sentRef = useRef(NOWHERE);
    const share = () => {
        const last = lastRef.current;
        const place = last && mouseAt(last.x, last.y);
        const json = JSON.stringify(place);
        if (json === sentRef.current) return;
        sentRef.current = json;
        send(place);
    };
    const shareLast = useEffectEvent(share);

    // A mouse that rests while someone starts to follow shows at once. A layout effect, so its timer goes off just before
    // the one of useFollow, whose view depends on where the mouse is.
    useLayoutEffect(() => {
        if (!publishes) return;
        shareLast();
        const timer = setInterval(() => shareLast(), FOLLOW_SEND_MS);
        return () => {
            clearInterval(timer);
            sentRef.current = NOWHERE;
            send(null);
        };
    }, [publishes, send]);

    return {
        onPointerMove: ({ clientX, clientY }) => {
            lastRef.current = { x: clientX, y: clientY };
            if (publishes) share();
        },
        onPointerLeave: () => {
            lastRef.current = null;
            if (publishes) share();
        },
    };
}
