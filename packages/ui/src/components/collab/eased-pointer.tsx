// The arrow of the person you follow, eased the way the view is and quicker, since an arrow that lags feels slow sooner
// than a page does. It stays on the content: what a scroll or a load moves takes the arrow along at once, and only the
// person's own moves are eased. The canvas's CursorLayer draws it for the peer it follows, and FollowedPointer for the
// editors that share no mouse otherwise.

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { CollabPointer } from './collab-pointer';
import { EasedPlace } from './eased-place';
import type { Follow } from './use-follow';

type PointerPlace = { x: number; y: number };

type EasedPointerProps<M> = {
    follow: Follow;
    // The mouse as the person sent it, the same object while it didn't move.
    mouse: M;
    // Where that is now in pixels of the layer the arrow is in. Null, such as for a card that is gone, hides it.
    place: (mouse: M) => PointerPlace | null;
    color: string;
    name: string;
};

const POINTER_SOFTNESS_MS = 35;

export function EasedPointer<M>({ follow, mouse, place, color, name }: EasedPointerProps<M>) {
    const ref = useRef<HTMLDivElement>(null);
    const [eased] = useState(() => new EasedPlace(POINTER_SOFTNESS_MS));
    const aimedRef = useRef<{ mouse: M } | null>(null);

    const step = useEffectEvent((dtMs: number) => {
        const arrow = ref.current;
        if (!arrow) return;
        const to = place(mouse);
        arrow.style.visibility = to ? '' : 'hidden';
        if (!to) {
            aimedRef.current = null;
            return;
        }
        if (aimedRef.current) {
            const was = aimedRef.current.mouse === mouse ? to : place(aimedRef.current.mouse);
            if (was) eased.shift(was);
            eased.aim(to);
        } else eased.rest(to);
        aimedRef.current = { mouse };
        eased.step(dtMs);
        arrow.style.transform = `translate(${eased.at.x}px, ${eased.at.y}px)`;
    });

    // Before the first frame the arrow is already where it points.
    useLayoutEffect(() => step(0), []);
    const { onFrame } = follow;
    useEffect(() => onFrame((dtMs) => step(dtMs)), [onFrame]);

    return (
        <div ref={ref} className="absolute top-0 left-0">
            <CollabPointer color={color} name={name} />
        </div>
    );
}
