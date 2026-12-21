// One frozen pane's window in the overlay over the grid. The outer div sits at the pane's rect and clips, and the inner
// div puts the content origin back and follows the scroll on the pane's free axes, as the headers do. With no rect it
// only pins, unclipped, such as a popup that overflows its pane. Both let the pointer through, so only overlay children
// that turn pointer events back on, such as the fill handle, take a press.

import type React from 'react';
import { useContext, useLayoutEffect, useRef } from 'react';
import { WorkbookContext } from '../../context';
import type { OverlayRegionSpec } from '../../state';

type Props = Partial<Omit<OverlayRegionSpec, 'pane' | 'fixedLeft' | 'fixedTop'>> &
    Pick<OverlayRegionSpec, 'fixedLeft' | 'fixedTop'> & {
        children: React.ReactNode;
    };

export function OverlayRegion({
    left = 0,
    top = 0,
    width = 0,
    height = 0,
    clip = false,
    fixedLeft,
    fixedTop,
    children,
}: Props) {
    const { refs } = useContext(WorkbookContext);
    const contentRef = useRef<HTMLDivElement>(null);

    // Before paint, so a region that mounts or moves while the grid is scrolled never shows one unscrolled frame.
    useLayoutEffect(() => {
        const applyOffset = () => {
            if (contentRef.current) {
                const x = fixedLeft ?? refs.globalCache.scrollLeft;
                const y = fixedTop ?? refs.globalCache.scrollTop;
                contentRef.current.style.transform = `translate(${-x}px, ${-y}px)`;
            }
        };
        applyOffset();
        refs.globalCache.scrollListeners.add(applyOffset);
        return () => {
            refs.globalCache.scrollListeners.delete(applyOffset);
        };
    }, [refs.globalCache, fixedLeft, fixedTop]);

    return (
        <div
            style={{
                position: 'absolute',
                left,
                top,
                width,
                height,
                overflow: clip ? 'hidden' : 'visible',
                pointerEvents: 'none',
            }}
        >
            <div ref={contentRef} style={{ position: 'absolute', left: -left, top: -top, width: 0, height: 0 }}>
                {children}
            </div>
        </div>
    );
}
