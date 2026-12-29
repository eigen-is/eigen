// The text of an OpenDocument paragraph, both ways. XML collapses its white space, so spaces past the first, tabs and
// line breaks are elements, and a word's look is the span around it. readText gives a reader the paragraph as pieces
// in order, each with the look its spans state and the link it is in. textXml and textPropertiesXml write the same.

import { EIGEN_FONTS } from '@workspace/lib/constants/fonts';
import { escapeXml, escapeXmlText } from '@workspace/lib/xml';
import type { XmlElement } from '../core/xml';
import type { OdfName } from './odf';
import {
    odfAttr,
    odfContent,
    odfName,
    odfWork,
    percentOf,
    pt,
    readColor,
    readCount,
    readLength,
    readShare,
} from './odf';
import type { OdfStyles, StyleChain } from './styles';
import { GENERIC_FAMILIES } from './styles';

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
    // Null where a style states none, over what is around it.
    caps?: 'all' | 'small' | null;
    position?: 'superscript' | 'subscript' | null;
    background?: string | null;
};

// The color of text a program draws in its own, black or white by what is behind it.
export const AUTO_COLOR = 'auto';

export type OdfLink = { href: string; title: string | undefined };

export type TextPiece =
    // `spans` are the styles of the spans around it, outermost first, for a reader that knows one by its name.
    | { kind: 'text'; text: string; properties: TextProperties; spans: readonly StyleChain[]; link?: OdfLink }
    | { kind: 'break' }
    // A drawing, a note or a field `fields` leaves to the reader, which each format reads its own way.
    | { kind: 'object'; element: XmlElement };

// What a paragraph holds that is no part of its text: a comment, a note about how a word is said, and a script.
const UNREAD = new Set(['office:annotation', 'text:ruby-text', 'text:script']);

type Place = { properties: TextProperties; spans: readonly StyleChain[]; link?: OdfLink };

// The field that shows each number of a page.
export const PAGE_NUMBER_FIELDS = { page: 'text:page-number', pages: 'text:page-count' } as const;

// Far more than any real text:s asks for.
const MAX_SPACES = 10_000;

// LibreOffice writes the white space of a spreadsheet's cell as it is, against the standard, so a cell's text is `kept`.
// `fields` is what a field shows in this place by its name, such as text:page-number on a slide that draws its master's;
// null hands the reader the field itself, and any other shows the text it holds.
export function readText(
    paragraph: XmlElement,
    styles: OdfStyles,
    whiteSpace: 'collapsed' | 'kept' = 'collapsed',
    fields?: ReadonlyMap<string, string | null>,
): TextPiece[] {
    const pieces: TextPiece[] = [];
    // White space at the start or after other white space draws nothing.
    let collapsing = true;
    const push = (text: string, { properties, spans, link }: Place) => {
        if (!text) return;
        const last = pieces.at(-1);
        // A tab, a space or a comment cuts the text of one place, which stays one piece.
        if (last?.kind === 'text' && last.properties === properties && last.link === link) {
            last.text += text;
            return;
        }
        // Every piece in a link hands the link out again.
        if (link) odfWork.charge(link.href.length + (link.title?.length ?? 0));
        pieces.push({ kind: 'text', text, properties, spans, link });
    };
    // Text no part of the paragraph's own holds.
    const make = (text: string, place: Place) => {
        odfWork.charge(text.length);
        push(text, place);
    };
    const walk = (parent: XmlElement, place: Place) => {
        for (const child of odfContent(parent)) {
            if (typeof child === 'string') {
                if (whiteSpace === 'kept') {
                    push(child, place);
                    continue;
                }
                const single = child.replace(/[ \t\r\n]+/g, ' ');
                push(collapsing && single.startsWith(' ') ? single.slice(1) : single, place);
                if (single) collapsing = single.endsWith(' ');
                continue;
            }
            const name = odfName(child) ?? '';
            if (UNREAD.has(name)) continue;
            const field = fields?.get(name);
            if (name === 'text:s') make(' '.repeat(readCount(odfAttr(child, 'text:c'), MAX_SPACES)), place);
            else if (name === 'text:tab') push('\t', place);
            else if (typeof field === 'string') make(field, place);
            else if (name === 'text:line-break') pieces.push({ kind: 'break' });
            else if (field === null || name.startsWith('draw:') || name === 'text:note')
                pieces.push({ kind: 'object', element: child });
            else {
                walkInside(child, name, place);
                continue;
            }
            collapsing = false;
        }
    };
    const walkInside = (element: XmlElement, name: string, place: Place) => {
        // A variable that isn't displayed holds its text all the same. A hidden text holds none, and LibreOffice sets
        // text:is-hidden on the ones that show.
        if (odfAttr(element, 'text:display') === 'none') return;
        if (name !== 'text:span' && name !== 'text:a') return walk(element, place);
        const chain = styles.chain('text', odfAttr(element, 'text:style-name'));
        if (chain.property('style:text-properties', 'text:display') === 'none') return;
        const href = name === 'text:a' ? odfAttr(element, 'xlink:href') : undefined;
        odfWork.charge(place.spans.length);
        walk(element, {
            spans: [...place.spans, chain],
            properties: { ...place.properties, ...readTextProperties(chain) },
            link: href === undefined ? place.link : { href, title: odfAttr(element, 'office:title') },
        });
    };
    walk(paragraph, { properties: {}, spans: [] });
    return pieces;
}

