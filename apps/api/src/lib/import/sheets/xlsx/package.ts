// The xlsx package: the workbook part, its sheets, its defined names, the parts every sheet shares and whether Google
// Sheets wrote it, and a part's children read a batch at a time, since a sheet's grid and the shared strings can each
// be the whole decompressed cap.

import type { Budget } from '../../../core/budget';
import { budget } from '../../../core/budget';
import { ApiError } from '../../../core/errors';
import type { XmlElement } from '../../../core/xml';
import { hasXmlName, XmlError, xmlAttr, xmlChild, xmlChildren, xmlText } from '../../../core/xml';
import { MAX_PACKAGE_XML_BYTES, MAX_PACKAGE_XML_TAGS, optional, tagsIn } from '../../../core/xml-package';
import { A_NS, isOn, parseOoxml, R_NS, SML_NS } from '../../../ooxml/ooxml';
import type { OoxmlPackage } from '../../../ooxml/opc';
import { openPackage, relOfType } from '../../../ooxml/opc';
import { IMPORT_MESSAGES } from '../../messages';

// A chart sheet is a sheet without a grid, holding its drawing's chart.
type WorkbookSheet = { name: string; path: string; hidden: boolean; chartSheet: boolean };

// A name the workbook defines and the text it refers to, as Excel writes it: a range, a constant or a formula. A local
// name holds the name of the one sheet it is defined on, as the workbook writes that sheet's name.
export type DefinedName = { name: string; sheet?: string; text: string };

type XlsxPackage = {
    pkg: OoxmlPackage;
    // In the workbook's order.
    sheets: WorkbookSheet[];
    // The workbook's own, without the ones Excel keeps for itself, such as a print area or a chart's data.
    definedNames: DefinedName[];
    date1904: boolean;
    // Google Sheets wrote it: its theme's fonts are named "Sheets" and it has no app properties, which a program that
    // saves it again adds.
    google: boolean;
    styles?: XmlElement;
    theme?: XmlElement;
    sharedStrings?: Uint8Array;
};

export function readXlsxPackage(bytes: Uint8Array): XlsxPackage {
    const pkg = openPackage(bytes, IMPORT_MESSAGES.xlsx);
    // By relationship, else where Excel puts the part.
    const packageRels = pkg.relationships('');
    const workbookPath = relOfType(packageRels, 'officeDocument') ?? 'xl/workbook.xml';
    const workbook = pkg.part(workbookPath);
    if (!workbook || !hasXmlName(workbook, SML_NS, 'workbook')) throw new ApiError(400, IMPORT_MESSAGES.xlsx.invalid);
    const rels = pkg.relationships(workbookPath);
    const located = (type: string, path: string) => relOfType(rels, type) ?? path;
    const list = xmlChild(workbook, SML_NS, 'sheets');
    const listed = list ? xmlChildren(list, SML_NS, 'sheet') : [];
    const entries = listed.flatMap((sheet): WorkbookSheet[] => {
        const name = xmlAttr(sheet, '', 'name');
        const rel = rels.get(xmlAttr(sheet, R_NS, 'id') ?? '');
        const chartSheet = rel?.type.endsWith('/chartsheet') === true;
        if (name === undefined || !rel || rel.external || !(chartSheet || rel.type.endsWith('/worksheet'))) return [];
        const hidden = (xmlAttr(sheet, '', 'state') ?? 'visible') !== 'visible';
        return [{ name, path: rel.target, hidden, chartSheet }];
    });
    // One sheet per part, named and placed by the last entry naming it; read per entry, a part would be inflated and
    // parsed again for each.
    const last = new Map(entries.map((sheet, index) => [sheet.path, index]));
    const sheets = entries.filter((sheet, index) => last.get(sheet.path) === index);
    const names = xmlChild(workbook, SML_NS, 'definedNames');
    // A local name's localSheetId counts every <sheet> entry, the ones no sheet is read for too.
    const definedNames = (names ? xmlChildren(names, SML_NS, 'definedName') : []).flatMap((element): DefinedName[] => {
        const name = xmlAttr(element, '', 'name');
        if (name === undefined || /^_xl(nm|chart)\./i.test(name)) return [];
        const local = xmlAttr(element, '', 'localSheetId');
        if (local === undefined) return [{ name, text: xmlText(element) }];
        const scope = listed[Number(local)];
        const sheet = scope && xmlAttr(scope, '', 'name');
        return sheet === undefined ? [] : [{ name, sheet, text: xmlText(element) }];
    });
    const properties = xmlChild(workbook, SML_NS, 'workbookPr');
    // A damaged styles or theme part costs the looks, not the workbook.
    const theme = optional(() => pkg.part(located('theme', 'xl/theme/theme1.xml')));
    const elements = theme && xmlChild(theme, A_NS, 'themeElements');
    const fontScheme = elements && xmlChild(elements, A_NS, 'fontScheme');
    return {
        pkg,
        sheets,
        definedNames,
        date1904: isOn(properties && xmlAttr(properties, '', 'date1904')) === true,
        google:
            (fontScheme && xmlAttr(fontScheme, '', 'name')) === 'Sheets' &&
            relOfType(packageRels, 'extended-properties') === undefined,
        styles: optional(() => pkg.part(located('styles', 'xl/styles.xml'))),
        theme,
        sharedStrings: pkg.zip.read(located('sharedStrings', 'xl/sharedStrings.xml')),
    };
}

