// The vocabulary every OpenDocument file shares: its namespaces, lengths, colors and the names of its styles. A reader
// asks an element for its name or an attribute as the standard writes them, such as text:p, whatever prefixes the file
// itself declares. Each answer is charged to one budget for the whole read, so no file can make a reader look without
// end. A writer declares those same prefixes on the root of each part it makes.

import { hexChannels, isHexColor } from '@workspace/lib/constants/colors';
import type { Budget } from '../core/budget';
import { budget } from '../core/budget';
import type { XmlElement } from '../core/xml';
import { parseXml, xmlChild, xmlChildren, xmlElements, xmlText } from '../core/xml';

// The most on one element of 2,582 real files is 54. Past 128 the engine lists an element's attributes anew for each look
// at one, which would cost far more than odfAttr charges.
const MAX_ATTRIBUTES = 128;

// Parses a part of an OpenDocument file, and refuses one with an element of more attributes as a damaged one.
export function parseOdf(data: Uint8Array): XmlElement | null {
    return parseXml(data, { maxAttributes: MAX_ATTRIBUTES });
}

const OASIS = 'urn:oasis:names:tc:opendocument:xmlns:';

export const NAMESPACES = {
    calcext: 'urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0',
    chart: `${OASIS}chart:1.0`,
    config: `${OASIS}config:1.0`,
    dc: 'http://purl.org/dc/elements/1.1/',
    dr3d: `${OASIS}dr3d:1.0`,
    draw: `${OASIS}drawing:1.0`,
    drawooo: 'http://openoffice.org/2010/draw',
    fo: `${OASIS}xsl-fo-compatible:1.0`,
    loext: 'urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0',
    manifest: `${OASIS}manifest:1.0`,
    meta: `${OASIS}meta:1.0`,
    number: `${OASIS}datastyle:1.0`,
    // The prefix of a formula's text, which no element or attribute has.
    of: `${OASIS}of:1.2`,
    office: `${OASIS}office:1.0`,
    ooo: 'http://openoffice.org/2004/office',
    presentation: `${OASIS}presentation:1.0`,
    style: `${OASIS}style:1.0`,
    svg: `${OASIS}svg-compatible:1.0`,
    table: `${OASIS}table:1.0`,
    text: `${OASIS}text:1.0`,
    xlink: 'http://www.w3.org/1999/xlink',
} as const;

export type OdfPrefix = keyof typeof NAMESPACES;
export type OdfName = `${OdfPrefix}:${string}`;

const NAMESPACE_BY_PREFIX: ReadonlyMap<string, string> = new Map(Object.entries(NAMESPACES));
const PREFIX_BY_NAMESPACE: ReadonlyMap<string, string> = new Map(
    Object.entries(NAMESPACES).map(([prefix, ns]) => [ns, prefix]),
);

// Each name the code asks for, taken apart once. None is ever a file's own.
const resolvedNames = new Map<OdfName, { ns: string; local: string; suffix: string }>();

function resolved(name: OdfName): { ns: string; local: string; suffix: string } {
    const known = resolvedNames.get(name);
    if (known) return known;
    const colon = name.indexOf(':');
    const made = {
        ns: NAMESPACE_BY_PREFIX.get(name.slice(0, colon)) ?? '',
        local: name.slice(colon + 1),
        suffix: name.slice(colon),
    };
    resolvedNames.set(name, made);
    return made;
}

// What the read under way may still do. It is the module's, so that no reader can leave it out, and a read is
// synchronous, so no other read charges it meanwhile.
let left: Budget = budget(Number.POSITIVE_INFINITY, '');

// For openPackage alone.
export function startOdfWork(units: number, tooLarge: string): void {
    left = budget(units, tooLarge);
}

// The functions below charge a unit for each child or attribute they look at and each character they hand out. A reader
// charges by hand only what it makes more of than the file holds, such as a repeat.
export const odfWork: Budget = {
    charge: (units) => left.charge(units),
    affords: (units) => left.affords(units),
    spend: (units) => left.spend(units),
};

// No name of the standard is as long, so a file can't make one dear to look up.
const MAX_NAME_LENGTH = 64;

// The element's name as the standard writes it. One in any other namespace has none, so it matches no name. The standard
// has no table in a shape, so LibreOffice writes that one's elements in a namespace of its own. Asking for it
// charges nothing, as the look that handed out the element did.
export function odfName({ ns, local }: XmlElement): string | undefined {
    const prefix = local.length <= MAX_NAME_LENGTH && PREFIX_BY_NAMESPACE.get(ns);
    if (prefix === 'loext' && /^(covered-)?table\b/.test(local)) return `table:${local}`;
    return prefix ? `${prefix}:${local}` : undefined;
}

export function odfAttr({ attributes, attributeNs }: XmlElement, name: OdfName): string | undefined {
    const { ns, suffix } = resolved(name);
    let looked = 1;
    let value: string | undefined;
    for (const written in attributeNs) {
        looked++;
        if (attributeNs[written] !== ns || !written.endsWith(suffix)) continue;
        value = attributes[written];
        break;
    }
    odfWork.charge(looked + (value?.length ?? 0));
    return value;
}

// The text and the elements right inside, in order.
export function odfContent(element: XmlElement): (XmlElement | string)[] {
    const content = element.children.filter((child) => typeof child === 'string' || 'name' in child);
    odfWork.charge(
        content.reduce(
            (sum, child) => sum + (typeof child === 'string' ? child.length : 0),
            1 + element.children.length,
        ),
    );
    return content;
}

export function odfElements(element: XmlElement): XmlElement[] {
    odfWork.charge(1 + element.children.length);
    return xmlElements(element);
}

