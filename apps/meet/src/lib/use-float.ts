// Float puts the call in a small window that stays on top of every program, through the browser's Document
// Picture-in-Picture. The call itself stays in its tab; only what is drawn moves. A browser without it, such as
// Safari, has no Float button.

import { useEffect, useState } from 'react';

export type Float = { body: HTMLElement | null; toggle: () => void };

export function useFloat(): Float | null {
    const [floating, setFloating] = useState<Window | null>(null);
    // Left behind, it would stay on top of everything, empty.
    useEffect(() => () => floating?.close(), [floating]);
    if (!('documentPictureInPicture' in window)) return null;

    const open = async () => {
        const opened = await window.documentPictureInPicture.requestWindow({ width: 360, height: 300 });
        // The small window starts empty, without the page's styles or theme.
        for (const style of document.querySelectorAll('style, link[rel="stylesheet"]')) {
            opened.document.head.append(style.cloneNode(true));
        }
        opened.document.documentElement.className = document.documentElement.className;
        opened.addEventListener('pagehide', () => setFloating(null));
        setFloating(opened);
    };

    return {
        body: floating?.document.body ?? null,
        toggle: () => (floating ? floating.close() : void open()),
    };
}
