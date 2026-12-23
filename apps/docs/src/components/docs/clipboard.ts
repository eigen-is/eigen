// The Docs editor's side of the clipboard. A copy or cut writes the eigen items other apps read beside ProseMirror's
// HTML and text, and a paste places the items it reads. The menus' Cut, Copy and Paste run through here too, so they
// reach the editor's own handlers as the keys do.

import type { Editor, JSONContent } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';
import { newChartSpecParts } from '@workspace/lib/charts';
import type { ClipboardBox } from '@workspace/lib/clipboard';
import {
    buildChartClipboardItem,
    buildImageClipboardItem,
    buildTextClipboardItem,
    clipboardTextItemHasContent,
    pasteFromClipboard,
    readClipboardBox,
    writeEigenClipboard,
} from '@workspace/lib/clipboard';
import { getFontName, readCssFontSize } from '@workspace/lib/constants/fonts';
import type { FigureAttrs, TitleType } from '@workspace/lib/docs/eigendoc';
import {
    chartBox,
    ITALIC_HEADING_LEVELS,
    ITALIC_HEADING_SELECTOR,
    isStoryNode,
    PAGE_NUMBER_TEXT,
    readChartAttrs,
    readEquation,
    readFigureAttrs,
} from '@workspace/lib/docs/eigendoc';
import type {
    EigenClipboardChartItem,
    EigenClipboardImageItem,
    EigenClipboardItem,
    EigenClipboardTextItem,
} from '@workspace/lib/types/clipboard';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DEFAULT_IMAGE_BOX, oneOf, TEXT_ALIGNS } from '@workspace/lib/vector';
import { pictureRatio } from './extensions/figure-crop';
import { textOutsideStories } from './extensions/story';

// A figure's box as drawn, in layout px: clientWidth, since a narrow viewport scales the page and the stored width
// lives in layout px. With nothing drawn yet it is the stored size.
function figureClipboardBox(view: EditorView, pos: number, { width, height }: FigureAttrs): ClipboardBox {
    const dom = view.nodeDOM(pos);
    // A cropped picture is laid out past its frame, so the frame is what is drawn.
    const box = dom instanceof HTMLElement ? dom.querySelector('.figure-crop, img') : null;
    const drawn = box && box.clientWidth > 0 && box.clientHeight > 0 ? box.clientWidth : null;
    const ratio =
        (width && height ? width / height : drawn && pictureRatio(view, pos)) ||
        DEFAULT_IMAGE_BOX.width / DEFAULT_IMAGE_BOX.height;
    const boxWidth = drawn ?? width ?? DEFAULT_IMAGE_BOX.width;
    return { width: boxWidth, height: boxWidth / ratio };
}

// The rendered box of the text blocks `from`..`to` spans: the widest, and their heights summed.
function textRunBox(view: EditorView, from: number, to: number): ClipboardBox {
    const box = { width: 0, height: 0 };
    view.state.doc.nodesBetween(from, to, (node, pos) => {
        if (!node.isTextblock) return true;
        const dom = view.nodeDOM(pos);
        if (dom instanceof HTMLElement) {
            box.width = Math.max(box.width, dom.clientWidth);
            box.height += dom.clientHeight;
        }
        return false;
    });
    return box;
}

// A chart node as another app reads it, its look included: what a copy writes and Download image draws.
export function chartClipboardItem(node: ProseMirrorNode): EigenClipboardChartItem | null {
    const attrs = readChartAttrs(node.attrs);
    return buildChartClipboardItem({ chart: node.attrs, box: chartBox(attrs), look: attrs });
}

// The eigen items a copy of `from`..`to` writes, in document order, the text between two figures or charts as one
// text item. With no figure and no chart it writes none, and the copy is ProseMirror's own.
function copiedClipboardItems(
    view: EditorView,
    from: number,
    to: number,
    resolveMediaPath: (name: string) => DrivePath | undefined,
): EigenClipboardItem[] {
    const items: EigenClipboardItem[] = [];
    let runFrom = from;
    const pushText = (runTo: number) => {
        const text = textOutsideStories(
            view.state.doc,
            runFrom,
            runTo,
            '\n',
            () => '',
            (leaf) => {
                if (leaf.type.name === 'equation') return readEquation(leaf.attrs).text;
                return leaf.type.name === 'pageNumber' ? PAGE_NUMBER_TEXT : '';
            },
        ).trim();
        if (text) items.push(buildTextClipboardItem({ text, box: textRunBox(view, runFrom, runTo) }));
    };
    // A story's text and images are no part of the sentence around its node: a paste elsewhere places them as one.
    const push = (pos: number, size: number, item: EigenClipboardItem) => {
        pushText(pos);
        runFrom = pos + size;
        items.push(item);
    };
    view.state.doc.nodesBetween(from, to, (node, pos) => {
        if (isStoryNode(node.type.name)) return false;
        if (node.type.name === 'chart') {
            const item = chartClipboardItem(node);
            if (item) push(pos, node.nodeSize, item);
            return;
        }
        if (node.type.name !== 'figure' || !node.attrs.mediaName) return;
        const mediaPath = resolveMediaPath(node.attrs.mediaName);
        if (!mediaPath) return;
        const attrs = readFigureAttrs(node.attrs);
        push(
            pos,
            node.nodeSize,
            buildImageClipboardItem({
                mediaName: node.attrs.mediaName,
                source: mediaPath,
                box: figureClipboardBox(view, pos, attrs),
                caption: node.attrs.caption || undefined,
                crop: attrs.crop ?? undefined,
                flipH: attrs.flipH ?? undefined,
                flipV: attrs.flipV ?? undefined,
            }),
        );
    });
    if (items.length > 0) pushText(to);
    return items;
}

