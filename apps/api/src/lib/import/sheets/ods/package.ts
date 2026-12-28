// content.xml of an ods file, which holds every sheet and reaches 300 MB in ordinary files, so it is never parsed
// whole. Each unbroken run of rows is cut out of the bytes with a numbered mark in its place, and what is left is
// parsed once: the styles, the columns, the groups. The rows of a mark follow a batch at a time, short runs together.
// A mark is only followed where the parsed rest has it, so a cut inside something else is never read as rows.

import { ApiError } from '../../../core/errors';
import type { XmlElement } from '../../../core/xml';
import { parseXml, xmlElements } from '../../../core/xml';
import { odfName } from '../../../odf/odf';
import { IMPORT_MESSAGES } from '../../messages';
import type { ReadBudget } from '../batches';
import { BATCH_BYTES, LESS_THAN, MAX_BATCH_BYTES, NAME_ENDS, rootStart, SLASH, skipPast, startTag } from '../batches';

export type OdsContent = {
    root: XmlElement | undefined;
    // The rows an element of a sheet stands for: itself when it is one, and those cut out at its place when it is a
    // mark. Asked in the file's order, no batch is parsed twice.
    rowsAt(element: XmlElement): Iterable<XmlElement>;
};

const { tooLarge } = IMPORT_MESSAGES.ods;

export function readContent(part: Uint8Array, budget: ReadBudget): OdsContent {
    const text = Buffer.from(part.buffer, part.byteOffset, part.byteLength);
    const cut = cutRows(text);
    const rest = cut && restOf(text, cut.runs);
    if (rest) budget.chargeWhole(rest);
    const root = (rest && parseXml(rest)) ?? undefined;
    if (!cut || !root || namesSpacesInside(root)) {
        budget.chargeWhole(text);
        return { root: parseXml(text) ?? undefined, rowsAt: (element) => (isRow(element) ? [element] : []) };
    }
    budget.elements.charge(cut.elements);
    const batches = batchesOf(cut.runs, Math.max(BATCH_BYTES, cut.wrapper.length));
    let parsed: { batch: Batch; runs: XmlElement[] } | undefined;
    const runsOf = (batch: Batch) => {
        if (parsed?.batch !== batch) {
            // The root's start tag and a mark per run are parsed with every batch, so they are charged with each.
            budget.elements.charge(1 + batch.pieces.length);
            const pieces = batch.pieces.flatMap(({ start, end }) => [OPEN, text.subarray(start, end), CLOSE]);
            const whole = parseXml(Buffer.concat([cut.wrapper, ...pieces, cut.closing]));
            parsed = { batch, runs: whole ? xmlElements(whole) : [] };
        }
        return parsed.runs;
    };
    function* rowsAt(element: XmlElement): Generator<XmlElement> {
        if (isRow(element)) yield element;
        if (element.ns !== MARK_NS) return;
        const run = Number(element.attributes['run']);
        const pieces = batches.get(run) ?? [];
        // A file that wrote marks of its own would have one run read over and over.
        batches.delete(run);
        for (const { batch, piece } of pieces) yield* xmlElements(runsOf(batch)[piece]).filter(isRow);
    }
    return { root, rowsAt };
}

const isRow = (element: XmlElement) => odfName(element) === 'table:table-row';

const MARK_NS = 'urn:eigen:cut-rows';
const OPEN = Buffer.from(`<rows xmlns="${MARK_NS}">`);
const CLOSE = Buffer.from('</rows>');

// An unbroken run of rows: its bytes, and where it may be cut, which is between two rows a batch's length apart.
type Run = { start: number; end: number; cuts: number[] };

function restOf(text: Buffer, runs: Run[]): Buffer {
    const kept: Buffer[] = [];
    let from = 0;
    for (const [index, { start, end }] of runs.entries()) {
        kept.push(text.subarray(from, start), Buffer.from(`<rows xmlns="${MARK_NS}" run="${index}"/>`));
        from = end;
    }
    return Buffer.concat([...kept, text.subarray(from)]);
}

// The elements of a table that rows may stand in.
export const ROW_GROUPS: ReadonlySet<string> = new Set([
    'table:table-rows',
    'table:table-header-rows',
    'table:table-row-group',
]);
const AROUND_ROWS = new Set(['office:body', 'office:spreadsheet', 'table:table', ...ROW_GROUPS]);

