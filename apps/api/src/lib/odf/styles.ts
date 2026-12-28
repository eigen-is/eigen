// What a style says once its parents are counted. An element names one automatic or common style, a style names its
// parent, and the nearest one that states a property decides it, or else the defaults of its family. Every OpenDocument
// reader resolves its looks here, one resolver per part, since a header's automatic styles live beside it in styles.xml
// and the body's in content.xml.

import { bundledFontOfStack } from '@workspace/lib/constants/fonts';
import type { XmlElement } from '../core/xml';
import { xmlElements } from '../core/xml';
import type { OdfName } from './odf';
import { displayNameOf, odfAttr, odfChild, odfName } from './odf';

// Far deeper than any real parent chain. The list of a chain that loops goes round until here.
const MAX_CHAIN = 32;

// A style under the name people see, such as Heading 1.
export type OdfStyle = { name: string; element: XmlElement };

// A style linked to the one it builds on, a common style or its family's defaults, with the answer to each question it
// was asked. So a style is searched once a question, and its parents are walked once, however many styles build on it.
type LinkedStyle = OdfStyle & {
    base: LinkedStyle | undefined;
    answers: Map<string, string | undefined>;
    levels: Map<string, XmlElement> | undefined;
};

type Lookup = {
    // The first value a style states, nearest first, under any of the names, in a group such as style:text-properties.
    property(group: OdfName, ...names: OdfName[]): string | undefined;
};

// A style, its parents and the defaults of its family, nearest first. A name no style has gives the defaults alone.
export type StyleChain = Lookup & {
    // The style and its parents, without the defaults, which have no name.
    styles: readonly OdfStyle[];
    // What the automatic style alone states: the look somebody gave this one place, past the style they chose by name.
    direct: Lookup;
    // One level of the list style a drawing's style holds in itself, counted from 1, for a list that names none.
    listLevel(level: number): XmlElement | undefined;
};

export type OdfStyles = {
    chain(family: string, name: string | undefined): StyleChain;
    // The definition of one level of a list style, counted from 1.
    listLevel(name: string | undefined, level: number): XmlElement | undefined;
    // A number format's style, which is found by its name alone.
    dataStyle(name: string | undefined): XmlElement | undefined;
    // What a style names to draw with: a draw:marker, a draw:stroke-dash, a draw:gradient or a draw:hatch.
    drawing(kind: OdfName, name: string | undefined): XmlElement | undefined;
    // The font of Eigen's a font face of the file stands for, or a family, as a style may name one.
    bundledFont(name: string): string | undefined;
};