// A menu pick has no clipboard event, so execCommand fires the one the keys fire. The browser sends it to the element
// holding the page's selection, which a read-only editor doesn't set, so it is set to the editor's first.
export const runClipboardCommand = (editor: Editor, command: 'copy' | 'cut') => {
    const { view } = editor;
    if (!view.editable) {
        const start = view.domAtPos(view.state.selection.from);
        const end = view.domAtPos(view.state.selection.to);
        document.getSelection()?.setBaseAndExtent(start.node, start.offset, end.node, end.offset);
    }
    document.execCommand(command);
    editor.commands.focus();
};

// A menu's Paste hands the clipboard to the editor's own paste, as ⌘V does.
export const pasteFromMenu = (editor: Editor) =>
    pasteFromClipboard((clipboardData) => {
        editor.commands.focus();
        const event = new ClipboardEvent('paste', { clipboardData });
        const html = clipboardData.getData('text/html');
        if (html) editor.view.pasteHTML(html, event);
        else editor.view.pasteText(clipboardData.getData('text/plain'), event);
    });

// Writes a copy's eigen items beside ProseMirror's own HTML and text. It runs before ProseMirror's handler, whose cut
// deletes the selection before a later listener could read it.
export function writeDocsClipboard(
    view: EditorView,
    event: ClipboardEvent,
    resolveMediaPath: (name: string) => DrivePath | undefined,
): boolean {
    const { selection } = view.state;
    const cut = event.type === 'cut';
    if (selection.empty || !event.clipboardData || (cut && !view.editable)) return false;
    const items = copiedClipboardItems(view, selection.from, selection.to, resolveMediaPath);
    // The first title and subtitle in the selection: a node's own look is the same for every node of its type.
    const titles = new Map<TitleType, number>();
    let upright = false;
    view.state.doc.nodesBetween(selection.from, selection.to, (node, pos, parent) => {
        if (node.type.name === 'title' || node.type.name === 'subtitle') {
            if (!titles.has(node.type.name)) titles.set(node.type.name, pos);
        } else if (
            parent?.type.name === 'heading' &&
            ITALIC_HEADING_LEVELS.has(parent.attrs['level']) &&
            node.marks.some((mark) => mark.type.name === 'italic')
        )
            upright = true;
    });
    if (items.length === 0 && titles.size === 0 && !upright) return false;

    const { dom, text } = view.serializeForClipboard(selection.content());
    for (const heading of dom.querySelectorAll(ITALIC_HEADING_SELECTOR)) {
        for (const em of heading.querySelectorAll<HTMLElement>('em')) em.style.fontStyle = 'normal';
    }
    for (const [type, pos] of titles) {
        const drawn = view.nodeDOM(pos);
        if (!(drawn instanceof HTMLElement) || !drawn.parentElement) continue;
        const { fontSize, color } = getComputedStyle(drawn);
        // An inherited color (the body's, a quote's) is left to the target, as a copied paragraph's is.
        const ownColor = color !== getComputedStyle(drawn.parentElement).color;
        const size = readCssFontSize(fontSize);
        for (const p of dom.querySelectorAll<HTMLElement>(`p[data-type="${type}"]`)) {
            if (size !== undefined) p.style.fontSize = `${size}pt`;
            if (ownColor) p.style.color = color;
        }
    }
    event.preventDefault();
    if (items.length > 0) writeEigenClipboard(event, { version: 1, items }, text, dom.innerHTML);
    else {
        event.clipboardData.clearData();
        event.clipboardData.setData('text/html', dom.innerHTML);
        if (text) event.clipboardData.setData('text/plain', text);
    }
    if (cut) view.dispatch(view.state.tr.deleteSelection().scrollIntoView().setMeta('uiEvent', 'cut'));
    return true;
}

