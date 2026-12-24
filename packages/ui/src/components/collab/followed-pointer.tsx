// The mouse of the person you follow, in an editor whose peers show no mouse otherwise, such as a sheet. It is a layer
// that fills the positioned element the editor puts it in, over what floats in the content, and the editor says where
// a mouse it was sent is there. useFollowMouse is the other end.

import { isRecord } from '@workspace/lib/guards';
import type { Point } from '@workspace/lib/vector';
import { useCallback } from 'react';
import type { WebsocketProvider } from 'y-websocket';
import { EasedPointer } from './eased-pointer';
import { useAwarenessValue } from './use-awareness-value';
import { readPerson } from './use-document-people';
import type { Follow } from './use-follow';

type FollowedPointerProps = {
    provider: WebsocketProvider | null;
    follow: Follow;
    // Where the mouse is in pixels of that layer. Any client can send anything, so a mouse that isn't right is null,
    // as is one on a thing that is gone.
    place: (mouse: Record<string, unknown>) => Point | null;
};

export function FollowedPointer({ provider, follow, place }: FollowedPointerProps) {
    const { watchedId } = follow;
    const read = useCallback(
        (peers: ReadonlyMap<number, unknown>) => {
            const state = watchedId === null ? null : peers.get(watchedId);
            const person = readPerson(state);
            if (!person || !isRecord(state) || !isRecord(state.mouse)) return null;
            return { mouse: state.mouse, name: person.name, color: person.color };
        },
        [watchedId],
    );
    const peer = useAwarenessValue(provider, read);
    if (!peer) return null;
    return (
        <div className="pointer-events-none absolute inset-0 z-30 overflow-hidden">
            <EasedPointer key={watchedId} follow={follow} place={place} {...peer} />
        </div>
    );
}
