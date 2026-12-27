// What a style says once its parents are counted. An element names one automatic or common style, a style names its
// parent, and the nearest one that states a property decides it. Every OpenDocument reader resolves its looks here, one
// resolver per part, since a header's automatic styles live beside it in styles.xml and the body's in content.xml.

import type { XmlElement } from '../core/xml';
import { xmlElements } from '../core/xml';
import type { OdfName } from './odf';
import { displayNameOf, odfAttr, odfChild, odfName } from './odf';

// Far deeper than any real parent chain. A chain that loops goes round until here, which changes no answer.
const MAX_CHAIN = 32;

// A style under the name people see, such as Heading 1.
export type OdfStyle = { name: string; element: XmlElement };

type Lookup = {
    // The first value a style states, nearest first, under any of the names, in a group such as style:text-properties.
    property(group: OdfName, ...names: OdfName[]): string | undefined;
};

// A style and its parents, nearest first. A name no style has is an empty chain.
export type StyleChain = Lookup & {
    styles: readonly OdfStyle[];
    // What the automatic style alone states: the look somebody gave this one place, past the style they chose by name.
    direct: Lookup;
};

export type OdfStyles = {
    chain(family: string, name: string | undefined): StyleChain;
    // The definition of one level of a list style, counted from 1.
    listLevel(name: string | undefined, level: number): XmlElement | undefined;
};

export function odfStyles(part: XmlElement, stylesPart: XmlElement | undefined): OdfStyles {
    const elementsOf = (root: XmlElement | undefined, group: OdfName) => {
        const found = root && odfChild(root, group);
        return found ? xmlElements(found) : [];
    };
    const lists = new Map<string, Map<string, XmlElement>>();
    const byName = (elements: XmlElement[]) => {
        const styles = new Map<string, OdfStyle>();
        for (const element of elements) {
            const name = odfAttr(element, 'style:name') ?? '';
            if (odfName(element) === 'text:list-style' && !lists.has(name)) lists.set(name, levelsOf(element));
            const key = `${odfAttr(element, 'style:family')} ${name}`;
            if (odfName(element) === 'style:style' && !styles.has(key))
                styles.set(key, { name: odfAttr(element, 'style:display-name') ?? displayNameOf(name), element });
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
            const styles: OdfStyle[] = [];
            const own = automatic.get(key);
            let next = own ?? common.get(key);
            while (next && styles.length < MAX_CHAIN) {
                styles.push(next);
                next = common.get(`${family} ${odfAttr(next.element, 'style:parent-style-name')}`);
            }
            const chain = { ...lookup(styles), styles, direct: lookup(own ? [own] : []) };
            chains.set(key, chain);
            return chain;
        },
        listLevel: (name, level) => lists.get(name ?? '')?.get(String(level)),
    };
}

function levelsOf(listStyle: XmlElement): Map<string, XmlElement> {
    return new Map(xmlElements(listStyle).map((level) => [odfAttr(level, 'text:level') ?? '', level]));
}

// Each property is looked up once, since a file can name one long chain from every word it holds.
function lookup(styles: OdfStyle[]): Lookup {
    const answers = new Map<string, string | undefined>();
    return {
        property: (group, ...names) => {
            const key = `${group} ${names.join(' ')}`;
            if (!answers.has(key)) answers.set(key, statedBy(styles, group, names));
            return answers.get(key);
        },
    };
}

function statedBy(styles: OdfStyle[], group: OdfName, names: OdfName[]): string | undefined {
    for (const { element } of styles) {
        const properties = odfChild(element, group);
        for (const name of names) {
            const value = properties && odfAttr(properties, name);
            if (value !== undefined) return value;
        }
    }
    return undefined;
}
