// The vocabulary every OpenDocument file shares: its namespaces, its lengths and the names of its styles. A reader asks
// an element for its name or an attribute as the standard writes them, such as text:p, whatever prefixes the file
// itself declares. A writer declares those same prefixes on the root of each part it makes.

import type { XmlElement } from '../core/xml';
import { xmlAttr, xmlChild, xmlChildren } from '../core/xml';

const OASIS = 'urn:oasis:names:tc:opendocument:xmlns:';

const NAMESPACES = {
    calcext: 'urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0',
    config: `${OASIS}config:1.0`,
    dc: 'http://purl.org/dc/elements/1.1/',
    draw: `${OASIS}drawing:1.0`,
    fo: `${OASIS}xsl-fo-compatible:1.0`,
    loext: 'urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0',
    manifest: `${OASIS}manifest:1.0`,
    meta: `${OASIS}meta:1.0`,
    number: `${OASIS}datastyle:1.0`,
    // The prefix of a formula's text, which no element or attribute has.
    of: `${OASIS}of:1.2`,
    office: `${OASIS}office:1.0`,
    ooo: 'http://openoffice.org/2004/office',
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

// Ten times the longest style name in 2,591 real files, and no other value but those of odfLongAttr comes near one.
const MAX_VALUE_LENGTH = 4096;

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
