// What an ods file states about computing, where Eigen computes one way: a criterion has * and ? and matches a whole
// cell, numbers count in full, and day 0 is 1899-12-30. A formula that would compute otherwise here than in the file
// keeps the result the file saved and gives up its formula. Only a text can be read two ways, so a formula that matches
// a plain word or a number stays live.

import { FUNCTIONS, staysFixed } from '@workspace/formula';
import type { FormulaNode } from '@workspace/formula/text';
import { endsAt, NodeKind, parseStored, RefKind, SheetKind } from '@workspace/formula/text';
import { REFERENCE_COLUMN_COUNT, REFERENCE_ROW_COUNT } from '@workspace/lib/sheets';
import type { CellContent, RunCell, SheetContent, Span } from '@workspace/lib/sheets/ops';
import { runCell } from '@workspace/lib/sheets/ops';
import type { XmlElement } from '../../../core/xml';
import type { Lost } from '../../../document/transform/protocol';
import { odfAttr, odfChild, odfText, odfWork } from '../../../odf/odf';
import { firstReaching } from '../grid';
import { finiteNumber, isoSerial } from '../values';
import { FORMULA_CHAR_WORK } from './cells';

type OdsSettings = {
    // A character that the file or Eigen, but not both, takes for more than itself in a criterion.
    special?: RegExp;
    // Whether a criterion matches a part of a cell.
    inPart: boolean;
    // Whether a formula computes with the rounded number its cells show.
    asShown: boolean;
    // The days from Eigen's day 0 to the file's.
    epoch: number;
};

const REGULAR_EXPRESSION = /[.^$*+?()[\]{}|\\~]/;
const WILDCARD = /[*?~]/;

// Excel states searches it doesn't make, such as regular expressions in part of a cell, so its files' are left unread.
// In any other file a setting left out has the standard's default, as in LibreOffice.
export function readSettings(spreadsheet: XmlElement, meta: XmlElement | undefined): OdsSettings {
    const element = odfChild(spreadsheet, 'table:calculation-settings');
    const states = (name: Parameters<typeof odfAttr>[1], byDefault: boolean) =>
        ((element && odfAttr(element, name)) ?? String(byDefault)) === 'true';
    const nullDate = element && odfChild(element, 'table:null-date');
    const about = meta && odfChild(meta, 'office:meta');
    const generator = about && odfChild(about, 'meta:generator');
    const isExcel = generator !== undefined && odfText(generator).includes('Microsoft');
    const hasWildcards = isExcel || states('table:use-wildcards', false);
    return {
        ...(!hasWildcards && {
            special: states('table:use-regular-expressions', true) ? REGULAR_EXPRESSION : WILDCARD,
        }),
        inPart: !isExcel && !states('table:search-criteria-must-apply-to-whole-cell', true),
        asShown: states('table:precision-as-shown', false),
        epoch: (nullDate && isoSerial(odfAttr(nullDate, 'table:date-value') ?? '')) ?? 0,
    };
}

// How a function takes the text of an argument: to match against cells, or to search for inside a text.
type Use = 'match' | 'search';

const at = (place: number) => (index: number) => index === place;

// The places of the criteria among the arguments of each function that takes some.
const CRITERIA = new Map<string, Places>([
    ...named(['MATCH', 'VLOOKUP', 'HLOOKUP', 'LOOKUP', 'SEARCH', 'SEARCHB'], at(0)),
    ...named(['COUNTIF', 'SUMIF', 'AVERAGEIF'], at(1)),
    ...named(['COUNTIFS'], (index) => index % 2 === 1),
    ...named(['SUMIFS', 'AVERAGEIFS', 'MAXIFS', 'MINIFS'], (index) => index > 0 && index % 2 === 0),
    ...named(['DAVERAGE', 'DCOUNT', 'DCOUNTA', 'DGET', 'DMAX', 'DMIN', 'DPRODUCT', 'DSUM'], at(2)),
    ...named(['DSTDEV', 'DSTDEVP', 'DVAR', 'DVARP'], at(2)),
]);

type Places = (index: number) => boolean;

function named(functions: string[], places: Places): [string, Places][] {
    return functions.map((name) => [name, places]);
}

// The cells a formula names in a criterion, by how it takes their texts.
type Criterion = { use: Use; reference: FormulaNode };
// Whether a formula computes otherwise in the file, or the cells whose texts decide it.
type Verdict = boolean | Criterion[];

