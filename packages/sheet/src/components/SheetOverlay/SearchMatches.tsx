// The find bar's matches on the current sheet, drawn over the grid in one pane: the active match always, and the other
// matches only in the lines the pane shows, as a find can match a million cells. The list is picked again only when the
// matches, the lines in view or the active match change, so a scroll tick within the same lines or a keystroke reuses it.

import { cn } from '@workspace/ui/lib/utils';
import { isEqual } from 'es-toolkit';
import { useContext, useLayoutEffect, useMemo, useState } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import type { OverlayRegionSpec, SearchHighlight } from '../../state';
import { colLocation, rangeBox, rowLocation } from '../../state';

type Props = Omit<OverlayRegionSpec, 'pane' | 'clip'>;

type Lines = { top: number; bottom: number; left: number; right: number };

// Lines can be sized down to a pixel, so a pane can show more cells than a render that follows a scroll can draw.
const MOST_DRAWN = 1000;

// With no matches nothing follows the scroll.
export function SearchMatches(pane: Props) {
    const searching = useWorkbook((c) => !!c.searchActive || !!c.searchHighlights?.length);
    return searching ? <MatchesInView {...pane} /> : null;
}

function MatchesInView({ left, top, width, height, fixedLeft, fixedTop }: Props) {
    const { refs } = useContext(WorkbookContext);
    const visibledatarow = useWorkbook((c) => c.visibledatarow);
    const visibledatacolumn = useWorkbook((c) => c.visibledatacolumn);
    const currentSheetId = useWorkbook((c) => c.currentSheetId);
    const searchActive = useWorkbook((c) => c.searchActive);
    const searchHighlights = useWorkbook((c) => c.searchHighlights);
    const [lines, setLines] = useState<Lines>();

    useLayoutEffect(() => {
        const follow = () => {
            const x = left + (fixedLeft ?? refs.globalCache.scrollLeft);
            const y = top + (fixedTop ?? refs.globalCache.scrollTop);
            const shown = {
                top: rowLocation(y, visibledatarow)[2],
                bottom: rowLocation(y + height, visibledatarow)[2],
                left: colLocation(x, visibledatacolumn)[2],
                right: colLocation(x + width, visibledatacolumn)[2],
            };
            setLines((was) => (isEqual(was, shown) ? was : shown));
        };
        follow();
        refs.globalCache.scrollListeners.add(follow);
        return () => {
            refs.globalCache.scrollListeners.delete(follow);
        };
    }, [refs.globalCache, left, top, width, height, fixedLeft, fixedTop, visibledatarow, visibledatacolumn]);

    const active = searchActive?.sheetId === currentSheetId ? searchActive : undefined;
    const drawn = useMemo(() => {
        const picked: SearchHighlight[] = active ? [active] : [];
        if (!lines) return picked;
        // The matches come row by row within each sheet, so the first one below the view ends this sheet's.
        for (const match of searchHighlights ?? []) {
            if (picked.length >= MOST_DRAWN) break;
            if (match.sheetId !== currentSheetId) continue;
            if (match.r > lines.bottom) break;
            const inView = match.r >= lines.top && match.c >= lines.left && match.c <= lines.right;
            if (inView && !(match.r === active?.r && match.c === active.c)) picked.push(match);
        }
        return picked;
    }, [searchHighlights, lines, currentSheetId, active]);

    return drawn.map((match) => {
        const rect = rangeBox({ visibledatarow, visibledatacolumn }, match.r, match.r, match.c, match.c);
        if (!rect) return null;
        return (
            <div
                key={`${match.r}_${match.c}`}
                className={cn(
                    'sheet-search-highlight eigen-search-match',
                    match === active && 'eigen-search-match-active',
                )}
                style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
            />
        );
    });
}
