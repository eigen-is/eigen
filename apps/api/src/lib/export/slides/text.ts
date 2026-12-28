// An element's text as every deck writer writes it: its HTML as paragraphs and runs, read the way the canvas's text
// stylesheet lays it out, the lengths that stylesheet gives a list and a quote, and the typography around them. Sizes
// are in the frame's px, which a writer turns into its format's own.

import { DOCUMENT_FONT } from '@workspace/lib/constants/fonts';
import { isElement } from '@workspace/lib/html';
import type { TextAlign, VectorTextualElement, VerticalAlign } from '@workspace/lib/vector';
import { DEFAULT_TEXT_BOX_PROPS, isBordered, isTextBox, slidePtToPx } from '@workspace/lib/vector';
import { JSDOM } from 'jsdom';
import { canvasTextValue } from '../../document/prose-css';

export type Marks = { bold: boolean; italic: boolean; underline: boolean; strike: boolean; href?: string };

export const NO_MARKS: Marks = { bold: false, italic: false, underline: false, strike: false };

// A '\n' run is a line break.
type Run = { text: string; marks: Marks };

export type Paragraph = {
    runs: Run[];
    // List nesting, and whether this paragraph opens its item and so draws the marker.
    depth: number;
    marker?: 'bullet' | 'number';
    quotes: number;
    // canvas-text.css's `p + p` margin.
    spaceBefore: boolean;
};

// What a text body draws with: the box's typography, which every run and empty line writes in full.
export type TextBox = {
    fontFamily: string;
    fontSize: number;
    color: string;
    bold: boolean;
    italic: boolean;
    underline: boolean;
    strike: boolean;
    textAlign: TextAlign;
    verticalAlign: VerticalAlign;
    letterSpacing: number;
    lineHeight: number;
    inset: number;
    wrap: boolean;
    // Whether the shape grows to its text. Otherwise the shape keeps its size and the text spills.
    autoFit: boolean;
    opacity: number;
};

// An element's text is inset by its padding and its border, as the canvas insets it. A top-aligned text box grows its
// shape to its text, as the canvas grows the box. A centered or bottom-aligned one keeps its height, because PowerPoint
// shrinks a growing shape to its text on the next edit, which would move that text up.
export function textBoxOf(el: VectorTextualElement, opacity: number): TextBox {
    return {
        fontFamily: el.fontFamily,
        fontSize: el.fontSize,
        color: el.color,
        bold: el.fontWeight === 'bold',
        italic: el.fontStyle === 'italic',
        underline: el.textDecoration === 'underline',
        strike: el.textDecoration === 'line-through',
        textAlign: el.textAlign,
        verticalAlign: el.verticalAlign,
        letterSpacing: el.letterSpacing,
        lineHeight: el.lineHeight,
        inset: el.padding + (isBordered(el) ? el.strokeWidth : 0),
        wrap: true,
        autoFit: isTextBox(el) && el.verticalAlign === 'top',
        opacity,
    };
}

// PowerPoint's own size for speaker notes, in pt.
export const NOTES_FONT_SIZE = 12;

// Speaker notes store no look of their own.
export function notesTextBox(slideWidth: number): TextBox {
    return {
        ...DEFAULT_TEXT_BOX_PROPS,
        fontFamily: DOCUMENT_FONT,
        fontSize: slidePtToPx(NOTES_FONT_SIZE, slideWidth),
        color: '#000000',
        bold: false,
        italic: false,
        underline: false,
        strike: false,
        inset: 0,
        wrap: true,
        autoFit: false,
        opacity: 1,
    };
}

