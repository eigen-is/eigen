// A rich-text cell keeps its text as runs: pieces of text, each with its own weight, slant,
// decoration, color, size and font. While the cell is open, the in-cell editor shows the same runs as spans. This
// module reads the editor's DOM back into runs, applies a format to the selected characters or the text typed at the
// caret, takes over the text typed in the formula bar, writes the runs back as spans and puts the selection back, so a
// commit reads what the editor shows. Find and replace rewrites a closed cell's runs here too.

import { isHexColor } from '@workspace/lib/constants/colors';
import { getFontFamily, readCssFontSize } from '@workspace/lib/constants/fonts';
import { escapeHtml } from '@workspace/lib/html';
import { cellFontName, cellFontSize, SHEET_DEFAULT_FONT } from '@workspace/lib/sheets';
import type { Run } from '@workspace/lib/sheets/ops';
import { textOf } from '../../engine/book/extras';
import type { CellStyle, InlineStringSegment } from '../../engine/types';
import { rgbToHex } from '../utils';

const RUN_STYLE_KEYS = ['bl', 'it', 'un', 'cl', 'fc', 'fs', 'ff'] as const;

// A run's whole look. A key a stored run leaves out is the default, as the canvas draws it.
export type RunStyle = { bl: number; it: number; un: number; cl: number; fc: string; fs: number; ff: string };

type TextRun = RunStyle & { v: string };

// A format on a bare caret, waiting for the text typed there next, as in Google Sheets and Excel.
type PendingStyle = { at: number; style: Partial<RunStyle> };

export const DEFAULT_TEXT_COLOR = '#000000';

const TAG_STYLES: Record<string, Partial<RunStyle>> = {
    B: { bl: 1 },
    STRONG: { bl: 1 },
    I: { it: 1 },
    EM: { it: 1 },
    U: { un: 1 },
    S: { cl: 1 },
    STRIKE: { cl: 1 },
    DEL: { cl: 1 },
};

const BLOCK_TAGS = new Set(['DIV', 'P']);

// The editor's last selection survives a toolbar control taking the focus, such as the size box or
// the color popover, so the control formats the characters the user had selected.
const savedSelections = new WeakMap<HTMLElement, [number, number]>();
const pendingStyles = new WeakMap<HTMLElement, PendingStyle>();

// A run's style with every key filled in. A collaborator or an xlsx wrote it and runsHtml puts it into a style
// attribute, so a color, size or font that is not a plain value falls back to the default.
export function runStyleOf(style: CellStyle | null | undefined): RunStyle {
    return {
        bl: Number(style?.bl) || 0,
        it: Number(style?.it) || 0,
        un: Number(style?.un) || 0,
        cl: Number(style?.cl) || 0,
        fc: hexColor(style?.fc) ?? DEFAULT_TEXT_COLOR,
        fs: cellFontSize(style?.fs),
        ff: cellFontName(style?.ff) ?? SHEET_DEFAULT_FONT.name,
    };
}

// The editor's text. A browser draws an empty last line only behind a break of its own, which the loader writes too, so
// the last break an editor ends in is never the text's.
export function editorText(input: HTMLElement): string {
    const text = readRuns(input, runStyleOf(null)).map(({ v }) => v);
    return text.join('').replace(/\n$/, '');
}

// The runs in the editor, as a cell stores them: each states only where it differs from the default.
export function committedRuns(input: HTMLElement, look: CellStyle): Run[] {
    const runs = readRuns(input, runStyleOf(look));
    const last = runs.at(-1);
    if (last?.v.endsWith('\n')) last.v = last.v.slice(0, -1);
    const plain = runStyleOf(null);
    return mergeRuns(runs).map(({ v, bl, it, un, cl, fc, fs, ff }) => {
        const run: Run = { v: v.replace(/\n/g, '\r\n') };
        if (bl) run.bl = 1;
        if (it) run.it = 1;
        if (un) run.un = 1;
        if (cl) run.cl = 1;
        if (fc !== plain.fc) run.fc = fc;
        if (fs !== plain.fs) run.fs = fs;
        if (ff !== plain.ff) run.ff = ff;
        return run;
    });
}

// Spans for the editor. A span states only where its run differs from `base`, the style the editor box
// shows, so text typed beside a span reads back with the box's style.
export function runsHtml(runs: readonly InlineStringSegment[], base: RunStyle): string {
    let html = '';
    for (const run of runs) {
        if (!run.v) continue;
        const css = escapeHtml(runCss(runStyleOf(run), base));
        html += `<span class="sheet-input-span" style="${css}">${escapeHtml(run.v)}</span>`;
    }
    return html;
}

