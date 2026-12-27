// What a style says once its parents are counted. An element names one automatic or common style, a style names its
// parent, and the nearest one that states a property decides it, or else the defaults of its family. Every OpenDocument
// reader resolves its looks here, one resolver per part, since a header's automatic styles live beside it in styles.xml
// and the body's in content.xml.

import type { XmlElement } from '../core/xml';
import { xmlElements } from '../core/xml';
import type { OdfName } from './odf';
import { displayNameOf, odfAttr, odfChild, odfName } from './odf';

// Far deeper than any real parent chain. A chain that loops goes round until here, which changes no answer.
const MAX_CHAIN = 32;

// A style under the name people see, such as Heading 1.
export type OdfStyle = { name: string; element: XmlElement };

// A style and each property it was asked for, which is looked up once however many styles have it as their parent.
type AskedStyle = OdfStyle & { stated: Map<string, string | undefined> };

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
};

export type OdfStyles = {
    chain(family: string, name: string | undefined): StyleChain;
    // The definition of one level of a list style, counted from 1.
    listLevel(name: string | undefined, level: number): XmlElement | undefined;
    // A number format's style, which is found by its name alone.
    dataStyle(name: string | undefined): XmlElement | undefined;
};

export function odfStyles(part: XmlElement, stylesPart: XmlElement | undefined): OdfStyles {
    const elementsOf = (root: XmlElement | undefined, group: OdfName) => {
        const found = root && odfChild(root, group);
        return found ? xmlElements(found) : [];
    };
    const lists = new Map<string, Map<string, XmlElement>>();
    const dataStyles = new Map<string, XmlElement>();
    const defaults = new Map<string, AskedStyle>();
    const byName = (elements: XmlElement[]) => {
        const styles = new Map<string, AskedStyle>();
        for (const element of elements) {
            const name = odfAttr(element, 'style:name') ?? '';
            if (odfName(element) === 'text:list-style' && !lists.has(name)) lists.set(name, levelsOf(element));
            if (odfName(element)?.startsWith('number:') && !dataStyles.has(name)) dataStyles.set(name, element);
            const family = odfAttr(element, 'style:family') ?? '';
            const key = `${family} ${name}`;
            const style = {
                name: odfAttr(element, 'style:display-name') ?? displayNameOf(name),
                element,
                stated: new Map(),
            };
            if (odfName(element) === 'style:style' && !styles.has(key)) styles.set(key, style);
            if (odfName(element) === 'style:default-style' && !defaults.has(family)) defaults.set(family, style);
        }
        return styles;
    };
    // The part's own automatic styles come first, as one may share its name with a common style.
    const automatic = byName(elementsOf(part, 'office:automatic-styles'));
    const common = byName(elementsOf(stylesPart, 'office:styles'));

    const chains = new Map<string, StyleChain>();
    return {
        chain: (family, name) => {
            const key = `${family} ${name}`;
            const known = chains.get(key);
            if (known) return known;
            const styles: AskedStyle[] = [];
            const own = automatic.get(key);
            let next = own ?? common.get(key);
            while (next && styles.length < MAX_CHAIN) {
                styles.push(next);
                next = common.get(`${family} ${odfAttr(next.element, 'style:parent-style-name')}`);
            }
            // A span takes what it leaves unsaid from the text around it, never from defaults of its own.
            const last = family === 'text' ? undefined : defaults.get(family);
            const chain = { ...lookup(last ? [...styles, last] : styles), styles, direct: lookup(own ? [own] : []) };
            chains.set(key, chain);
            return chain;
        },
        listLevel: (name, level) => lists.get(name ?? '')?.get(String(level)),
        dataStyle: (name) => dataStyles.get(name ?? ''),
    };
}

function levelsOf(listStyle: XmlElement): Map<string, XmlElement> {
    return new Map(xmlElements(listStyle).map((level) => [odfAttr(level, 'text:level') ?? '', level]));
}

function lookup(styles: AskedStyle[]): Lookup {
    return {
        property: (group, ...names) => {
            for (const style of styles)
                for (const name of names) {
                    const value = statedBy(style, group, name);
                    if (value !== undefined) return value;
                }
            return undefined;
        },
    };
}

function statedBy({ element, stated }: AskedStyle, group: OdfName, name: OdfName): string | undefined {
    const key = `${group} ${name}`;
    if (!stated.has(key)) {
        const properties = odfChild(element, group);
        stated.set(key, properties && odfAttr(properties, name));
    }
    return stated.get(key);
}