// A batch's length of children past its first; a batch is at least as long as the start tags it repeats, so a part
// parses in at most twice its length.
export const BATCH_BYTES = 1024 * 1024;

// A batch ends at the first child past BATCH_BYTES, so one long row or shared string is a batch of its own, parsed as
// one tree: past this it is refused.
const MAX_BATCH_BYTES = 12 * 1024 * 1024;

// A node costs its parse and its memory whatever it emits, so a file of empty cells or strings is refused before any
// is read.
export const MAX_XLSX_ELEMENTS = 16_000_000;

export type ReadBudget = {
    // MAX_XLSX_ELEMENTS: charged by what is parsed, and spent by placing a chart or a picture, which past it is left
    // out, not the workbook.
    elements: Budget;
    // Called with a part about to be parsed whole outside openPackage's part(), such as a sheet past its grid, against
    // the package budget's values of its own across the parts. Throws past it.
    chargeWhole(text: Uint8Array): void;
};

export function readBudget(): ReadBudget {
    const { tooLarge } = IMPORT_MESSAGES.xlsx;
    const wholeBytes = budget(MAX_PACKAGE_XML_BYTES, tooLarge);
    const wholeTags = budget(MAX_PACKAGE_XML_TAGS, tooLarge);
    return {
        elements: budget(MAX_XLSX_ELEMENTS, tooLarge),
        chargeWhole(text) {
            wholeBytes.charge(text.length);
            wholeTags.charge(tagsIn(text));
        },
    };
}

// The children of the root, or of its child `container`, parsed a batch at a time behind the part's prolog and start
// tags, since Bun has no streaming XML. The rest is parsed first, a marker in the children's place.
export function readInBatches(
    part: Uint8Array,
    container: string | undefined,
    child: string,
    budget: ReadBudget,
): { rest: XmlElement | undefined; children: Iterable<XmlElement> } {
    const holderOf = (root: XmlElement | undefined) => (root && container ? xmlChild(root, SML_NS, container) : root);
    const childrenOf = (root: XmlElement | undefined) => {
        const holder = holderOf(root);
        return holder ? xmlChildren(holder, SML_NS, child) : [];
    };
    const text = Buffer.from(part.buffer, part.byteOffset, part.byteLength);
    const span = childrenSpan(text, container);
    const restText = span && Buffer.concat([text.subarray(0, span.start), MARKER, text.subarray(span.end)]);
    if (restText) budget.chargeWhole(restText);
    // Malformed XML here is no verdict: the cut may sit in a comment, CDATA or an instruction, so the part is then
    // read whole.
    let rest: XmlElement | undefined;
    try {
        rest = restText && (parseOoxml(restText) ?? undefined);
    } catch (error) {
        if (!(error instanceof XmlError)) throw error;
    }
    const holder = holderOf(rest);
    if (!span || !holder?.children.some(isMarker)) {
        budget.chargeWhole(text);
        const whole = parseOoxml(part) ?? undefined;
        return { rest: whole, children: childrenOf(whole) };
    }
    holder.children = holder.children.filter((node) => !isMarker(node));
    budget.elements.charge(elementsIn(text.subarray(span.start, span.end)));
    function* batches(within: Span): Generator<XmlElement> {
        const open = Buffer.from(`<${within.prefix}${child}`);
        const step = Math.max(BATCH_BYTES, within.wrapper.length);
        // Parsed again in front of every batch, so charged again for every batch.
        const wrapperElements = elementsIn(within.wrapper);
        for (let at = within.start; at < within.end; ) {
            const next = at + step < within.end ? findTag(text, open, at + step) : -1;
            const end = next < 0 || next > within.end ? within.end : next;
            if (end - at > MAX_BATCH_BYTES) throw new ApiError(413, IMPORT_MESSAGES.xlsx.tooLarge);
            budget.elements.charge(wrapperElements);
            // A cut a comment, CDATA or an instruction hides breaks the batch it ends, which no writer's file has:
            // its XML error refuses the part.
            yield* childrenOf(
                parseOoxml(Buffer.concat([within.wrapper, text.subarray(at, end), within.closing])) ?? undefined,
            );
            at = end;
        }
    }
    return { rest, children: batches(span) };
}

