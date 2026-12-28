// What a style says once its parents are counted. An element names one automatic or common style, a style names its
// parent, and the nearest one that states a property decides it, or else the defaults of its family. Every OpenDocument
// reader resolves its looks here, one resolver per part, since a header's automatic styles live beside it in styles.xml
// and the body's in content.xml.

import type { EigenFont } from '@workspace/lib/constants/fonts';
import { bundledFontOfCategory, bundledFontOfStack } from '@workspace/lib/constants/fonts';
import type { XmlElement } from '../core/xml';
import type { OdfName } from './odf';
import { displayNameOf, firstOf, odfAttr, odfChild, odfElements, odfName, odfWork } from './odf';

// Far deeper than any real parent chain. One that loops goes round until here.
const MAX_CHAIN = 32;

// A style under the name people see, such as Heading 1.
export type OdfStyle = { name: string; element: XmlElement };

// The kind of font each category is, for a program that lacks the font itself.
export const GENERIC_FAMILIES: Record<EigenFont['category'], string> = {
    'sans-serif': 'swiss',
    serif: 'roman',
    monospace: 'modern',
    'hand-drawn': 'script',
};

// What a chain and the answers it keeps take, which is mostly memory.
const CHAIN_WORK = 125;

type Lookup = {
    // The first value a style states, nearest first, under any of the names, in a group such as style:text-properties.
    property(group: OdfName, ...names: OdfName[]): string | undefined;
};

// A style, its parents and the defaults of its family, nearest first. A name no style has gives the root of the family,
// if it has one, and the defaults.
export type StyleChain = Lookup & {
    // The style and its parents, without the defaults, which have no name.
    styles: readonly OdfStyle[];
    // What the automatic style alone states: the look somebody gave this one place, past the style they chose by name.
    direct: Lookup;
    // What it says without that automatic style: the look the chosen style has everywhere.
    named: Lookup;
    // One level of the list style a drawing's style holds in itself, counted from 1, for a list that names none.
    listLevel(level: number): XmlElement | undefined;
};

export type OdfStyles = {
    chain(family: string, name: string | undefined): StyleChain;
    // The definition of one level of a list style, counted from 1.
    listLevel(name: string | undefined, level: number): XmlElement | undefined;
    // The definition of one level of the headings' own numbering, counted from 1.
    outlineLevel(level: number): XmlElement | undefined;
    // A number format's style, which is found by its name alone.
    dataStyle(name: string | undefined): XmlElement | undefined;
    // What a style names to draw with: a draw:marker, a draw:gradient or a draw:fill-image, for example.
    drawing(kind: OdfName, name: string | undefined): XmlElement | undefined;
    // The font of Eigen's a font face of the file stands for, or a family, as a style may name one. A face of no known
    // family goes by its kind.
    bundledFont(name: string): string | undefined;
};

