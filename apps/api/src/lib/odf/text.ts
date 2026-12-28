// The text of an OpenDocument paragraph, both ways. XML collapses its white space, so spaces past the first, tabs and
// line breaks are elements, and a word's look is the span around it. readText gives a reader the paragraph as pieces
// in order, each with the look its spans state and the link it is in. textXml and textPropertiesXml write the same.

import type { EigenFont } from '@workspace/lib/constants/fonts';
import { EIGEN_FONTS } from '@workspace/lib/constants/fonts';
import { escapeXml, escapeXmlText } from '@workspace/lib/xml';
import type { Budget } from '../core/budget';
import type { XmlElement } from '../core/xml';
import type { OdfName } from './odf';
import {
    elementWork,
    odfAttr,
    odfLongAttr,
    odfName,
    percentOf,
    pt,
    readColor,
    readCount,
    readLength,
    readShare,
} from './odf';
import type { OdfStyles, StyleChain } from './styles';

export type TextProperties = {
    // The name of a font face the part declares. Read from a file it may name a family.
    font?: string;
    sizePt?: number;
    color?: string;
    letterSpacingPt?: number;
    bold?: boolean;
    italic?: boolean;
    underline?: boolean;
    strike?: boolean;
    // From 0 to 1. No property of the standard, but LibreOffice's.
    opacity?: number;
};

// The color of text a program draws in its own, black or white by what is behind it.
export const AUTO_COLOR = 'auto';

export type OdfLink = { href: string; title: string | undefined };

export type TextPiece =
    | { kind: 'text'; text: string; properties: TextProperties; link?: OdfLink }
    | { kind: 'break' }
    // A drawing or a note, which each format reads its own way.
    | { kind: 'object'; element: XmlElement };

// What a paragraph holds that is no part of its text: a comment, a note about how a word is said, and a script.
const UNREAD = new Set(['office:annotation', 'text:ruby-text', 'text:script']);

type Place = { properties: TextProperties; link?: OdfLink };

// `work` is charged for each element and each character before it is read, a space a text:s asks for too. LibreOffice
// writes the white space of a spreadsheet's cell as it is, against the standard, so a cell's text is `kept`. `fields` is
// what a field shows in this place by its name, such as text:page-number on a slide that draws its master's; any other
// shows the text it holds.
export function readText(
    paragraph: XmlElement,
    styles: OdfStyles,
    work: Budget,
    whiteSpace: 'collapsed' | 'kept' = 'collapsed',
    fields?: ReadonlyMap<string, string>,
): TextPiece[] {
    const pieces: TextPiece[] = [];
    // White space at the start or after other white space draws nothing.
    let collapsing = true;
    const push = (text: string, { properties, link }: Place) => {
        if (text) pieces.push({ kind: 'text', text, properties, link });
    };
    const walk = (parent: XmlElement, place: Place) => {
        for (const child of parent.children) {
            if (typeof child === 'string') {
                work.charge(child.length);
                if (whiteSpace === 'kept') {
                    push(child, place);
                    continue;
                }
                const single = child.replace(/[ \t\r\n]+/g, ' ');
                push(collapsing && single.startsWith(' ') ? single.slice(1) : single, place);
                if (single) collapsing = single.endsWith(' ');
                continue;
            }
            if (!('name' in child)) continue;
            work.charge(elementWork(child));
            const name = odfName(child) ?? '';
            if (UNREAD.has(name)) continue;
            const field = fields?.get(name);
            if (name === 'text:s') {
                const count = readCount(odfAttr(child, 'text:c'));
                work.charge(count);
                push(' '.repeat(count), place);
            } else if (name === 'text:tab') push('\t', place);
            else if (field !== undefined) {
                work.charge(field.length);
                push(field, place);
            } else if (name === 'text:line-break') pieces.push({ kind: 'break' });
            else if (name.startsWith('draw:') || name === 'text:note') pieces.push({ kind: 'object', element: child });
            else {
                walkInside(child, name, place);
                continue;
            }
            collapsing = false;
        }
    };
    const walkInside = (element: XmlElement, name: string, place: Place) => {
        if (name !== 'text:span' && name !== 'text:a') return walk(element, place);
        const chain = styles.chain('text', odfAttr(element, 'text:style-name'));
        if (chain.property('style:text-properties', 'text:display') === 'none') return;
        const href = name === 'text:a' ? odfLongAttr(element, 'xlink:href') : undefined;
        walk(element, {
            properties: { ...place.properties, ...readTextProperties(chain) },
            link: href === undefined ? place.link : { href, title: odfAttr(element, 'office:title') },
        });
    };
    work.charge(elementWork(paragraph));
    walk(paragraph, { properties: {} });
    return pieces;
}

