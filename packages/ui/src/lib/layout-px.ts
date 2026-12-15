// Reads one of the layout's sizes from layout.css as a number, for code that places something around a column or a bar,
// such as a comment's jump to the text it is on. Call it at the event: a size can change with the window's width, and in
// dev the stylesheet loads after some modules.

// Only a size layout.css registers as a length answers in px.
type LayoutSize = '--app-toolbar-h' | '--app-gutter-y' | '--app-panel-w' | '--app-detail-w';

export function layoutPx(size: LayoutSize): number {
    return Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue(size));
}