// A text item lands as a paragraph per line at the caret, with the typography docs models; it has no
// fontSize, letter-spacing or line-height.
function eigenTextItemContent({ text, typography }: EigenClipboardTextItem): JSONContent[] {
    if (!text.trim()) return [];
    const textStyleAttrs: Record<string, string> = {};
    if (typography?.fontFamily) textStyleAttrs.fontFamily = getFontName(typography.fontFamily);
    if (typography?.color) textStyleAttrs.color = typography.color;
    const marks: { type: string; attrs?: Record<string, string> }[] = [];
    if (Object.keys(textStyleAttrs).length > 0) marks.push({ type: 'textStyle', attrs: textStyleAttrs });
    if (typography?.fontWeight === 'bold') marks.push({ type: 'bold' });
    if (typography?.fontStyle === 'italic') marks.push({ type: 'italic' });
    if (typography?.textDecoration === 'underline') marks.push({ type: 'underline' });
    if (typography?.textDecoration === 'line-through') marks.push({ type: 'strike' });
    // An alignment Docs doesn't know reads as left, the alignment an unaligned paragraph has, so none is stored.
    const textAlign = oneOf(typography?.textAlign, TEXT_ALIGNS, 'left');
    return text.split('\n').map((line) => ({
        type: 'paragraph',
        ...(textAlign !== 'left' ? { attrs: { textAlign } } : {}),
        // A text node may not be empty, so an empty line is a paragraph with no content.
        ...(line ? { content: [{ type: 'text', text: line, ...(marks.length > 0 ? { marks } : {}) }] } : {}),
    }));
}

// Pastes the eigen items at the caret, each image under the name `pastedMediaName` gives it, asked once per name. A
// docs copy pastes through its own HTML, which keeps the headings, lists and marks that text items flatten.
export async function insertEigenItems(
    editor: Editor,
    items: EigenClipboardItem[],
    html: string,
    pastedMediaName: (item: EigenClipboardImageItem) => Promise<string | null>,
    columnWidth: number,
): Promise<void> {
    const sources = new Map<string, EigenClipboardImageItem>();
    for (const item of items) if (item.type === 'image') sources.set(item.mediaName, item);
    const storedNames = new Map(
        await Promise.all([...sources].map(async ([name, item]) => [name, await pastedMediaName(item)] as const)),
    );
    if (editor.isDestroyed) return;

    const docsCopy = new DOMParser().parseFromString(html, 'text/html');
    if (docsCopy.querySelector('[data-pm-slice]')) {
        for (const img of docsCopy.querySelectorAll('img[data-media-name]')) {
            const mediaName = storedNames.get(img.getAttribute('data-media-name') ?? '');
            if (mediaName) img.setAttribute('data-media-name', mediaName);
            else (img.closest('.figure') ?? img).remove();
        }
        editor.view.pasteHTML(docsCopy.body.innerHTML);
        return;
    }

    const withText = items.some((item) => item.type === 'text' && clipboardTextItemHasContent(item));
    for (const item of items) {
        if (item.type === 'text') {
            const paragraphs = eigenTextItemContent(item);
            if (paragraphs.length > 0) editor.chain().focus().insertContent(paragraphs).run();
            continue;
        }
        const node = atomContent(item, storedNames, columnWidth);
        if (!node) continue;
        editor
            .chain()
            .focus()
            .insertContent(withText ? { type: 'paragraph', content: [node] } : node)
            .run();
    }
}

// An image item as a figure under its stored name, a chart item as a chart in its look.
function atomContent(
    item: EigenClipboardItem,
    storedNames: Map<string, string | null>,
    columnWidth: number,
): JSONContent | null {
    if (item.type === 'image') {
        const mediaName = storedNames.get(item.mediaName);
        if (!mediaName) return null;
        const { width, height } = readClipboardBox(item);
        const flips = { flipH: item.flipH || null, flipV: item.flipV || null };
        // A crop is drawn in the box, so it keeps the height; any other picture takes its own ratio.
        const crop = item.crop ? { height, crop: item.crop } : {};
        return { type: 'figure', attrs: { mediaName, width, caption: item.caption, ...crop, ...flips } };
    }
    if (item.type !== 'chart') return null;
    // Its parts as they came, an attribute each.
    const parts = newChartSpecParts(item.parts);
    const scale = Math.min(1, columnWidth / item.width);
    const { look } = item;
    return { type: 'chart', attrs: { ...parts, width: item.width * scale, height: item.height * scale, ...look } };
}