export function sameRunStyle(a: RunStyle, b: RunStyle): boolean {
    return RUN_STYLE_KEYS.every((key) => a[key] === b[key]);
}

// Keeps the editor's selection while it is in the editor. A caret that moves drops a pending style.
export function rememberEditorSelection(input: HTMLElement) {
    const offsets = selectionOffsets(input);
    if (!offsets) return;
    savedSelections.set(input, offsets);
    const pending = pendingStyles.get(input);
    if (pending && (offsets[0] !== pending.at || offsets[1] !== pending.at)) pendingStyles.delete(input);
}

// Puts the focus back in the editor with the selection it last had, after a toolbar control took it.
export function restoreEditorSelection(input: HTMLElement) {
    const offsets = selectionOffsets(input) ?? savedSelections.get(input);
    if (offsets) setSelectionOffsets(input, ...offsets);
    else input.focus({ preventScroll: true });
}

// Puts the caret `at` characters into the editor's text, or at its end, and keeps it for restoreEditorSelection.
// A dialog's focus trap takes the focus, and in a text field the selection, from the editor, so it needs the kept one.
export function placeEditorCaret(input: HTMLElement, at: number | 'end') {
    const offset = at === 'end' ? textOffset(input, input, input.childNodes.length) : at;
    savedSelections.set(input, [offset, offset]);
    pendingStyles.delete(input);
    setSelectionOffsets(input, offset, offset);
}

// A closed editor's selection and caret format don't carry into the next cell it opens on.
export function forgetEditorSelection(input: HTMLElement) {
    savedSelections.delete(input);
    pendingStyles.delete(input);
}

// Applies a format to the selected characters, or to the text typed next when only a caret is there.
export function formatEditorSelection(input: HTMLElement, look: CellStyle, style: Partial<RunStyle>) {
    const offsets = selectionOffsets(input) ?? savedSelections.get(input);
    if (!offsets) return;
    const [start, end] = offsets;
    if (start === end) {
        const pending = pendingStyles.get(input);
        const earlier = pending?.at === start ? pending.style : {};
        pendingStyles.set(input, { at: start, style: { ...earlier, ...style } });
    } else {
        const base = runStyleOf(look);
        const runs = readRuns(input, base);
        const from = splitAt(runs, start);
        const to = splitAt(runs, end);
        const styled = runs.map((run, index) => (index >= from && index < to ? { ...run, ...style } : run));
        input.innerHTML = runsHtml(mergeRuns(styled), base);
    }
    setSelectionOffsets(input, start, end);
}

// The style the toolbar shows while the cell is open: at a caret, the run left of it and any pending
// style; over a selection, each on/off format only when all of the selection has it.
export function editorSelectionStyle(input: HTMLElement, look: CellStyle | null | undefined): RunStyle | null {
    const offsets = selectionOffsets(input) ?? savedSelections.get(input);
    if (!offsets) return null;
    const [start, end] = offsets;
    const base = runStyleOf(look);
    const runs = readRuns(input, base);
    const from = splitAt(runs, start);
    if (start === end) {
        const pending = pendingStyles.get(input);
        const caret = runStyleOf(runs[from - 1] ?? runs[from] ?? base);
        return { ...caret, ...(pending?.at === start ? pending.style : {}) };
    }
    const selected = runs.slice(from, splitAt(runs, end));
    const style = runStyleOf(selected[0] ?? base);
    for (const key of ['bl', 'it', 'un', 'cl'] as const) {
        if (!selected.every((run) => run[key])) style[key] = 0;
    }
    return style;
}

// Types `text` where the browser can't keep the style Google Sheets gives it: at a caret in the pending style, and over
// selected characters in the style of the first one. False leaves the typing to the browser.
export function typeStyledText(input: HTMLElement, look: CellStyle | null | undefined, text: string): boolean {
    const pending = pendingStyles.get(input);
    pendingStyles.delete(input);
    const offsets = selectionOffsets(input);
    if (!offsets) return false;
    const [start, end] = offsets;
    const base = runStyleOf(look);
    const runs = readRuns(input, base);
    const at = splitAt(runs, start);
    let typed: TextRun;
    if (start === end) {
        if (pending?.at !== start) return false;
        typed = { ...runStyleOf(runs[at - 1] ?? runs[at] ?? base), ...pending.style, v: text };
    } else {
        // Plain text replaced types as the browser types it, and a formula's colored references are no runs.
        const first = runs[at];
        if (!first || sameRunStyle(first, base) || input.textContent?.startsWith('=')) return false;
        typed = { ...first, v: text };
        runs.splice(at, splitAt(runs, end) - at);
    }
    runs.splice(at, 0, typed);
    input.innerHTML = runsHtml(mergeRuns(runs), base);
    setSelectionOffsets(input, start + text.length, start + text.length);
    return true;
}

