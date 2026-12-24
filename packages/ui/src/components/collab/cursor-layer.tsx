// Draws the collaborators over an object canvas, such as a drawing or a slide: a name-tagged pointer at each peer's
// cursor and a ring around each object they selected. A peer's ring is placed by the code that places your own
// selection, here the host's boxToStyle, and styled only by the shared ring class and label. No host computes a
// peer's box on a path of its own; the sheet grid places its peers' rings with its own selection code the same way.
// The arrow of the person you follow is eased; everyone else's is where they last sent it.

import { readNumberIn } from '@workspace/lib/guards';
import type { Box, Point } from '@workspace/lib/vector';
import { memo, useMemo, useRef } from 'react';
import type { WebsocketProvider } from 'y-websocket';
import { CollabPointer } from './collab-pointer';
import { EasedPointer } from './eased-pointer';
import { RemoteSelectionRing } from './remote-selection-ring';
import { useAwarenessPeers } from './use-awareness-peers';
import type { Follow } from './use-follow';

// The awareness fields this layer reads, of which each host writes a subset. A host's own fields, such as the frame a
// canvas peer is on, live in its own type that extends this one.
export type CursorPeerState = {
    user?: { name: string; color: string; userId?: string };
    cursor?: { x: number; y: number } | null;
    selection?: string[];
};

// A box in pixels, as CSS places it.
type BoxPx = { left: number; top: number; width: number; height: number };

type Peer = {
    clientId: number;
    name: string;
    color: string;
    cursor: { x: number; y: number } | null;
    selection: string[];
};

// Further than any drawing goes.
const FAR = 1e9;

type CursorLayerProps<S extends CursorPeerState> = {
    provider: WebsocketProvider | null;
    // Memoized by the host, so a cursor tick doesn't rebuild it.
    boxes: ReadonlyMap<string, Box>;
    // A scene box in container pixels: the seam the host's own selection chrome is placed by.
    boxToStyle: (box: Box) => BoxPx;
    // Hides a peer's cursor and rings, such as a peer on another slide.
    isPeerVisible?: (state: S) => boolean;
    follow: Follow;
};

// Mounted outside the host's zoom group, like its selection chrome. The awareness subscription lives here, so a peer's
// cursor tick re-renders this layer alone, never the host's scene.
export function CursorLayer<S extends CursorPeerState = CursorPeerState>({
    provider,
    boxes,
    boxToStyle,
    isPeerVisible,
    follow,
}: CursorLayerProps<S>) {
    const states = useAwarenessPeers<S>(provider);

    // An unchanged peer keeps its object, so the memoized PeerView skips it on another peer's tick.
    const prevPeers = useRef<Peer[]>([]);
    const peers = useMemo(() => {
        const prevById = new Map(prevPeers.current.map((p) => [p.clientId, p]));
        const next: Peer[] = [];
        for (const [clientId, s] of states) {
            if (!s.user) continue;
            if (isPeerVisible && !isPeerVisible(s)) continue;
            const built: Peer = {
                clientId,
                name: s.user.name,
                color: s.user.color,
                cursor: s.cursor ?? null,
                selection: s.selection ?? [],
            };
            const old = prevById.get(clientId);
            next.push(old && peerEqual(old, built) ? old : built);
        }
        prevPeers.current = next;
        return next;
    }, [states, isPeerVisible]);

    if (peers.length === 0) return null;

    return (
        <div className="pointer-events-none absolute inset-0 overflow-hidden">
            {peers.map((peer) => (
                <PeerView
                    key={peer.clientId}
                    peer={peer}
                    boxes={boxes}
                    boxToStyle={boxToStyle}
                    follow={peer.clientId === follow.watchedId ? follow : null}
                />
            ))}
        </div>
    );
}

const PeerView = memo(function PeerView({
    peer,
    boxes,
    boxToStyle,
    follow,
}: {
    peer: Peer;
    boxes: ReadonlyMap<string, Box>;
    boxToStyle: (box: Box) => BoxPx;
    // For the peer this tab follows.
    follow: Follow | null;
}) {
    const place = ({ x, y }: Point): Point => {
        const { left, top } = boxToStyle({ x, y, width: 0, height: 0, angle: 0 });
        return { x: left, y: top };
    };
    const placeFollowed = (mouse: Point) => {
        const x = readNumberIn(mouse.x, -FAR, FAR);
        const y = readNumberIn(mouse.y, -FAR, FAR);
        return x === null || y === null ? null : place({ x, y });
    };
    const cursor = peer.cursor && !follow ? place(peer.cursor) : null;
    return (
        <>
            {peer.selection.map((id) => {
                const box = boxes.get(id);
                if (!box) return null;
                return <RemoteSelectionRing key={id} box={box} boxToStyle={boxToStyle} color={peer.color} />;
            })}
            {follow && peer.cursor && (
                <EasedPointer
                    follow={follow}
                    mouse={peer.cursor}
                    place={placeFollowed}
                    color={peer.color}
                    name={peer.name}
                />
            )}
            {cursor && (
                <div className="absolute" style={{ left: cursor.x, top: cursor.y }}>
                    <CollabPointer color={peer.color} name={peer.name} />
                </div>
            )}
        </>
    );
});

function peerEqual(a: Peer, b: Peer): boolean {
    if (a.name !== b.name || a.color !== b.color) return false;
    if ((a.cursor?.x ?? null) !== (b.cursor?.x ?? null) || (a.cursor?.y ?? null) !== (b.cursor?.y ?? null))
        return false;
    if (a.selection.length !== b.selection.length) return false;
    for (let i = 0; i < a.selection.length; i++) if (a.selection[i] !== b.selection[i]) return false;
    return true;
}
