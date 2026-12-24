// What an editor tells useFollow about its own view, and how a follower's screen goes to it. A view names a place in
// the document, such as a cell or a box of a drawing, and never pixels, since two people have other windows and other
// zooms. Only the editor can turn that into pixels on this screen, so it hands over a FollowView, and ViewMover moves
// the screen there one frame at a time.

import { EasedPlace, farthest } from './eased-place';

// Where a screen stands. `at` is in pixels, such as the scroll of the page, or of each column of a board. `page` is
// what has no way in between, such as a slide or a sheet: another one is a switch, without movement.
export type Place = { page?: string; at: Readonly<Record<string, number>> };

// What the person moved last, which a smaller screen keeps in view: their mouse, or their text cursor, cell or card.
export type LastMoved = 'mouse' | 'cursor';

export type FollowView<V> = {
    // This tab's view, for its followers, as plain data. Null while it has no size, such as a hidden editor, and
    // always in an app that shares it in a field of its own, as Slides does its slide.
    read: (moved: LastMoved) => V | null;
    // The view in another tab's awareness state, or null for one that isn't right, since any client can send anything.
    parse: (state: Record<string, unknown>) => V | null;
    // Where that view is on this screen as it is laid out now, no further than the screen can scroll. Null when its
    // block, card, slide or sheet is gone, which leaves this screen where it is.
    resolve: (view: V) => Place | null;
    current: () => Place;
    // Puts this screen there. False when it can't leave the page it is on, which ends Follow.
    show: (place: Place) => boolean;
    // How far apart two places are in pixels on this screen, when the biggest difference in `at` doesn't say it.
    distance?: (from: Place['at'], to: Place['at']) => number;
    // The awareness field with this tab's text cursor, cell or card, to know what moved last.
    cursorField?: string;
};

const VIEW_SOFTNESS_MS = 90;
// A place further away than this is a jump first, or a long document would flash by.
const JUMP_SCREENS = 1.5;

export class ViewMover<V> {
    private readonly eased = new EasedPlace(VIEW_SOFTNESS_MS);
    // The view this screen moves to, or stands at.
    private aimed: V | null = null;

    public constructor(private readonly screenNow: () => FollowView<V> | null) {}

    // One frame. A view is resolved again in each, so a picture that loads late or a panel that opens needs no code of
    // its own: what only the layout moved goes along at once, and what the person moved is eased. False when the
    // screen can't go there.
    public step(view: V | null, dtMs: number): boolean {
        const { eased } = this;
        const screen = this.screenNow();
        if (!screen) return true;
        let to = this.aimed === null ? null : screen.resolve(this.aimed);
        if (to) eased.shift(to.at);
        if (view !== null && view !== this.aimed) {
            const next = screen.resolve(view);
            if (next) {
                this.aim(next, screen);
                this.aimed = view;
                to = next;
            }
        }
        if (!to) return true;

        const moved = eased.step(dtMs);
        const now = screen.current();
        // A browser keeps a scroll on whole device pixels, so a small difference is no reason to set it again.
        if (!moved && now.page === to.page && farthest(now.at, eased.at) <= 0.5) return true;
        return screen.show({ page: to.page, at: eased.at });
    }

    private aim(to: Place, screen: FollowView<V>): void {
        const { eased } = this;
        const now = screen.current();
        if (now.page !== to.page) {
            eased.rest(to.at);
            return;
        }
        if (this.aimed === null) eased.rest(now.at);
        eased.aim(to.at);
        const distance = (screen.distance ?? farthest)(eased.at, to.at);
        const near = JUMP_SCREENS * window.innerHeight;
        if (distance > near) eased.skip(1 - near / distance);
    }
}

// How far a smaller screen scrolls along one axis to show what the person moved last, which takes `from` to `to` in the
// same pixels. `scroll` puts the corner of the view at the corner of the screen, and it stays when that shows it.
export function scrollToShow(scroll: number, size: number, from: number, to: number): number {
    return Math.max(scroll, Math.min(from, to - size));
}
