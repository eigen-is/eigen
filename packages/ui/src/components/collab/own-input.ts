// What ends following someone: the user scrolls, presses or types anywhere in the window, since a side panel or the find
// bar moves the view too. It listens to the input itself, because a scroll event looks the same for the user's wheel
// and for the movement of Follow. useFollow calls it while it follows. The pictures and the bar, which carry FOLLOW_UI,
// don't count, except for Esc.

export const FOLLOW_UI = { 'data-follow-ui': '' };

// How long the wheel is quiet before it counts, since a trackpad keeps sending events after the fingers are off it.
const WHEEL_QUIET_MS = 200;
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta']);

// Calls back before anything in the window reacts to the input, until the returned function is called.
export function onOwnInput(stop: () => void): () => void {
    let lastWheel = Date.now();
    const followUi = ({ target }: Event) => (target instanceof Element ? target.closest('[data-follow-ui]') : null);

    const onPointerDown = (event: PointerEvent) => {
        if (!followUi(event)) stop();
    };
    const onWheel = (event: WheelEvent) => {
        const quietMs = Date.now() - lastWheel;
        lastWheel = Date.now();
        if (quietMs > WHEEL_QUIET_MS && !followUi(event)) stop();
    };
    const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
            // The open list of people closes on it.
            if (followUi(event)?.matches('[role="menu"]')) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            stop();
        } else if (!MODIFIER_KEYS.has(event.key) && !followUi(event)) stop();
    };

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('wheel', onWheel, { capture: true, passive: true });
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
        window.removeEventListener('pointerdown', onPointerDown, true);
        window.removeEventListener('wheel', onWheel, true);
        window.removeEventListener('keydown', onKeyDown, true);
    };
}
