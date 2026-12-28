// The vocabulary every OpenDocument file shares: its namespaces, lengths, colors and the names of its styles. A reader
// asks an element for its name or an attribute as the standard writes them, such as text:p, whatever prefixes the file
// itself declares. A writer declares those same prefixes on the root of each part it makes.

import { hexChannels, isHexColor } from '@workspace/lib/constants/colors';
import type { XmlElement } from '../core/xml';
import { parseXml, xmlAttr, xmlChild, xmlChildren } from '../core/xml';

const OASIS = 'urn:oasis:names:tc:opendocument:xmlns:';

const NAMESPACES = {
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

function resolved(name: OdfName): [ns: string, local: string] {
    const colon = name.indexOf(':');
    return [NAMESPACE_BY_PREFIX.get(name.slice(0, colon)) ?? '', name.slice(colon + 1)];
}

// The element's name as the standard writes it. One in any other namespace has none, so it matches no name.
export function odfName(element: XmlElement): string | undefined {
    const prefix = PREFIX_BY_NAMESPACE.get(element.ns);
    return prefix && `${prefix}:${element.local}`;
}

// The most on one element of 2,559 real files is 54.
const MAX_ATTRIBUTES = 256;

// Parses a part of an OpenDocument file. A lookup goes through an element's attributes, and what a style names is looked
// into again by all that wear it, so a part with an element of too many is refused as a damaged one is.
export function parseOdf(data: Uint8Array): XmlElement | null {
    return parseXml(data, { maxAttributes: MAX_ATTRIBUTES });
}

// What an element costs a read's budget each time it is visited, where a character costs 1: the looking up of what it
// names, and its own size.
const VISIT = 16;
export function elementWork({ attributes, children }: XmlElement): number {
    let work = VISIT + children.length;
    for (const name in attributes) work += attributes[name].length;
    return work;
}

// Twice the longest value in 2,591 real files but those of odfLongAttr.
const MAX_VALUE_LENGTH = 1024;

// A value past the bound reads as absent: a file of a few KB can hold one of megabytes, and a style's is read again for
// every element that wears it.
export function odfAttr(element: XmlElement, name: OdfName): string | undefined {
    const value = odfLongAttr(element, name);
    return value !== undefined && value.length <= MAX_VALUE_LENGTH ? value : undefined;
}

// For a value that is long by nature, such as a formula, a link, a text or a path. Its caller reads it once an element
// and bounds what it does with it.
export function odfLongAttr(element: XmlElement, name: OdfName): string | undefined {
    return xmlAttr(element, ...resolved(name));
}

export function odfChild(element: XmlElement, name: OdfName): XmlElement | undefined {
    return xmlChild(element, ...resolved(name));
}

export function odfChildren(element: XmlElement, name: OdfName): XmlElement[] {
    return xmlChildren(element, ...resolved(name));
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

// A count such as the spaces of a text:s or the columns a cell spans: one where the file says nothing it can mean.
export function readCount(value: string | undefined): number {
    return value !== undefined && /^\d+$/.test(value) ? Math.max(1, Number(value)) : 1;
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
