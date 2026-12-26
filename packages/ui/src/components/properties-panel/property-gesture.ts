// How a properties panel's writes become undo steps. A control that writes on every change, such as a slider per drag
// frame or a number field per keystroke, holds one gesture open until its commit, so ⌘Z reverts the whole edit, and a
// discrete op, such as a canvas element op, is sealed into a step of its own. The host, such as the canvas, supplies
// the gesture and its undo history through context, since only it knows its undo stack.

import { undoChord } from '@workspace/ui/lib/undoChord';
import type { KeyboardEvent } from 'react';
import { createContext, useCallback, useContext, useEffect, useRef } from 'react';
import type * as Y from 'yjs';

// Opens one undo step and returns its release.
type BeginGesture = () => () => void;

// Without a host gesture every write stands alone, as over an undo stack that has no hold to offer.
const NO_GESTURE: BeginGesture = () => () => {};

export const PropertyGestureContext = createContext<BeginGesture>(NO_GESTURE);

// ⌘Z in a field with nothing unwritten runs the host's undo, not the browser's, which in a field that writes as the user
// types would write the text back a character at a time. A host whose undo hotkey already fires in fields gives none.
export type PropertyHistory = { undo: () => void; redo: () => void };

export const PropertyHistoryContext = createContext<PropertyHistory | null>(null);

// The hold is released on unmount too: a control unmounted mid-edit, by Escape or a peer's delete, would otherwise
// leave it open, and every later edit would merge into that one step.
export function useHeldGesture(): {
    hold: () => void;
    end: () => void;
    // Whether the key was an undo chord, so the field drops its draft and shows what the undo left.
    undoKey: (e: KeyboardEvent) => boolean;
} {
    const beginGesture = useContext(PropertyGestureContext);
    const history = useContext(PropertyHistoryContext);
    const release = useRef<(() => void) | null>(null);

    const hold = useCallback(() => {
        release.current ??= beginGesture();
    }, [beginGesture]);
    const end = useCallback(() => {
        release.current?.();
        release.current = null;
    }, []);
    useEffect(() => end, [end]);
    const undoKey = useCallback(
        (e: KeyboardEvent) => {
            const chord = undoChord(e.nativeEvent);
            if (!chord) return false;
            end();
            if (history) {
                e.preventDefault();
                history[chord]();
            }
            return true;
        },
        [end, history],
    );

    return { hold, end, undoKey };
}

// Y.UndoManager merges everything inside its capture window, so a discrete op seals on both sides to be one step: no
// nudge just before it and nothing after it joins its step.
export function sealed<T>(undoManager: Y.UndoManager | null, op: () => T): T {
    // A gesture is holding the window open (holdCapture), and it owns the step: sealing a write inside
    // it would split one typed number into a step per digit.
    if (undoManager?.captureTimeout === Number.POSITIVE_INFINITY) return op();
    undoManager?.stopCapturing();
    const result = op();
    undoManager?.stopCapturing();
    return result;
}

// Y.UndoManager merges only writes within captureTimeout of each other, so a slow drag would split into several steps:
// the window is held open for the gesture instead. The release may run more than once, as a commit and then an unmount.
export function holdCapture(undoManager: Y.UndoManager | null): () => void {
    if (!undoManager) return () => {};
    const previous = undoManager.captureTimeout;
    // An outer hold stays in charge: restoring its Infinity would leave the window open forever.
    if (previous === Number.POSITIVE_INFINITY) return () => {};
    undoManager.stopCapturing();
    undoManager.captureTimeout = Number.POSITIVE_INFINITY;
    let released = false;
    return () => {
        if (released) return;
        released = true;
        undoManager.captureTimeout = previous;
        undoManager.stopCapturing();
    };
}