// Puts the formula bar's text, which has no styles, in the editor as Google Sheets does: what is new takes the style of
// the first character it replaces, or of the one left of it. It ends at the bar's caret, so what follows is untouched.
export function replaceEditorText(input: HTMLElement, look: CellStyle | null | undefined, text: string, caret: number) {
    const base = runStyleOf(look);
    const runs = readRuns(input, base);
    const old = runs.map(({ v }) => v).join('');
    const longestTail = Math.min(old.length, text.length - caret);
    let tail = 0;
    while (tail < longestTail && old.at(-1 - tail) === text.at(-1 - tail)) tail += 1;
    const longestStart = Math.min(old.length, text.length) - tail;
    let start = 0;
    while (start < longestStart && old[start] === text[start]) start += 1;
    const from = splitAt(runs, start);
    const to = splitAt(runs, old.length - tail);
    const style = (from < to ? runs[from] : (runs[from - 1] ?? runs[from])) ?? base;
    runs.splice(from, to - from, { ...style, v: text.slice(start, text.length - tail) });
    input.innerHTML = runsHtml(mergeRuns(runs), base);
}

// Rewrites each match of a global `regex` in the runs' whole text. A new text takes the style of the first character it
// replaces, the rest keeps its own, and a run left without text goes.
export function replaceInRuns(runs: readonly Run[], regex: RegExp, rewrite: (match: string) => string): Run[] {
    const text = textOf(runs);
    const matches = [...text.matchAll(regex)];
    const replaced: Run[] = [];
    let next = 0;
    let taken = 0;
    let end = 0;
    for (const run of runs) {
        end += run.v.length;
        let v = '';
        // A match of nothing after the last character belongs to the last run.
        while (next < matches.length && (matches[next].index < end || end === text.length)) {
            const { 0: match, index } = matches[next];
            v += text.slice(taken, index) + rewrite(match);
            taken = index + match.length;
            next += 1;
        }
        v += text.slice(taken, end);
        taken = Math.max(taken, end);
        if (v !== '') replaced.push({ ...run, v });
    }
    return replaced;
}

function readRuns(root: Node, base: RunStyle): TextRun[] {
    const runs: TextRun[] = [];
    const visit = (node: Node, style: RunStyle) => {
        for (const child of node.childNodes) {
            if (isElement(child)) {
                if (child.tagName === 'BR' || (BLOCK_TAGS.has(child.tagName) && runs.length > 0)) {
                    appendRun(runs, { ...style, v: '\n' });
                }
                visit(child, elementStyle(child, style));
            } else if (child.nodeType === child.TEXT_NODE) {
                appendRun(runs, { ...style, v: child.textContent ?? '' });
            }
        }
    };
    visit(root, base);
    return runs;
}

function isElement(node: Node): node is HTMLElement {
    return node.nodeType === node.ELEMENT_NODE;
}

// The style an element gives its text: its tag, as the browser's own bold writes <b>, then its inline
// CSS, as a span of ours or one the browser wrote carries it.
function elementStyle(element: HTMLElement, inherited: RunStyle): RunStyle {
    const style = { ...inherited, ...TAG_STYLES[element.tagName] };
    const { fontWeight, fontStyle, color, fontSize, fontFamily } = element.style;
    const decoration = element.style.textDecorationLine || element.style.textDecoration;
    if (fontWeight) style.bl = fontWeight === 'bold' || fontWeight === 'bolder' || Number(fontWeight) >= 600 ? 1 : 0;
    if (fontStyle) style.it = fontStyle === 'normal' ? 0 : 1;
    if (decoration) {
        style.un = decoration.includes('underline') ? style.un || 1 : 0;
        style.cl = decoration.includes('line-through') ? 1 : 0;
    }
    if (color) style.fc = hexColor(color) ?? DEFAULT_TEXT_COLOR;
    const points = readCssFontSize(fontSize);
    if (points) style.fs = points;
    if (fontFamily) style.ff = cellFontName(fontFamily) ?? style.ff;
    return style;
}