const MARKER_NS = 'urn:eigen:batched-children';
const MARKER = Buffer.from(`<cut xmlns="${MARKER_NS}"/>`);

function isMarker(node: XmlElement['children'][number]): boolean {
    return typeof node === 'object' && 'ns' in node && node.ns === MARKER_NS;
}

type Span = {
    // The children's text.
    start: number;
    end: number;
    // The prolog and the start tags around the children, and their end tags.
    wrapper: Buffer;
    closing: Buffer;
    // The root's prefix, with its colon: the children's name is searched with it.
    prefix: string;
};

function childrenSpan(text: Buffer, container: string | undefined): Span | undefined {
    const root = startTag(text, rootStart(text));
    if (!root) return undefined;
    const prefix = root.name.slice(0, root.name.indexOf(':') + 1);
    const head = text.subarray(0, root.end);
    if (container === undefined) {
        const end = text.lastIndexOf(`</${root.name}`);
        if (end < root.end) return undefined;
        return { start: root.end, end, wrapper: head, closing: Buffer.from(`</${root.name}>`), prefix };
    }
    const name = `${prefix}${container}`;
    const open = startTag(text, findTag(text, Buffer.from(`<${name}`), root.end));
    const end = open ? findTag(text, Buffer.from(`</${name}`), open.end) : -1;
    if (!open || end < 0) return undefined;
    return {
        start: open.end,
        end,
        wrapper: Buffer.concat([head, text.subarray(open.at, open.end)]),
        closing: Buffer.from(`</${name}></${root.name}>`),
        prefix,
    };
}

const LESS_THAN = 0x3c;
const GREATER_THAN = 0x3e;
const SLASH = 0x2f;
const QUOTES = new Set([0x22, 0x27]);
const SPACES = new Set([0x20, 0x09, 0x0a, 0x0d]);
// Whitespace, `/` or `>` ends a name, so `<rows` is no `<row`.
const NAME_ENDS = new Set([...SPACES, SLASH, GREATER_THAN]);

// A '<' that opens an element, a comment or an instruction; an end tag adds no node.
function elementsIn(text: Uint8Array): number {
    let elements = 0;
    // A plain walk: a call to indexOf per '<' costs more than it saves on a part of empty elements.
    for (let at = 0; at < text.length; at++) if (text[at] === LESS_THAN && text[at + 1] !== SLASH) elements++;
    return elements;
}

// Past a BOM, the XML declaration, comments and processing instructions; -1 for anything else, a DOCTYPE or UTF-16
// say, which a whole parse reads or refuses.
function rootStart(text: Buffer): number {
    let at = text[0] === 0xef && text[1] === 0xbb && text[2] === 0xbf ? 3 : 0;
    while (at < text.length) {
        if (SPACES.has(text[at])) at++;
        else if (text[at] !== LESS_THAN) return -1;
        else if (text[at + 1] === 0x3f) at = skipPast(text, '?>', at + 2);
        else if (text.toString('latin1', at, at + 4) === '<!--') at = skipPast(text, '-->', at + 4);
        else return text[at + 1] === 0x21 ? -1 : at;
    }
    return -1;
}

function skipPast(text: Buffer, close: string, from: number): number {
    const end = text.indexOf(close, from);
    return end < 0 ? text.length : end + close.length;
}

// The start tag at `at`, to past its `>`; an attribute value may hold `>`. An empty element has no children to batch.
function startTag(text: Buffer, at: number): { at: number; end: number; name: string } | undefined {
    if (at < 0) return undefined;
    let quote: number | undefined;
    for (let index = at + 1; index < text.length; index++) {
        const byte = text[index];
        if (quote !== undefined) {
            if (byte === quote) quote = undefined;
        } else if (QUOTES.has(byte)) quote = byte;
        else if (byte === LESS_THAN) return undefined;
        else if (byte === GREATER_THAN) {
            if (text[index - 1] === SLASH) return undefined;
            let nameEnd = at + 1;
            while (nameEnd < index && !NAME_ENDS.has(text[nameEnd])) nameEnd++;
            return { at, end: index + 1, name: text.toString('utf8', at + 1, nameEnd) };
        }
    }
    return undefined;
}

// Where a tag of exactly this name starts, not a longer name's.
function findTag(text: Buffer, open: Buffer, from: number): number {
    for (let at = text.indexOf(open, from); at >= 0; at = text.indexOf(open, at + 1))
        if (NAME_ENDS.has(text[at + open.length])) return at;
    return -1;
}