// `roots` names, by family, the common style that one without a parent builds on, where the format's programs have one.
export function odfStyles(
    part: XmlElement,
    stylesPart: XmlElement | undefined,
    roots: Readonly<Record<string, string>> = {},
): OdfStyles {
    const elementsOf = (root: XmlElement | undefined, group: OdfName) => {
        const found = root && odfChild(root, group);
        return found ? odfElements(found) : [];
    };
    const lists = new Map<string, XmlElement>();
    const dataStyles = new Map<string, XmlElement>();
    const drawings = new Map<string, XmlElement>();
    const defaults = new Map<string, XmlElement>();
    const keepDataStyle = (element: XmlElement) => {
        const name = odfAttr(element, 'style:name') ?? '';
        if (odfName(element)?.startsWith('number:') && !dataStyles.has(name)) dataStyles.set(name, element);
    };
    const byName = (elements: XmlElement[]) => {
        const styles = new Map<string, OdfStyle>();
        for (const element of elements) {
            const kind = odfName(element) ?? '';
            const name = odfAttr(element, 'style:name') ?? '';
            const family = odfAttr(element, 'style:family') ?? '';
            const key = `${family} ${name}`;
            if (kind === 'style:style' && !styles.has(key))
                styles.set(key, { name: odfAttr(element, 'style:display-name') ?? displayNameOf(name), element });
            else if (kind === 'style:default-style' && !defaults.has(family)) defaults.set(family, element);
            else if (kind === 'text:list-style' && !lists.has(name)) lists.set(name, element);
            else if (kind.startsWith('number:')) keepDataStyle(element);
            else if (kind.startsWith('draw:')) drawings.set(`${kind} ${odfAttr(element, 'draw:name')}`, element);
        }
        return styles;
    };
    // The part's own automatic styles come first, as one may share its name with a common style.
    const automatic = byName(elementsOf(part, 'office:automatic-styles'));
    const common = byName(elementsOf(stylesPart, 'office:styles'));
    // LibreOffice may define a number format of the body's beside the headers' styles alone.
    for (const element of elementsOf(stylesPart, 'office:automatic-styles')) keepDataStyle(element);

    const officeStyles = stylesPart && odfChild(stylesPart, 'office:styles');
    const outline = officeStyles && odfChild(officeStyles, 'text:outline-style');

    const families = new Map<string, string>();
    const kinds = new Map<string, EigenFont['category']>();
    for (const root of [stylesPart, part])
        for (const face of elementsOf(root, 'office:font-face-decls')) {
            const family = odfAttr(face, 'svg:font-family');
            const name = odfAttr(face, 'style:name');
            if (name && family) families.set(name, family);
            const kind = kindOf(face);
            if (name && kind) kinds.set(name, kind);
        }

    const chainOf = (family: string, own: OdfStyle | undefined, named: OdfStyle | undefined): StyleChain => {
        const styles: OdfStyle[] = [];
        const root = common.get(`${family} ${roots[family]}`);
        for (let at = own ?? named ?? root; at && styles.length < MAX_CHAIN; ) {
            styles.push(at);
            const parent = common.get(`${family} ${odfAttr(at.element, 'style:parent-style-name')}`);
            at = parent ?? (root && !styles.includes(root) ? root : undefined);
        }
        const elements = styles.map(({ element }) => element);
        const parents = own ? elements.slice(1) : elements;
        // A span takes what it leaves unsaid from the text around it, never from defaults of its own.
        const last = family === 'text' ? undefined : defaults.get(family);
        return {
            ...lookup(last ? [...elements, last] : elements),
            styles,
            direct: lookup(own ? [own.element] : []),
            named: lookup(last ? [...parents, last] : parents),
            listLevel: (level) => {
                const list = firstOf(elements, ownList);
                return list && levelOf(list, level);
            },
        };
    };
    // By the nearest style, or by the family alone for the names no style has, which a file can hold any number of.
    const chains = new Map<OdfStyle | string, StyleChain>();
    // Each look goes through the whole name, which a reader may have read once and ask for again and again.
    const chargeName = (name = '') => odfWork.charge(1 + name.length);
    return {
        chain: (family, name) => {
            chargeName(name);
            const key = `${family} ${name}`;
            const [own, named] = [automatic.get(key), common.get(key)];
            const nearest = own ?? named ?? family;
            let chain = chains.get(nearest);
            if (!chain) {
                odfWork.charge(CHAIN_WORK);
                chain = chainOf(family, own, named);
                chains.set(nearest, chain);
            }
            // A reader goes through the names of the styles it is given.
            odfWork.charge(chain.styles.reduce((sum, style) => sum + style.name.length, 0));
            return chain;
        },
        listLevel: (name, level) => {
            chargeName(name);
            const list = lists.get(name ?? '');
            return list && levelOf(list, level);
        },
        outlineLevel: (level) => outline && levelOf(outline, level),
        dataStyle: (name) => {
            chargeName(name);
            return dataStyles.get(name ?? '');
        },
        drawing: (kind, name) => {
            chargeName(name);
            return drawings.get(`${kind} ${name}`);
        },
        bundledFont: (name) => {
            const stack = families.get(name) ?? name;
            odfWork.charge(stack.length);
            const kind = kinds.get(name);
            return bundledFontOfStack(stack) ?? (kind && bundledFontOfCategory(kind));
        },
    };
}

// Word calls a font it doesn't know roman, with no pitch, so a family counts only beside a pitch.
function kindOf(face: XmlElement): EigenFont['category'] | undefined {
    const pitch = odfAttr(face, 'style:font-pitch');
    if (pitch === 'fixed') return 'monospace';
    const generic = pitch === 'variable' ? odfAttr(face, 'style:font-family-generic') : undefined;
    return (['serif', 'sans-serif'] as const).find((category) => GENERIC_FAMILIES[category] === generic);
}

function ownList(style: XmlElement): XmlElement | undefined {
    const properties = odfChild(style, 'style:graphic-properties');
    return properties && odfChild(properties, 'text:list-style');
}

function levelOf(listStyle: XmlElement, level: number): XmlElement | undefined {
    return odfElements(listStyle).find((element) => odfAttr(element, 'text:level') === String(level));
}

// What these styles state, nearest first, for a caller that leaves some of a chain out.
export function lookup(styles: readonly XmlElement[]): Lookup {
    // Most paragraphs of a file ask the same of a few styles. The questions are the code's own and come in one order, so
    // the engine keeps an object of them in a tenth of the memory of a Map.
    const answers: Record<string, string | undefined> = {};
    return {
        property: (group, ...names) => {
            const question = `${group} ${names.join(' ')}`;
            if (!(question in answers))
                answers[question] = firstOf(styles, (style) => {
                    const properties = odfChild(style, group);
                    return properties && firstOf(names, (name) => odfAttr(properties, name));
                });
            const answer = answers[question];
            odfWork.charge(1 + names.length + (answer?.length ?? 0));
            return answer;
        },
    };
}
