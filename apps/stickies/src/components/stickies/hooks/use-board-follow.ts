// Following someone on a Stickies board, and being followed. It hands the board's view to the shared Follow, sends this
// tab's mouse and says where the followed person's arrow is. It keeps which card is open here, which Follow opens and
// closes with theirs. While you follow, the board doesn't snap to its columns or scroll smoothly by itself, since that
// works against Follow, which moves it a bit in each frame. The board calls it.

import type { Follow } from '@workspace/ui/components/collab';
import { useFollow, useFollowMouse } from '@workspace/ui/components/collab';
import type { RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';
import type { WebsocketProvider } from 'y-websocket';
import { boardView } from '../board-view';

type BoardFollowArgs = Omit<Parameters<typeof boardView>[0], 'myState' | 'cardRef'> & {
    provider: WebsocketProvider | null;
    openCardId: string | undefined;
};

type BoardFollow = {
    follow: Follow;
    // Whether the board snaps to its columns and scrolls smoothly.
    snaps: boolean;
    mouseHandlers: ReturnType<typeof useFollowMouse>;
    placeMouse: ReturnType<typeof boardView>['placeMouse'];
};

export function useBoardFollow({ provider, openCardId, ...args }: BoardFollowArgs): BoardFollow {
    const myState = () => provider?.awareness.getLocalState();
    const cardRef = useRef(openCardId);
    const { view, mouseAt, placeMouse } = boardView({ ...args, myState, cardRef });
    const follow = useFollow(provider, view);
    // While you follow, only Follow writes it, so a card you close with back stays closed.
    useEffect(() => {
        if (!follow.follows) cardRef.current = openCardId;
    }, [follow.follows, openCardId]);
    const mouseHandlers = useFollowMouse(provider, follow.publishes, mouseAt);
    const snaps = useSnapAfterFollow(args.scrollerRef, follow);
    return { follow, snaps, mouseHandlers, placeMouse };
}

// A smaller screen can stand between two columns when Follow ends. The snap would then slide the board under the click
// that ended it, so it comes back with the user's own next scroll of the board.
function useSnapAfterFollow(scrollerRef: RefObject<HTMLElement | null>, { follows, onFrame }: Follow): boolean {
    const [loose, setLoose] = useState(false);
    // Where Follow left the board, since the scroll event of its last step can come in after it ended.
    const leftRef = useRef(0);

    useEffect(() => {
        const scroller = scrollerRef.current;
        if (!scroller) return;
        if (follows) {
            setLoose(true);
            return onFrame(() => {
                leftRef.current = scroller.scrollLeft;
            });
        }
        if (!loose) return;
        const onScroll = () => {
            if (Math.abs(scroller.scrollLeft - leftRef.current) >= 1) setLoose(false);
        };
        // The wheel that ended Follow may have scrolled already.
        onScroll();
        scroller.addEventListener('scroll', onScroll);
        return () => scroller.removeEventListener('scroll', onScroll);
    }, [scrollerRef, follows, onFrame, loose]);

    return !follows && !loose;
}
