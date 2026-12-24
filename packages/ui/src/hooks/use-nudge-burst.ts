// Makes a run of arrow-key nudges one undo step, for a host such as the canvas or the image cropped on a sheet. The host
// holds its undo step open as a drag does, and the run ends at any other key, a press or a lost window, so the edit that
// follows is a step of its own.

import { useEffect, useMemo } from 'react';

// `hold` opens the step and returns its release. It is stable, since a new one ends the run. The answer is called before
// each nudge.
export function useNudgeBurst(hold: () => () => void): () => void {
    const burst = useMemo(() => createNudgeBurst(hold), [hold]);
    // In the capture phase, ahead of the host's own handlers, so the edit that ends a run is sealed off from it by the
    // time it writes.
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (endsNudgeBurst(e.key)) burst.end();
        };
        document.addEventListener('keydown', onKeyDown, true);
        document.addEventListener('pointerdown', burst.end, true);
        window.addEventListener('blur', burst.end);
        return () => {
            document.removeEventListener('keydown', onKeyDown, true);
            document.removeEventListener('pointerdown', burst.end, true);
            window.removeEventListener('blur', burst.end);
            burst.end();
        };
    }, [burst]);
    return burst.begin;
}

const BURST_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Shift', 'Meta', 'Control', 'Alt']);

export const endsNudgeBurst = (key: string): boolean => !BURST_KEYS.has(key);

export function createNudgeBurst(hold: () => () => void): { begin: () => void; end: () => void } {
    let release: (() => void) | null = null;
    return {
        begin: () => {
            release ??= hold();
        },
        end: () => {
            release?.();
            release = null;
        },
    };
}
