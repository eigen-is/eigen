// The canvas's colors are CSS variables: the grid's in ui's globals.css, where the chart Edit data grid reads them too,
// and the theme's. A canvas can't take var(), so they are read off the canvas element, inside the light-pinned
// .eigen-paper. A frame asks for them many times, for each pane, header and box it repaints, so the first read is kept
// until the frame's task ends, and the next frame sees a switched theme. A cell's own colors come from its look.

export type CanvasColors = {
    gridLine: string;
    headerBackground: string;
    headerText: string;
    cellText: string;
    freezeLine: string;
    appColor: string;
    mutedForeground: string;
    background: string;
    selectionHandle: string;
};

let cached: CanvasColors | undefined;

export function canvasColors(canvas: HTMLCanvasElement): CanvasColors {
    if (cached == null) {
        const style = getComputedStyle(canvas);
        const read = (name: string) => style.getPropertyValue(name).trim();
        cached = {
            gridLine: read('--sheet-grid-line'),
            headerBackground: read('--sheet-header-background'),
            headerText: read('--sheet-header-text'),
            cellText: read('--sheet-cell-text'),
            freezeLine: read('--sheet-freeze-line'),
            appColor: read('--app-sheets-color'),
            mutedForeground: read('--muted-foreground'),
            background: read('--background'),
            selectionHandle: read('--selection-handle'),
        };
        queueMicrotask(() => {
            cached = undefined;
        });
    }
    return cached;
}
