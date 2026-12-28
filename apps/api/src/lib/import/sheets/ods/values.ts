// What a cell of an ods holds: the value its type states, the formula it comes from, and what its paragraphs say, which
// is a text, the looks of its parts and the cell's link.

import type { CellLink } from '@workspace/lib/sheets';
import { REFERENCE_COLUMN_COUNT, REFERENCE_ROW_COUNT } from '@workspace/lib/sheets';
import type { CellContent, Run, RunStyle, Scalar } from '@workspace/lib/sheets/ops';
import { RUN_KEYS } from '@workspace/lib/sheets/ops';
import type { XmlElement } from '../../../core/xml';
import type { Lost } from '../../../document/transform/protocol';
import { odfAttr, odfChildren, odfElements, odfName, readCount } from '../../../odf/odf';
import type { OdfStyles } from '../../../odf/styles';
import type { TextProperties } from '../../../odf/text';
import { readText } from '../../../odf/text';
import { ERRORS, finiteNumber, isoSerial } from '../values';
import type { ShownAs } from './styles';
import { fontLook } from './styles';

export type ValueContext = {
    styles: OdfStyles;
    // Where a link to a place in the workbook leads, without its #.
    place(location: string): CellLink | undefined;
    lost: Lost;
};

// A part of a text, with what its spans state of its look.
type TextPart = { text: string; properties: TextProperties };

type ReadCell = {
    cell: CellContent;
    // The parts of a text whose spans state a look.
    parts?: TextPart[];
    // The target of its link, as the file writes it.
    href?: string;
    // As the file writes it.
    formula?: string;
    // The size an array formula fills.
    matrix?: { rows: number; columns: number };
    kind?: ShownAs;
};

// None when it holds no value, text, formula or link.
export function readCell(element: XmlElement, context: ValueContext): ReadCell | undefined {
    if (element.children.length === 0 && Object.keys(element.attributes).length === 0) return undefined;
    const written = odfAttr(element, 'table:formula');
    const type = odfAttr(element, 'calcext:value-type') ?? odfAttr(element, 'office:value-type');
    if (written === undefined && type === undefined && element.children.length === 0) return undefined;
    const paragraphs = odfChildren(element, 'text:p');
    const read = readContent(element, { paragraphs, written, type }, context);
    const link = readLink(paragraphs, context);
    return link ? { ...read, cell: { ...read?.cell, link: link.link }, href: link.href } : read;
}

function readContent(
    element: XmlElement,
    { paragraphs, written, type }: { paragraphs: readonly XmlElement[]; written?: string; type?: string },
    { styles }: ValueContext,
): ReadCell | undefined {
    // A constant error is written as a formula of nothing else, as the format has no type for one. Excel gives it 0.
    const constant = written?.slice(written.indexOf('=') + 1);
    if (constant !== undefined && ERRORS.has(constant)) return { cell: { v: constant, e: 1 } };
    if (type === 'error') {
        const text = linesOf(paragraphs, styles) || odfAttr(element, 'office:string-value') || '';
        const cell: CellContent = { v: ERRORS.has(text) ? text : '#VALUE!', e: 1 };
        return { cell, ...(written !== undefined && formulaOf(element, written)) };
    }
    const typed = typedValue(element, type);
    if (typed) {
        const { value, kind } = typed;
        return { cell: { v: value }, kind, ...(written !== undefined && formulaOf(element, written)) };
    }
    const stated = odfAttr(element, 'office:string-value');
    const parts = stated === undefined ? textParts(paragraphs, styles) : [];
    const value = stated ?? textOf(parts);
    // A formula's result is plain.
    if (written !== undefined) return { cell: { v: value }, ...formulaOf(element, written) };
    if (value === '') return undefined;
    const isRich = parts.some(({ properties }) => Object.keys(properties).length > 0);
    return { cell: { v: value }, ...(isRich && { parts }) };
}

function formulaOf(element: XmlElement, formula: string): Pick<ReadCell, 'formula' | 'matrix'> {
    const rows = odfAttr(element, 'table:number-matrix-rows-spanned');
    const columns = odfAttr(element, 'table:number-matrix-columns-spanned');
    if (rows === undefined && columns === undefined) return { formula };
    return {
        formula,
        matrix: {
            rows: readCount(rows, REFERENCE_ROW_COUNT),
            columns: readCount(columns, REFERENCE_COLUMN_COUNT),
        },
    };
}

