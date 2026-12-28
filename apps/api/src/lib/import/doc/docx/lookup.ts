// The docx reader's lookups into an element, which its files share: WordprocessingML's children, attributes and
// lengths, what a drawing's graphic holds, and VML's styles and lengths. An absent element holds nothing, so lookups
// chain.

import { TWIPS_PER_POINT } from '@workspace/lib/docs/eigendoc';
import type { XmlElement } from '../../../core/xml';
import { hasXmlName, xmlAttr, xmlChild, xmlElements } from '../../../core/xml';
import {
    A_NS,
    alternativeFor,
    EMU_PER_PX,
    emu,
    isAlternateContent,
    isOnElement,
    MAX_MEASURE_CHARS,
    measure,
    W_NS,
} from '../../../ooxml/ooxml';

// Requires names prefixes, not namespaces: Word's spellings of the namespaces this reader reads.
const WORD_PREFIXES = new Set([
    'w',
    'w14',
    'w15',
    'wp',
    'wp14',
    'wps',
    'wpg',
    'wpc',
    'a',
    'a14',
    'asvg',
    'pic',
    'v',
    'o',
    'w10',
    'm',
    'mc',
    'r',
]);

export const wordAlternative = alternativeFor(WORD_PREFIXES);

export function w(element: XmlElement | undefined, local: string): string | undefined {
    return element && xmlAttr(element, W_NS, local);
}

export function wChild(element: XmlElement | undefined, local: string): XmlElement | undefined {
    return element && xmlChild(element, W_NS, local);
}

export function onOff(element: XmlElement | undefined): boolean | undefined {
    return isOnElement(element, W_NS);
}

// A number attribute rounded to a whole one. Word writes integers, but a generator may write a fraction. A value longer
// than any real number is none, unread, as emu() refuses one, so a drawing's offset or size has the bound every other
// length has.
export function roundedInt(value: string | undefined): number | undefined {
    if (value === undefined || value.length > MAX_MEASURE_CHARS) return undefined;
    const number = Number.parseFloat(value);
    return Number.isFinite(number) ? Math.round(number) : undefined;
}

// A drawing's size, a wp:extent's or an a:ext's, in whole EMU. A side that is missing, no number or not positive is 0,
// which every caller reads as no size.
export function extentOf(ext: XmlElement | undefined): { cx: number; cy: number } {
    const side = (name: string) => Math.max(0, roundedInt(ext && xmlAttr(ext, '', name)) ?? 0);
    return { cx: side('cx'), cy: side('cy') };
}

// What a drawing's graphic holds, when it holds one thing alone, such as a picture, a chart or a wps shape.
export function loneGraphic(frame: XmlElement): XmlElement | undefined {
    const graphic = xmlChild(frame, A_NS, 'graphic');
    const data = graphic && xmlChild(graphic, A_NS, 'graphicData');
    const [first, ...others] = data ? xmlElements(data) : [];
    return others.length === 0 ? first : undefined;
}

export function twipsOf(value: string | undefined): number | undefined {
    return measure(value, TWIPS_PER_POINT);
}

export function halfPointsOf(value: string | undefined): number | undefined {
    return measure(value, 2);
}

// Document order; a match's own content and a text box's are not searched, and of an mc:AlternateContent only the
// branch Word reads.
export function descendants(root: XmlElement, ns: string, local: string): XmlElement[] {
    const found: XmlElement[] = [];
    const stack = xmlElements(root).reverse();
    for (let element = stack.pop(); element; element = stack.pop()) {
        if (hasXmlName(element, ns, local)) found.push(element);
        else if (!hasXmlName(element, W_NS, 'txbxContent')) {
            const children = isAlternateContent(element) ? wordAlternative(element) : xmlElements(element);
            for (let index = children.length - 1; index >= 0; index--) stack.push(children[index]);
        }
    }
    return found;
}

// A VML element's CSS style, its names and values in lower case.
export function vmlStyle(element: XmlElement): Map<string, string> {
    return new Map(
        (xmlAttr(element, '', 'style') ?? '')
            .split(';')
            .map((part) => part.split(':').map((side) => side.trim().toLowerCase()))
            .filter((pair): pair is [string, string] => pair.length === 2 && !!pair[0] && !!pair[1]),
    );
}

// A VML length in px. A number with no unit is px in the CSS style, as a browser reads it, and EMU in an attribute such
// as an inset or a stroke weight, as LibreOffice reads them. A value longer than any real length is none, unread, as
// emu() and measure() refuse one.
export function vmlPx(value: string | undefined, unitless: 'px' | 'emu'): number | null {
    if (value === undefined || value.length > MAX_MEASURE_CHARS) return null;
    const text = value.trim().toLowerCase();
    const [, number, px] = /^(-?(?:\d+(?:\.\d+)?|\.\d+))(px)?$/.exec(text) ?? [];
    if (number !== undefined && (px || unitless === 'px')) return Number(number);
    const length = emu(text);
    return length === undefined ? null : length / EMU_PER_PX;
}