// What a chain's styles state of the look of text. A property none states is absent, so what is around the text
// decides it.
export function readTextProperties(chain: Pick<StyleChain, 'property'>): TextProperties {
    const property = (...names: OdfName[]) => chain.property('style:text-properties', ...names);
    const weight = property('fo:font-weight');
    const slant = property('fo:font-style');
    const underline = property('style:text-underline-style');
    const strike = property('style:text-line-through-style', 'style:text-line-through-type');
    const font = property('style:font-name', 'fo:font-family');
    const sizePt = readLength(property('fo:font-size'));
    const spacing = property('fo:letter-spacing');
    const letterSpacingPt = spacing === 'normal' ? 0 : readLength(spacing);
    const color = statedColor(chain);
    const opacity = readShare(property('loext:opacity'));
    return {
        ...(font !== undefined && { font }),
        ...(sizePt !== undefined && sizePt > 0 && { sizePt }),
        ...(color !== undefined && { color }),
        ...(letterSpacingPt !== undefined && { letterSpacingPt }),
        ...(weight !== undefined && { bold: weight === 'bold' || Number(weight) >= 600 }),
        ...(slant !== undefined && { italic: slant === 'italic' || slant === 'oblique' }),
        ...(underline !== undefined && { underline: underline !== 'none' }),
        ...(strike !== undefined && { strike: strike !== 'none' }),
        ...(opacity !== undefined && { opacity }),
    };
}

// The color of text as a hex, or none for what a program draws in its own text color.
export function readTextColor(chain: Pick<StyleChain, 'property'>): string | undefined {
    const color = statedColor(chain);
    return color === AUTO_COLOR ? undefined : color?.toUpperCase();
}

function statedColor(chain: Pick<StyleChain, 'property'>): string | undefined {
    const properties = 'style:text-properties';
    const stated = chain.property(properties, 'style:use-window-font-color', 'fo:color');
    if (stated === 'true') return AUTO_COLOR;
    return readColor(stated === 'false' ? chain.property(properties, 'fo:color') : stated);
}

// Text with its line breaks, tabs and spaces as elements. `collapsing` says that nothing but white space or an element
// stands before it in its paragraph, where a reader drops a plain space.
export function textXml(text: string, collapsing: boolean): string {
    return escapeXmlText(text).replace(/\t|\r\n?|\n| +/g, (match, at: number, whole: string) => {
        if (match === '\t') return '<text:tab/>';
        if (!match.startsWith(' ')) return '<text:line-break/>';
        const dropped = at === 0 ? collapsing : /[\t\r\n]/.test(whole.charAt(at - 1));
        const spaces = match.length - (dropped ? 0 : 1);
        return `${dropped ? '' : ' '}${spaces === 0 ? '' : `<text:s text:c="${spaces}"/>`}`;
    });
}

// Written for the three scripts OpenDocument tells apart, since Eigen has one look for all.
export function textPropertiesXml(properties: TextProperties): string {
    const { font, sizePt, color, letterSpacingPt, bold, italic, underline, strike, opacity } = properties;
    const scripts = (name: (script: string) => string, value: string) =>
        ['', '-asian', '-complex'].map((script) => ` ${name(script)}="${value}"`).join('');
    const attributes = [
        color !== undefined && ` fo:color="${color}"`,
        letterSpacingPt !== undefined && ` fo:letter-spacing="${pt(letterSpacingPt)}"`,
        font !== undefined && scripts((script) => `style:font-name${script}`, escapeXml(font)),
        sizePt !== undefined && scripts((script) => `${script ? 'style' : 'fo'}:font-size${script}`, pt(sizePt)),
        bold !== undefined &&
            scripts((script) => `${script ? 'style' : 'fo'}:font-weight${script}`, bold ? 'bold' : 'normal'),
        italic !== undefined &&
            scripts((script) => `${script ? 'style' : 'fo'}:font-style${script}`, italic ? 'italic' : 'normal'),
        underline !== undefined &&
            (underline
                ? ' style:text-underline-style="solid" style:text-underline-width="auto" style:text-underline-color="font-color"'
                : ' style:text-underline-style="none"'),
        strike !== undefined &&
            ` style:text-line-through-style="${strike ? 'solid' : 'none'}"${strike ? ' style:text-line-through-type="single"' : ''}`,
        opacity !== undefined && ` loext:opacity="${percentOf(opacity)}"`,
    ].filter(Boolean);
    return attributes.length === 0 ? '' : `<style:text-properties${attributes.join('')}/>`;
}

const GENERIC_FAMILIES: Record<EigenFont['category'], string> = {
    'sans-serif': 'swiss',
    serif: 'roman',
    monospace: 'modern',
    'hand-drawn': 'script',
};

// The fonts a part's styles name. A computer without one goes by its kind.
export function fontFacesXml(fonts: string[]): string {
    const faces = fonts.map((font) => {
        const { category = 'sans-serif' } = EIGEN_FONTS.find(({ name }) => name === font) ?? {};
        const name = escapeXml(font);
        return `<style:font-face style:name="${name}" svg:font-family="'${name}'" style:font-family-generic="${GENERIC_FAMILIES[category]}"/>`;
    });
    return `<office:font-face-decls>${faces.join('')}</office:font-face-decls>`;
}