// The LightEditor's HTML as paragraphs, read the way canvas-text.css lays it out: whitespace collapses, a list item's
// first paragraph draws its marker, a quote indents.
export function paragraphsOf(html: string): Paragraph[] {
    const paragraphs: Paragraph[] = [];
    const lists: ('bullet' | 'number')[] = [];
    let current: Paragraph | undefined;
    let item = false;
    let quotes = 0;
    const open = (spaceBefore: boolean): Paragraph => {
        current = { runs: [], depth: lists.length, marker: item ? lists.at(-1) : undefined, quotes, spaceBefore };
        item = false;
        paragraphs.push(current);
        return current;
    };
    const walk = (node: Node, marks: Marks): void => {
        if (node.nodeType === 3) {
            const text = (node.textContent ?? '').replace(/[\t\n\f\r ]+/g, ' ');
            if (current || text.trim()) (current ?? open(false)).runs.push({ text, marks });
            return;
        }
        if (!isElement(node)) return;
        const tag = node.localName;
        const children = (inner: Marks) => {
            for (const child of node.childNodes) walk(child, inner);
        };
        if (tag === 'br') (current ?? open(false)).runs.push({ text: '\n', marks });
        else if (tag === 'strong') children({ ...marks, bold: true });
        else if (tag === 'em') children({ ...marks, italic: true });
        else if (tag === 'u') children({ ...marks, underline: true });
        else if (tag === 's') children({ ...marks, strike: true });
        else if (tag === 'a') children({ ...marks, underline: true, href: node.getAttribute('href') ?? undefined });
        else {
            current = undefined;
            if (tag === 'p') open(node.previousElementSibling?.localName === 'p');
            if (tag === 'li') item = true;
            if (tag === 'ul' || tag === 'ol') lists.push(tag === 'ol' ? 'number' : 'bullet');
            if (tag === 'blockquote') quotes++;
            children(marks);
            if (tag === 'ul' || tag === 'ol') lists.pop();
            if (tag === 'blockquote') quotes--;
            current = undefined;
        }
    };
    for (const node of JSDOM.fragment(html).childNodes) walk(node, NO_MARKS);
    if (paragraphs.length === 0) return [{ runs: [], depth: 0, quotes: 0, spaceBefore: false }];
    return paragraphs.map((paragraph) => ({ ...paragraph, runs: trimmed(paragraph.runs) }));
}

// CSS drops the collapsed space at a block's start and end, then the block's last break, which starts no line.
function trimmed(runs: Run[]): Run[] {
    const first = runs.findIndex((run) => run.text !== '\n');
    const last = runs.findLastIndex((run) => run.text !== '\n');
    const out = runs
        .map((run, i) => {
            const start = i === first ? run.text.trimStart() : run.text;
            return { ...run, text: i === last ? start.trimEnd() : start };
        })
        .filter((run) => run.text !== '');
    if (out.at(-1)?.text === '\n') out.pop();
    return out;
}

// A length canvas-text.css states, in the unit the writer reads it in. A shorthand gives its first value.
function canvasTextLength(selector: string, property: string, unit: 'em' | 'px'): number {
    const [length = ''] = canvasTextValue(selector, property).split(/\s+/);
    if (!length.endsWith(unit)) throw new Error(`canvas-text.css ${property} on ${selector} is not in ${unit}`);
    return Number(length.slice(0, -unit.length));
}

// The canvas's text stylesheet gives a list level's indent, a quote's indent and bar, and the opacity a quote draws at.
export const LIST_INDENT_EM = canvasTextLength('.eigen-canvas-text ul', 'padding-left', 'em');
// The marker's hang: a disc sits close to its text, a number right-aligned in the list's indent.
export const MARKER_EM = { bullet: 0.75, number: 1.5 };
export const QUOTE_INDENT_EM = canvasTextLength('.eigen-canvas-text blockquote', 'padding-left', 'em');
export const QUOTE_BAR_PX = canvasTextLength('.eigen-canvas-text blockquote', 'border-left', 'px');
export const QUOTE_OPACITY = Number(canvasTextValue('.eigen-canvas-text blockquote', 'opacity'));
export const PARAGRAPH_GAP_EM = canvasTextLength('.eigen-canvas-text p + p', 'margin-top', 'em');