// The browser hands a color back as rgb(), and runs store the hex the color picker writes. A stored color comes from a
// collaborator or an xlsx, so one that is neither never reaches CSS.
export function hexColor(color: unknown): string | undefined {
    if (typeof color !== 'string') return undefined;
    const hex = color.startsWith('rgb') ? rgbToHex(color) : color.toLowerCase();
    return isHexColor(hex, [3, 4, 6, 8]) ? hex : undefined;
}

function runCss(style: RunStyle, base: RunStyle): string {
    const css: string[] = [];
    if (style.bl !== base.bl) css.push(`font-weight:${style.bl ? 'bold' : 'normal'}`);
    if (style.it !== base.it) css.push(`font-style:${style.it ? 'italic' : 'normal'}`);
    if (style.un !== base.un || style.cl !== base.cl) {
        const lines = [style.un ? 'underline' : '', style.cl ? 'line-through' : ''].filter(Boolean);
        css.push(`text-decoration:${lines.join(' ') || 'none'}`);
    }
    if (style.fc !== base.fc) css.push(`color:${style.fc}`);
    if (style.fs !== base.fs) css.push(`font-size:${style.fs}pt`);
    if (style.ff !== base.ff) css.push(`font-family:${getFontFamily(style.ff)}`);
    return css.join(';');
}

function appendRun(runs: TextRun[], run: TextRun) {
    if (run.v === '') return;
    const last = runs.at(-1);
    if (last && sameRunStyle(last, run)) last.v += run.v;
    else runs.push({ ...run });
}

function mergeRuns(runs: readonly TextRun[]): TextRun[] {
    const merged: TextRun[] = [];
    for (const run of runs) appendRun(merged, run);
    return merged;
}

// Splits the run that `at` falls inside, so that a run starts there, and returns that run's index.
function splitAt(runs: TextRun[], at: number): number {
    let start = 0;
    for (let index = 0; index < runs.length; index += 1) {
        const run = runs[index];
        if (at === start) return index;
        if (at < start + run.v.length) {
            const cut = at - start;
            runs.splice(index, 1, { ...run, v: run.v.slice(0, cut) }, { ...run, v: run.v.slice(cut) });
            return index + 1;
        }
        start += run.v.length;
    }
    return runs.length;
}

// The selection as character offsets into the editor's text, or null when it is not in the editor.
function selectionOffsets(input: HTMLElement): [number, number] | null {
    const selection = input.ownerDocument.getSelection();
    if (!selection || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    if (!input.contains(range.startContainer) || !input.contains(range.endContainer)) return null;
    const start = textOffset(input, range.startContainer, range.startOffset);
    return [start, range.collapsed ? start : textOffset(input, range.endContainer, range.endOffset)];
}

// Counted the way readRuns reads, so a <br> or a block is the one character it reads as.
function textOffset(input: HTMLElement, container: Node, offset: number): number {
    const before = input.ownerDocument.createRange();
    before.setStart(input, 0);
    before.setEnd(container, offset);
    let length = 0;
    for (const run of readRuns(before.cloneContents(), runStyleOf(null))) length += run.v.length;
    return length;
}

function setSelectionOffsets(input: HTMLElement, start: number, end: number) {
    const range = input.ownerDocument.createRange();
    range.setStart(...textPoint(input, start));
    range.setEnd(...textPoint(input, end));
    if (input.ownerDocument.activeElement !== input) input.focus({ preventScroll: true });
    const selection = input.ownerDocument.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
}

// The point `at` characters into the editor's text, counted the way readRuns reads. A point between two spans is the
// end of the left one, so typing there continues the run on the left.
function textPoint(input: HTMLElement, at: number): [Node, number] {
    let left = at;
    let read = false;
    let point: [Node, number] = [input, 0];
    const visit = (node: Node): boolean => {
        for (const [index, child] of [...node.childNodes].entries()) {
            if (isElement(child)) {
                if (child.tagName === 'BR' || (BLOCK_TAGS.has(child.tagName) && read)) {
                    if (left === 0) return true;
                    left -= 1;
                    read = true;
                    point = child.tagName === 'BR' ? [node, index + 1] : [child, 0];
                }
                if (visit(child)) return true;
            } else if (child.nodeType === child.TEXT_NODE) {
                const length = child.textContent?.length ?? 0;
                if (left <= length) {
                    point = [child, left];
                    return true;
                }
                left -= length;
                read ||= length > 0;
                point = [child, length];
            }
        }
        return false;
    };
    visit(input);
    return point;
}