// What a chain's styles state of the look of text. A property none states is absent, so what is around the text
// decides it.
export function readTextProperties(chain: Pick<StyleChain, 'property'>): TextProperties {
    const property = (...names: OdfName[]) => chain.property('style:text-properties', ...names);
    const weight = property('fo:font-weight');
    const slant = property('fo:font-style');
    const underline = property('style:text-underline-style', 'style:text-underline-type');
    const strike = property('style:text-line-through-style', 'style:text-line-through-type');
    const font = property('style:font-name', 'fo:font-family');
    const sizePt = readLength(property('fo:font-size'));
    const spacing = property('fo:letter-spacing');
    const letterSpacingPt = spacing === 'normal' ? 0 : readLength(spacing);
    const color = statedColor(chain);
    const opacity = readShare(property('loext:opacity'));
    const transform = property('fo:text-transform');
    const variant = property('fo:font-variant');
    const position = readPosition(property('style:text-position'));
    const fill = property('fo:background-color');
    const background = fill === 'transparent' ? null : readColor(fill);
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
        ...((transform ?? variant) !== undefined && {
            caps: transform === 'uppercase' ? 'all' : variant === 'small-caps' ? 'small' : null,
        }),
        ...(position !== undefined && { position }),
        ...(background !== undefined && { background }),
    };
}

// How far text is raised, and at what share of its size: at its full size it only sits off the line.
function readPosition(value: string | undefined): TextProperties['position'] {
    const [, raised, size] = value?.slice(0, 64).match(/^\s*(super|sub|[+-]?[\d.]+%)(?:\s+([\d.]+%))?\s*$/) ?? [];
    if (raised === undefined) return undefined;
    const by = raised === 'super' ? 1 : raised === 'sub' ? -1 : Number.parseFloat(raised);
    if (!by || size === '100%') return null;
    return by > 0 ? 'superscript' : 'subscript';
}

// The color of text, or none for what a program draws in its own text color.
export function readTextColor(chain: Pick<StyleChain, 'property'>): string | undefined {
    const color = statedColor(chain);
    return color === AUTO_COLOR ? undefined : color;
}

function statedColor(chain: Pick<StyleChain, 'property'>): string | undefined {
    const properties = 'style:text-properties';
    const stated = chain.property(properties, 'style:use-window-font-color', 'fo:color');
    if (stated === 'true') return AUTO_COLOR;
    return readColor(stated === 'false' ? chain.property(properties, 'fo:color') : stated);
}

// The side a paragraph's text stands on, none for the left. LibreOffice's Writer and Impress put `start` right where the
// text runs from the right, and Calc doesn't.
export function textAlignOf(chain: Pick<StyleChain, 'property'>): 'center' | 'right' | 'justify' | null {
    const property = (name: OdfName) => chain.property('style:paragraph-properties', name);
    const align = property('fo:text-align') ?? 'start';
    if (align === 'center' || align === 'right' || align === 'justify') return align;
    const fromRight = property('style:writing-mode')?.startsWith('rl');
    return align === (fromRight ? 'start' : 'end') ? 'right' : null;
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

// Raised and lowered as far and as small as LibreOffice's own.
const POSITIONS = { superscript: 'super 58%', subscript: 'sub 58%', none: '0% 100%' };

// LibreOffice holds the two attributes as one property, which the last one decides.
const CAPS = {
    all: ' fo:font-variant="normal" fo:text-transform="uppercase"',
    small: ' fo:text-transform="none" fo:font-variant="small-caps"',
    none: ' fo:font-variant="normal" fo:text-transform="none"',
};

// Written for the three scripts OpenDocument tells apart, since Eigen has one look for all. A font goes by its name and
// its family, as LibreOffice reads the name alone in a text and the family alone in a chart.
export function textPropertiesXml(properties: TextProperties): string {
    const { font, sizePt, color, letterSpacingPt, bold, italic, underline, strike, opacity } = properties;
    const { caps, position, background } = properties;
    const scripts = (name: (script: string) => string, value: string) =>
        ['', '-asian', '-complex'].map((script) => ` ${name(script)}="${value}"`).join('');
    const attributes = [
        color !== undefined && (color === AUTO_COLOR ? ' style:use-window-font-color="true"' : ` fo:color="${color}"`),
        letterSpacingPt !== undefined && ` fo:letter-spacing="${pt(letterSpacingPt)}"`,
        font !== undefined && scripts((script) => `style:font-name${script}`, escapeXml(font)),
        font !== undefined && ` fo:font-family="'${escapeXml(font)}'"`,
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
        caps !== undefined && CAPS[caps ?? 'none'],
        position !== undefined && ` style:text-position="${POSITIONS[position ?? 'none']}"`,
        background !== undefined && ` fo:background-color="${background ?? 'transparent'}"`,
    ].filter(Boolean);
    return attributes.length === 0 ? '' : `<style:text-properties${attributes.join('')}/>`;
}

// The fonts a part's styles name. A computer without one draws in the files the package carries for it, by their paths,
// or else goes by its kind.
export function fontFacesXml(fonts: string[], files?: ReadonlyMap<string, readonly string[]>): string {
    const faces = fonts.map((font) => {
        const { category = 'sans-serif' } = EIGEN_FONTS.find(({ name }) => name === font) ?? {};
        const name = escapeXml(font);
        const attributes = `style:name="${name}" svg:font-family="'${name}'" style:font-family-generic="${GENERIC_FAMILIES[category]}"`;
        const uris = (files?.get(font) ?? []).map(
            (path) =>
                `<svg:font-face-uri xlink:href="${path}" xlink:type="simple"><svg:font-face-format svg:string="truetype"/></svg:font-face-uri>`,
        );
        return uris.length > 0
            ? `<style:font-face ${attributes}><svg:font-face-src>${uris.join('')}</svg:font-face-src></style:font-face>`
            : `<style:font-face ${attributes}/>`;
    });
    return `<office:font-face-decls>${faces.join('')}</office:font-face-decls>`;
}
