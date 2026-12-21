// Float puts the call in a small window that stays on top of every program, through the browser's Document
// Picture-in-Picture. The call itself stays in the call window; only what is drawn moves. A browser without it, such as
// Safari, has no Float button.

import { useState } from 'react';

declare global {
    interface Window {
        documentPictureInPicture?: { requestWindow: (size: { width: number; height: number }) => Promise<Window> };
    }
}

export type Float = { body: HTMLElement | null; toggle: () => void };

export function useFloat(): Float | null {
    const [floating, setFloating] = useState<Window | null>(null);
    const { documentPictureInPicture } = window;
    if (!documentPictureInPicture) return null;

    const open = async () => {
        const opened = await documentPictureInPicture.requestWindow({ width: 360, height: 300 });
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