// Whether an element a run stands in declares a namespace of its own, which a batch, with only the root's, would lack.
// No program is known to write one.
function namesSpacesInside(root: XmlElement): boolean {
    const around = [root];
    for (const element of around)
        for (const child of xmlElements(element)) {
            if (!AROUND_ROWS.has(odfName(child) ?? '')) continue;
            if (Object.keys(child.attributes).some((name) => /^xmlns(?::|$)/.test(name))) return true;
            around.push(child);
        }
    return false;
}

type Piece = { start: number; end: number };
type Batch = { pieces: Piece[]; size: number };

// The pieces of each run, and the batch each is parsed in: neighbours together until a batch is `length` long, no
// shorter than the start tag that is parsed again with each.
function batchesOf(runs: Run[], length: number): Map<number, { batch: Batch; piece: number }[]> {
    let batch: Batch = { pieces: [], size: 0 };
    return new Map(
        runs.map(({ start, end, cuts }, index) => [
            index,
            [...cuts, end].map((to, at) => {
                const from = at === 0 ? start : cuts[at - 1];
                if (batch.size + to - from > length && batch.size > 0) batch = { pieces: [], size: 0 };
                batch.size += to - from;
                if (batch.size > MAX_BATCH_BYTES) throw new ApiError(413, tooLarge);
                return { batch, piece: batch.pieces.push({ start: from, end: to }) - 1 };
            }),
        ]),
    );
}

type Cut = {
    runs: Run[];
    // Of the rows and what they hold.
    elements: number;
    // The prolog and the root's start tag, and its end tag.
    wrapper: Buffer;
    closing: Buffer;
};

const TABLE_NS = 'urn:oasis:names:tc:opendocument:xmlns:table:1.0';
const EXCLAMATION = 0x21;
const QUESTION = 0x3f;

// Walks the tags once. A row inside a row, of a table in a cell, stays inside it. None when the root binds no prefix to
// the table namespace, or a row never ends: a whole parse then reads the part or refuses it.
function cutRows(text: Buffer): Cut | undefined {
    const root = startTag(text, rootStart(text));
    if (!root || root.isEmpty) return undefined;
    const declared = text.toString('utf8', root.at, root.end).match(/\sxmlns:([^\s=]+)\s*=\s*["']([^"']*)["']/g) ?? [];
    const prefix = declared.find((each) => each.includes(TABLE_NS))?.match(/xmlns:([^\s=]+)/)?.[1];
    if (prefix === undefined) return undefined;
    const open = Buffer.from(`<${prefix}:table-row`);
    const close = Buffer.from(`</${prefix}:table-row`);
    const isTag = (tag: Buffer, at: number) =>
        NAME_ENDS.has(text[at + tag.length]) && text.compare(tag, 0, tag.length, at, at + tag.length) === 0;
    const runs: Run[] = [];
    let elements = 0;
    let depth = 0;
    let rowStart = 0;
    let at = root.end;
    while (at < text.length) {
        const next = text[at + 1];
        if (text[at] !== LESS_THAN) at++;
        else if (next === EXCLAMATION || next === QUESTION) {
            at = next === QUESTION ? skipPast(text, '?>', at + 2) : skipMarkup(text, at);
            if (depth > 0) elements++;
        } else if (next === SLASH) {
            const isRowEnd = depth > 0 && isTag(close, at);
            at = skipPast(text, '>', at + 2);
            if (isRowEnd && --depth === 0) endRow(at);
        } else {
            const tag = isTag(open, at) ? startTag(text, at) : undefined;
            if (depth === 0 && tag) rowStart = at;
            if (depth > 0 || tag) elements++;
            if (tag && !tag.isEmpty) depth++;
            at = tag?.end ?? at + 1;
            if (tag?.isEmpty && depth === 0) endRow(at);
        }
    }
    function endRow(end: number): void {
        const run = runs.at(-1);
        if (run && isBlank(text, run.end, rowStart)) {
            if (end - (run.cuts.at(-1) ?? run.start) > BATCH_BYTES) run.cuts.push(rowStart);
            run.end = end;
        } else runs.push({ start: rowStart, end, cuts: [] });
    }
    if (depth > 0) return undefined;
    return { runs, elements, wrapper: text.subarray(0, root.end), closing: Buffer.from(`</${root.name}>`) };
}

// Past a comment or a CDATA section, whose text may look like a row.
function skipMarkup(text: Buffer, at: number): number {
    if (text.toString('latin1', at, at + 4) === '<!--') return skipPast(text, '-->', at + 4);
    if (text.toString('latin1', at, at + 9) === '<![CDATA[') return skipPast(text, ']]>', at + 9);
    return at + 2;
}

function isBlank(text: Buffer, from: number, to: number): boolean {
    for (let at = from; at < to; at++) if (text[at] > 0x20) return false;
    return true;
}