export function odfChildren(element: XmlElement, name: OdfName): XmlElement[] {
    const { ns, local } = resolved(name);
    odfWork.charge(1 + element.children.length);
    return xmlChildren(element, ns, local);
}

export function odfChild(element: XmlElement, name: OdfName): XmlElement | undefined {
    const { ns, local } = resolved(name);
    odfWork.charge(1 + element.children.length);
    return xmlChild(element, ns, local);
}

// The text right inside, as written.
export function odfText(element: XmlElement): string {
    const text = xmlText(element);
    odfWork.charge(1 + element.children.length + text.length);
    return text;
}

// The xmlns declarations of a part's root, each with the space before it.
export function namespaceDeclarations(prefixes: readonly OdfPrefix[]): string {
    return prefixes.map((prefix) => ` xmlns:${prefix}="${NAMESPACES[prefix]}"`).join('');
}

const POINTS_PER_UNIT: ReadonlyMap<string, number> = new Map([
    ['cm', 72 / 2.54],
    ['mm', 72 / 25.4],
    ['in', 72],
    ['pc', 12],
    ['pt', 1],
    ['px', 0.75],
]);

// A length in points. A percentage, a word or a number without a unit is no length.
export function readLength(value: string | undefined): number | undefined {
    const [, number, unit = ''] = value?.slice(0, 64).match(/^\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))([a-z]{2})\s*$/) ?? [];
    const points = POINTS_PER_UNIT.get(unit);
    return points === undefined ? undefined : Number(number) * points;
}

// Points as a length, no finer than any reader draws.
export function pt(points: number): string {
    return `${Math.round(points * 1000) / 1000}pt`;
}

// A share such as an opacity, from 0 to 1, written as a percentage or as the number it is.
export function readShare(value: string | undefined): number | undefined {
    const [, number, percent] = value?.slice(0, 64).match(/^\s*(\d+(?:\.\d*)?|\.\d+)(%?)\s*$/) ?? [];
    return number === undefined ? undefined : Math.min(1, Number(number) / (percent ? 100 : 1));
}

export function percentOf(share: number): string {
    return `${Math.round(share * 1000) / 10}%`;
}

// A color as Eigen stores one, #rrggbb, or #rrggbbaa where it lets something through.
export function readColor(value: string | undefined, opacity = 1): string | undefined {
    if (value === undefined || !isHexColor(value, [6])) return undefined;
    const alpha = Math.round(opacity * 255);
    return `${value.toLowerCase()}${alpha < 255 ? alpha.toString(16).padStart(2, '0') : ''}`;
}

// One of Eigen's colors as OpenDocument writes it, its opacity a property of its own. Undefined for one that paints
// nothing.
export function colorAndOpacity(color: string, opacity = 1): { color: string; opacity: number } | undefined {
    const channels = hexChannels(color, [3, 6, 8]);
    if (!channels || channels.alpha === 0) return undefined;
    const digits = color.length === 4 ? color.replace(/[^#]/g, '$&$&') : color.slice(0, 7);
    return { color: digits.toLowerCase(), opacity: channels.alpha * opacity };
}

// The three widths a border may name in place of a length. Excel names the first and the last, and writes 2pt between.
const BORDER_WIDTHS: ReadonlyMap<string, number> = new Map([
    ['thin', 1],
    ['medium', 2],
    ['thick', 3],
]);

// One side of a border, its width in points and its style as the file names it, such as solid or dash-dot. None for one
// that draws nothing.
export function readBorder(value: string | undefined): { width: number; style: string; color: string } | undefined {
    const words = value?.slice(0, 64).trim().split(/\s+/) ?? [];
    const width = firstOf(words, (word) => BORDER_WIDTHS.get(word) ?? readLength(word)) ?? 1;
    const style = words.find((word) => /^[a-z]+(-[a-z]+)*$/.test(word) && !BORDER_WIDTHS.has(word));
    if (!style || style === 'none' || style === 'hidden' || width <= 0) return undefined;
    return { width, style, color: firstOf(words, (word) => readColor(word)) ?? '#000000' };
}

// The first value `read` finds in the items, in their order.
export function firstOf<T, V>(items: readonly T[], read: (item: T) => V | undefined): V | undefined {
    for (const item of items) {
        const value = read(item);
        if (value !== undefined) return value;
    }
    return undefined;
}

// A count such as the spaces of a text:s or the columns a cell spans: one where the file says nothing it can mean, and
// `most` where it says more.
export function readCount(value: string | undefined, most: number): number {
    return Math.min(value !== undefined && /^\d+$/.test(value) ? Math.max(1, Number(value)) : 1, most);
}

// A style's name is an XML name, so a character of the name people see that has no place in one is written as its code
// between underscores, such as Heading_20_1 for Heading 1. No XML name starts with a digit, a dash or a dot.
export function styleNameOf(displayName: string): string {
    return displayName.replace(/^[0-9.-]|[^A-Za-z0-9.-]/g, (character) => `_${character.charCodeAt(0).toString(16)}_`);
}

// The name people see, off a style that gives no display name.
export function displayNameOf(styleName: string): string {
    return styleName.replace(/_([0-9a-f]{1,4})_/g, (_, code) => String.fromCharCode(Number.parseInt(code, 16)));
}

// The formats OpenDocument itself defines for a number, which HTML's numbered lists have too, by the same names.
export const NUMBER_FORMATS: ReadonlySet<string> = new Set(['1', 'a', 'A', 'i', 'I']);

// The levels a list has. One nested deeper is of the last.
export const LIST_LEVELS = 10;

// The most columns of a text document's table: fitting them can cost their number squared, and no real one comes near.
export const MAX_TABLE_COLUMNS = 1000;