// Turns each formula that would compute otherwise into the value it saved, and gives the texts of those that are left. A
// cell without a saved value computes.
export function keepResults(
    sheets: readonly SheetContent[],
    texts: Map<string, number>,
    { special, inPart, asShown }: OdsSettings,
    lost: Lost,
): Map<string, number> {
    if (!special && !inPart && !asShown) return texts;
    const isOtherwise = (text: string, use: Use): boolean => {
        const sought = text.replace(/^(?:=|<>)/, '');
        if (sought === '' || /^[<>]/.test(sought) || finiteNumber(sought) !== undefined) return false;
        return special?.test(sought) === true || (inPart && use === 'match');
    };
    const formulas = [...texts.keys()];
    const verdicts = formulas.map((text) => verdictOn(text, asShown, isOtherwise));
    const found = {
        match: placesOf(sheets, (text) => isOtherwise(text, 'match')),
        search: placesOf(sheets, (text) => isOtherwise(text, 'search')),
    };
    const left = new Map<string, number>();
    for (const { id, cells } of sheets)
        for (const run of cells)
            for (let index = 2; index < run.length; index++) {
                const { f, ...rest } = contentOf(run[index]);
                if (f === undefined) continue;
                const verdict = verdicts[f];
                const place = { sheet: id, row: run[1] + index - 2, column: run[0] };
                const keeps =
                    (rest.v ?? '') !== '' &&
                    (typeof verdict === 'boolean'
                        ? verdict
                        : verdict.some(({ use, reference }) => namesOne(reference, place, found[use])));
                if (keeps) lost('results-fixed');
                run[index] = runCell(keeps ? rest : { ...rest, f: formulas[f] }, left);
            }
    return left;
}

function contentOf(cell: RunCell): CellContent<number> {
    if (!Array.isArray(cell)) return typeof cell === 'object' ? cell : { v: cell };
    const [f, v, e] = cell;
    return { f, ...(v !== undefined && { v }), ...(e && { e }) };
}

function verdictOn(text: string, asShown: boolean, isOtherwise: (text: string, use: Use) => boolean): Verdict {
    odfWork.charge(text.length * FORMULA_CHAR_WORK);
    const tree = parseStored(text);
    // One that keeps its value anyway is counted already.
    if ('reason' in tree || staysFixed(tree, FUNCTIONS)) return false;
    if (asShown) return true;
    const criteria: Criterion[] = [];
    const nodes: { node: FormulaNode; use?: Use }[] = [{ node: tree }];
    for (let next = nodes.pop(); next; next = nodes.pop()) {
        const { node, use } = next;
        if (use && node.kind === NodeKind.String && isOtherwise(node.text, use)) return true;
        if (use && node.kind === NodeKind.Ref) criteria.push({ use, reference: node });
        const isCriterion = node.kind === NodeKind.Call ? CRITERIA.get(node.text) : undefined;
        const own = node.text.startsWith('SEARCH') ? 'search' : 'match';
        for (const [index, child] of node.children.entries())
            nodes.push({ node: child, use: isCriterion?.(index) ? own : use });
    }
    return criteria;
}

// Per sheet, the rows of each column that hold a text `isSought` picks, ascending.
type Holding = Map<string, Map<number, [Span, true][]>>;

function placesOf(sheets: readonly SheetContent[], isSought: (text: string) => boolean): Holding {
    const places: Holding = new Map();
    for (const { id, cells } of sheets) {
        const columns = new Map<number, [Span, true][]>();
        places.set(id, columns);
        for (const [column, top, ...run] of cells)
            for (const [index, cell] of run.entries()) {
                const { v, s } = contentOf(cell);
                const text = s ? s.map((piece) => piece.v).join('') : v;
                if (typeof text !== 'string' || !isSought(text)) continue;
                const rows = columns.get(column) ?? [];
                rows.push([[top + index, top + index], true]);
                columns.set(column, rows);
            }
    }
    return places;
}

// What looking for a reference's rows in one column takes.
const COLUMN_SEARCH_WORK = 4;

// Whether a reference names one of the places from the cell its formula sits in.
function namesOne(reference: FormulaNode, host: { sheet: string; row: number; column: number }, places: Holding) {
    const columns = places.get(reference.sheetKind === SheetKind.Host ? host.sheet : reference.sheet);
    odfWork.charge(1 + (columns?.size ?? 0) * COLUMN_SEARCH_WORK);
    if (!columns) return false;
    const [top, bottom] = reference.op === RefKind.Columns ? ALL : linesOf(reference, true, host.row);
    const [left, right] = reference.op === RefKind.Rows ? ALL : linesOf(reference, false, host.column);
    for (const [column, rows] of columns)
        if (left <= column && column <= right && rows[firstReaching(rows, top)]?.[0][0] <= bottom) return true;
    return false;
}

const ALL: Span = [0, Number.POSITIVE_INFINITY];

function linesOf(reference: FormulaNode, rows: boolean, host: number): Span {
    const ends = { first: 0, second: 0 };
    endsAt(reference, rows, host, rows ? REFERENCE_ROW_COUNT : REFERENCE_COLUMN_COUNT, ends);
    return [Math.min(ends.first, ends.second), Math.max(ends.first, ends.second)];
}
