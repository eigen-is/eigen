// How an editor's find controller tells the find bar that its document changed: at most once per interval while
// edits stream in, and once more after they stop. A debounce would wait forever while a collaborator types, and a
// publish per keystroke would draw the whole editor again per keystroke.

const REPUBLISH_INTERVAL_MS = 300;

export function republishThrottle(publish: () => void): { changed: () => void; cancel: () => void } {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let dirty = false;
    const tick = () => {
        if (!dirty) {
            timer = undefined;
            return;
        }
        dirty = false;
        publish();
        timer = setTimeout(tick, REPUBLISH_INTERVAL_MS);
    };
    return {
        changed: () => {
            dirty = true;
            timer ??= setTimeout(tick, REPUBLISH_INTERVAL_MS);
        },
        cancel: () => {
            clearTimeout(timer);
            timer = undefined;
            dirty = false;
        },
    };
}
