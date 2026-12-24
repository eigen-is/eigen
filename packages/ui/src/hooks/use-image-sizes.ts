// The own pixel size of pictures already on screen, for an edit that needs their ratio, such as Reset image, since a
// document stores only the box a picture is drawn in. The browser has the pictures cached by then, so the answer comes
// a moment after the first render.

import type { ImageSize } from '@workspace/lib/vector';
import { useEffect, useState } from 'react';
import { readImageSizeFromUrl } from '../components/media/read-image-size';

// By URL. One that is still loading is absent, and one whose size can't be read, such as an SVG without one, is null.
export function useImageSizes(urls: readonly string[]): ReadonlyMap<string, ImageSize | null> {
    const [sizes, setSizes] = useState<ReadonlyMap<string, ImageSize | null>>(new Map());
    // Callers build the list anew each render, so the effect follows its text.
    const key = urls.join('\n');
    useEffect(() => {
        if (key === '') return;
        const read = [...new Set(key.split('\n'))].map(async (url) => [url, await readImageSizeFromUrl(url)] as const);
        Promise.all(read).then((entries) => setSizes((known) => new Map([...known, ...entries])));
    }, [key]);
    return sizes;
}
