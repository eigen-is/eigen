// The own pixel size of pictures already on screen, for an edit that needs their ratio, such as Reset image, since a
// document stores only the box a picture is drawn in. The browser has the pictures cached by then, so the answer comes
// a moment after the first render.

import type { ImageSize } from '@workspace/lib/vector';
import { useEffect, useState } from 'react';
import { readImageSizeFromUrl } from '../components/media/read-image-size';

// By URL. One that is still loading, or whose size can't be read, is absent.
export function useImageSizes(urls: readonly string[]): ReadonlyMap<string, ImageSize> {
    const [sizes, setSizes] = useState<ReadonlyMap<string, ImageSize>>(new Map());
    // Callers build the list anew each render, so the effect follows its text.
    const key = urls.join('\n');
    useEffect(() => {
        if (key === '') return;
        let current = true;
        for (const url of new Set(key.split('\n'))) {
            readImageSizeFromUrl(url).then((size) => {
                if (current && size) setSizes((known) => new Map(known).set(url, size));
            });
        }
        return () => {
            current = false;
        };
    }, [key]);
    return sizes;
}