export function odfStyles(part: XmlElement, stylesPart: XmlElement | undefined): OdfStyles {
    const elementsOf = (root: XmlElement | undefined, group: OdfName) => {
        const found = root && odfChild(root, group);
        return found ? xmlElements(found) : [];
    };
    const lists = new Map<string, Map<string, XmlElement>>();
    const dataStyles = new Map<string, XmlElement>();
    const drawings = new Map<string, XmlElement>();
    const defaults = new Map<string, LinkedStyle>();
    const byName = (elements: XmlElement[]) => {
        const styles = new Map<string, LinkedStyle>();
        for (const element of elements) {
            const name = odfAttr(element, 'style:name') ?? '';
            if (odfName(element) === 'text:list-style' && !lists.has(name)) lists.set(name, levelsOf(element));
            if (odfName(element)?.startsWith('number:') && !dataStyles.has(name)) dataStyles.set(name, element);
            if (odfName(element)?.startsWith('draw:'))
                drawings.set(`${odfName(element)} ${odfAttr(element, 'draw:name')}`, element);
            const family = odfAttr(element, 'style:family') ?? '';
            const key = `${family} ${name}`;
            const style: LinkedStyle = {
                name: odfAttr(element, 'style:display-name') ?? displayNameOf(name),
                element,
                base: undefined,
                answers: new Map(),
                levels: family === 'graphic' || family === 'presentation' ? ownList(element) : undefined,
            };
            if (odfName(element) === 'style:style' && !styles.has(key)) styles.set(key, style);
            if (odfName(element) === 'style:default-style' && !defaults.has(family)) defaults.set(family, style);
        }
        return styles;
    };
    // The part's own automatic styles come first, as one may share its name with a common style.
    const automatic = byName(elementsOf(part, 'office:automatic-styles'));
    const common = byName(elementsOf(stylesPart, 'office:styles'));
    // A span takes what it leaves unsaid from the text around it, never from defaults of its own.
    const lastOf = (family: string) => (family === 'text' ? undefined : defaults.get(family));
    for (const style of [...automatic.values(), ...common.values()]) {
        const family = odfAttr(style.element, 'style:family') ?? '';
        const parent = odfAttr(style.element, 'style:parent-style-name');
        style.base = common.get(`${family} ${parent}`) ?? lastOf(family);
    }

    const families = new Map<string, string>();
    for (const root of [stylesPart, part])
        for (const face of elementsOf(root, 'office:font-face-decls')) {
            const family = odfAttr(face, 'svg:font-family');
            const name = odfAttr(face, 'style:name');
            if (name && family) families.set(name, family);
        }

    const fonts = new Map<string, string | undefined>();
    const chains = new Map<string, StyleChain>();
    return {
        chain: (family, name) => {
            const key = `${family} ${name}`;
            const known = chains.get(key);
            if (known) return known;
            const own = automatic.get(key);
            const last = lastOf(family);
            const nearest = own ?? common.get(key) ?? last;
            const styles: LinkedStyle[] = [];
            for (let at = nearest; at && at !== last && styles.length < MAX_CHAIN; at = at.base) styles.push(at);
            const direct = own && { ...own, base: undefined, answers: new Map() };
            const levels = styles.find((style) => style.levels)?.levels;
            const chain = {
                ...lookup(nearest),
                styles,
                direct: lookup(direct),
                listLevel: (level: number) => levels?.get(String(level)),
            };
            chains.set(key, chain);
            return chain;
        },
        listLevel: (name, level) => lists.get(name ?? '')?.get(String(level)),
        dataStyle: (name) => dataStyles.get(name ?? ''),
        drawing: (kind, name) => drawings.get(`${kind} ${name}`),
        bundledFont: (name) => {
            if (!fonts.has(name)) fonts.set(name, bundledFontOfStack(families.get(name) ?? name));
            return fonts.get(name);
        },
    };
}

function ownList(style: XmlElement): Map<string, XmlElement> | undefined {
    const properties = odfChild(style, 'style:graphic-properties');
    const list = properties && odfChild(properties, 'text:list-style');
    return list && levelsOf(list);
}

function levelsOf(listStyle: XmlElement): Map<string, XmlElement> {
    return new Map(xmlElements(listStyle).map((level) => [odfAttr(level, 'text:level') ?? '', level]));
}

function lookup(nearest: LinkedStyle | undefined): Lookup {
    return {
        property: (group, ...names) => {
            const question = `${group} ${names.join(' ')}`;
            const asked: LinkedStyle[] = [];
            let answer: string | undefined;
            for (let style = nearest; style && answer === undefined; style = style.base) {
                if (style.answers.has(question)) {
                    answer = style.answers.get(question);
                    break;
                }
                // Known as unanswered while its parents are asked, so a loop ends where it began.
                style.answers.set(question, undefined);
                asked.push(style);
                const properties = odfChild(style.element, group);
                answer = properties && firstOf(properties, names);
            }
            for (const { answers } of asked) answers.set(question, answer);
            return answer;
        },
    };
}

function firstOf(properties: XmlElement, names: OdfName[]): string | undefined {
    for (const name of names) {
        const value = odfAttr(properties, name);
        if (value !== undefined) return value;
    }
    return undefined;
}