// The value a type's own attribute gives. None for a text, and for a number, date or time no spreadsheet computes,
// which is the text the cell shows.
function typedValue(element: XmlElement, type: string | undefined): { value: Scalar; kind?: ShownAs } | undefined {
    const given = (value: Scalar | undefined, kind?: ShownAs) => (value === undefined ? undefined : { value, kind });
    switch (type) {
        case 'float':
        case 'currency':
            return given(finiteNumber(odfAttr(element, 'office:value') ?? ''));
        case 'percentage':
            return given(finiteNumber(odfAttr(element, 'office:value') ?? ''), 'percentage');
        case 'date':
            return given(isoSerial(odfAttr(element, 'office:date-value') ?? ''), 'date');
        case 'time':
            return given(durationDays(odfAttr(element, 'office:time-value') ?? ''), 'time');
        case 'boolean':
            return given(odfAttr(element, 'office:boolean-value') === 'true');
        default:
            return undefined;
    }
}

const DURATION = /^(-?)P(?:(\d{1,9})D)?(?:T(?:(\d{1,9})H)?(?:(\d{1,9})M)?(?:(\d{1,9}(?:\.\d+)?)S)?)?$/;

function durationDays(text: string): number | undefined {
    const match = DURATION.exec(text);
    if (!match) return undefined;
    const [, sign, days = '0', hours = '0', minutes = '0', seconds = '0'] = match;
    const size = Number(days) + (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) / 86_400;
    return sign ? -size : size;
}

// The text of a cell's paragraphs, a line each.
function textParts(paragraphs: readonly XmlElement[], styles: OdfStyles): TextPart[] {
    const parts: TextPart[] = [];
    const breakLine = () => {
        const last = parts.at(-1);
        if (last) last.text += '\n';
        else parts.push({ text: '\n', properties: {} });
    };
    for (const [index, paragraph] of paragraphs.entries()) {
        if (index > 0) breakLine();
        for (const piece of readText(paragraph, styles, 'kept')) {
            if (piece.kind === 'text') parts.push(piece);
            else if (piece.kind === 'break') breakLine();
        }
    }
    return parts;
}

// The text of paragraphs, a line each.
export function linesOf(paragraphs: readonly XmlElement[], styles: OdfStyles): string {
    return textOf(textParts(paragraphs, styles));
}

function textOf(parts: readonly TextPart[]): string {
    return parts.map(({ text }) => text).join('');
}

// The runs of a text in a cell of this font, parts of one look as one. None for a text all in the cell's own look.
export function runsOf(parts: readonly TextPart[], font: RunStyle, styles: OdfStyles): Run[] | undefined {
    const runs: Run[] = [];
    for (const { text, properties } of parts) {
        const look = fontLook(properties, styles, font);
        const [before, last] = [runs.at(-2), runs.at(-1)];
        if (last && isSameFont(last, look)) last.v += text;
        // LibreOffice states no look of a tab, so one between two parts of a run is the run's.
        else if (before && last && /^\t+$/.test(last.v) && isSameFont(before, look)) {
            before.v += last.v + text;
            runs.pop();
        } else runs.push({ ...look, v: text });
    }
    return runs.length === 1 && isSameFont(runs[0], font) ? undefined : runs;
}

function isSameFont(a: RunStyle, b: RunStyle): boolean {
    return RUN_KEYS.every((key) => a[key] === b[key]);
}

// OpenDocument links a part of a text, and Eigen a whole cell, by the first of its links.
function readLink(
    paragraphs: readonly XmlElement[],
    { place, lost }: ValueContext,
): { link: CellLink; href: string } | undefined {
    // Nearly every cell is one plain text.
    if (paragraphs.every(({ children }) => children.every((child) => typeof child === 'string'))) return undefined;
    const [href, ...others] = new Set(paragraphs.flatMap(linksIn));
    for (const _ of others) lost('links-dropped');
    if (href === undefined || href === '#') return undefined;
    const link = href.startsWith('#') ? place(href.slice(1)) : ({ type: 'webpage', address: href } as const);
    if (!link) lost('links-dropped');
    return link && { link, href };
}

// The targets of the links in a text, one without a text too.
function linksIn(parent: XmlElement): string[] {
    return odfElements(parent).flatMap((child) => {
        const name = odfName(child);
        if (name === 'text:a') return odfAttr(child, 'xlink:href')?.trim() || [];
        return name === 'text:span' ? linksIn(child) : [];
    });
}
