// A text body becomes the text of one element, such as a text box or the shape it sits in, or a slide's speaker notes:
// its HTML and its typography. It leaves out per-run size, color, font and letter spacing, per-paragraph size and
// indents, stacked and East Asian vertical text, columns, superscript, subscript and highlight.

import { bundledFont } from '@workspace/lib/constants/fonts';
import { LIGHT_EDITOR_HREF } from '@workspace/lib/html';
import type { Textual } from '@workspace/lib/vector';
import { SLIDES_STYLE_DEFAULTS, TRANSPARENT_COLOR } from '@workspace/lib/vector';
import type { XmlElement } from '../../../core/xml';
import { xmlAttr, xmlText } from '../../../core/xml';
import type { Lost } from '../../../document/transform/protocol';
import { ALIGN_BY_ALGN, ALIGN_BY_ANCHOR, percent } from '../../../ooxml/drawingml';
import { A_NS, EMU_PER_POINT, emu, isOn, ooxmlElements, R_NS } from '../../../ooxml/ooxml';
import type { Relationship } from '../../../ooxml/opc';
import type { ListTag, RunStyle } from '../text';
import { SINGLE_LINE_HEIGHT, textBody } from '../text';
import type { ShapeProperties, SlideTheme } from './inherit';
import { charge, childOf, childrenOf, firstChildOf, prefixedAttrOf } from './lookup';
import type { DeckWalk } from './package';
import { presentationAlternative } from './package';
import { fillIn, paintOf, resolvedColor } from './paint';

// What a text body inherits from, nearest first.
export type TextSource = {
    // The shape's own p:txBody.
    body: XmlElement;
    // The bodyPr and lstStyle of the layout's and the master's placeholder it inherits from, read with their part.
    inherited: Pick<ShapeProperties, 'bodyPr' | 'listStyle'>[];
    // The master's p:titleStyle, p:bodyStyle or p:otherStyle, or the presentation's p:defaultTextStyle.
    listStyle: XmlElement | undefined;
    // The p:style the shape or its placeholder chain states, whose fontRef names a theme font and a color.
    style: XmlElement | undefined;
    // The relationships of the part the shape is in, which name its links.
    rels: ReadonlyMap<string, Relationship>;
};

// ECMA-376's default run size, 18 pt, in hundredths of a point.
const DEFAULT_SIZE = 1800;
// a:bodyPr's left and right inset where no body states one: 0.1 inch.
const DEFAULT_SIDE_INSET = 91_440;

const BULLETS = new Map<string, ListTag | undefined>([
    ['buNone', undefined],
    ['buChar', 'ul'],
    ['buBlip', 'ul'],
    ['buAutoNum', 'ol'],
]);
const AUTOFITS = new Set(['normAutofit', 'noAutofit', 'spAutoFit']);

function isBullet(child: XmlElement): boolean {
    return child.ns === A_NS && BULLETS.has(child.local);
}

function isAutofit(child: XmlElement): boolean {
    return child.ns === A_NS && AUTOFITS.has(child.local);
}

// undefined when the body shows no text: an empty placeholder is not drawn. Each paragraph, its children and each run's
// characters are charged to the read's work before they are read: a run costs however little it shows. A caller that
// keeps only the HTML, such as the speaker notes', asks for every mark in it.
export function richTextOf(
    source: TextSource,
    theme: SlideTheme,
    deck: Pick<DeckWalk, 'scale' | 'slideWidth'>,
    lost: Lost,
    marksInHtml = false,
): Textual | undefined {
    const pxPerEmu = deck.scale;
    const bodies = bodiesOf(source);
    const shapeLists = bodies.flatMap((body) => body.listStyle ?? []);
    const bodyPrs = bodies.flatMap((body) => body.bodyPr ?? []);
    const bodyAttr = (name: string) => firstOf(bodyPrs, (bodyPr) => xmlAttr(bodyPr, '', name));
    const autofit = firstOf(bodyPrs, (bodyPr) => firstChildOf(bodyPr, isAutofit));
    const normal = autofit?.local === 'normAutofit' ? autofit : undefined;
    const fontScale = nonNegativePercent(xmlAttr(normal, '', 'fontScale')) ?? 1;
    const lineReduction = nonNegativePercent(xmlAttr(normal, '', 'lnSpcReduction')) ?? 0;
    const fontRef = childOf(source.style, A_NS, 'fontRef');
    const context = { theme, pxPerEmu: pxPerEmu * fontScale, fontRef, rels: source.rels, lost };

    const text = textBody();
    // What the first paragraph with text inherits from decides the box's alignment and line height.
    let first: XmlElement[] | undefined;
    for (const paragraph of childrenOf(source.body, A_NS, 'p')) {
        const pPr = childOf(paragraph, A_NS, 'pPr');
        const lvl = Number(xmlAttr(pPr, '', 'lvl') ?? 0);
        const level = Number.isInteger(lvl) && lvl >= 0 && lvl < 9 ? lvl : 0;
        const levelsOf = (list: XmlElement) =>
            [childOf(list, A_NS, `lvl${level + 1}pPr`), childOf(list, A_NS, 'defPPr')].filter(
                (entry) => entry !== undefined,
            );
        const shapeLevels = shapeLists.flatMap(levelsOf);
        const textLevels = source.listStyle ? levelsOf(source.listStyle) : [];
        // PowerPoint ignores a paragraph's own defRPr.
        const defaults = (levels: XmlElement[]) => levels.flatMap((entry) => childOf(entry, A_NS, 'defRPr') ?? []);
        const inherited = { shape: defaults(shapeLevels), text: defaults(textLevels) };
        const levels = [...shapeLevels, ...textLevels];
        const chain = pPr ? [pPr, ...levels] : levels;
        const bullet = firstOf(chain, (entry) => firstChildOf(entry, isBullet));
        text.paragraph(bullet && BULLETS.get(bullet.local), level);
        const children = ooxmlElements(paragraph, presentationAlternative);
        charge(1 + children.length);
        for (const child of children) {
            if (child.ns !== A_NS) continue;
            if (child.local === 'br') text.lineBreak();
            const t = (child.local === 'r' || child.local === 'fld') && childOf(child, A_NS, 't');
            if (!t) continue;
            const raw = xmlText(t);
            charge(t.children.length + raw.length);
            const value = raw.replace(/[\t\r\n]/g, ' ');
            const rPr = childOf(child, A_NS, 'rPr');
            const cap = firstOf(runChainOf(rPr, inherited), (element) => xmlAttr(element, '', 'cap'));
            if (cap === 'small' && value.trim()) lost('text-simplified');
            text.run(
                cap === 'all' ? value.toUpperCase() : value,
                runStyleOf(rPr, inherited, context),
                linkOf(rPr, context.rels),
            );
            if (value) first ??= chain;
        }
    }
    const read = text.read(deck.slideWidth, marksInHtml);
    if (!read) return undefined;
    const { mixed, ...bodyText } = read;
    if (mixed) lost('text-simplified');

    const levels = first ?? [];
    const lnSpc = firstOf(levels, (pPr) => childOf(pPr, A_NS, 'lnSpc'));
    const spacing = nonNegativePercent(xmlAttr(childOf(lnSpc, A_NS, 'spcPct'), '', 'val'));
    const points = Number(xmlAttr(childOf(lnSpc, A_NS, 'spcPts'), '', 'val'));
    const inset = (name: string) => {
        const value = emu(bodyAttr(name));
        return value !== undefined && value >= 0 ? value : DEFAULT_SIDE_INSET;
    };
    return {
        ...bodyText,
        textAlign: ALIGN_BY_ALGN.get(firstOf(levels, (pPr) => xmlAttr(pPr, '', 'algn')) ?? '') ?? 'left',
        verticalAlign: ALIGN_BY_ANCHOR.get(bodyAttr('anchor') ?? '') ?? 'top',
        // lnSpcReduction comes off a percentage; a spacing in points is the file's own.
        lineHeight:
            Number.isFinite(points) && points > 0
                ? ((points / 100) * EMU_PER_POINT * pxPerEmu) / bodyText.fontSize
                : SINGLE_LINE_HEIGHT * Math.max(0, (spacing ?? 1) - lineReduction),
        padding: ((inset('lIns') + inset('rIns')) / 2) * pxPerEmu,
    };
}

// a:bodyPr's vert as the turn the text takes over its shape's.
const VERTICAL_TURNS = new Map([
    ['horz', 0],
    ['vert', 90],
    ['vert270', 270],
]);
// East Asian and Mongolian vertical text turn Latin script as vert does; WordArt's stacked letters are drawn across.
const APPROXIMATE_TURNS = new Map([
    ['eaVert', 90],
    ['mongolianVert', 90],
    ['wordArtVert', 0],
    ['wordArtVertRtl', 0],
]);

export function verticalTurnOf(source: TextSource, lost: Lost): number {
    const bodyPr = bodiesOf(source)
        .flatMap((body) => body.bodyPr ?? [])
        .find((found) => xmlAttr(found, '', 'vert') !== undefined);
    const vert = xmlAttr(bodyPr, '', 'vert') ?? 'horz';
    const approximate = APPROXIMATE_TURNS.get(vert);
    if (approximate !== undefined) {
        lost('text-simplified');
        return approximate;
    }
    return VERTICAL_TURNS.get(vert) ?? 0;
}

// The shape's own body first, then its placeholders'.
function bodiesOf(source: TextSource): TextSource['inherited'] {
    const own = { bodyPr: childOf(source.body, A_NS, 'bodyPr'), listStyle: childOf(source.body, A_NS, 'lstStyle') };
    return [own, ...source.inherited];
}

type TextRunContext = {
    theme: SlideTheme;
    // Scaled by normAutofit's fontScale.
    pxPerEmu: number;
    fontRef: XmlElement | undefined;
    rels: ReadonlyMap<string, Relationship>;
    lost: Lost;
};

// A run's defRPr chain at its level: the shape's and its placeholders' list styles, then the master's text style or the
// presentation's default.
type Inherited = { shape: XmlElement[]; text: XmlElement[] };

// What states a run's properties, nearest first.
function runChainOf(rPr: XmlElement | undefined, inherited: Inherited): XmlElement[] {
    return [...(rPr ? [rPr] : []), ...inherited.shape, ...inherited.text];
}

// The run's own properties, else what its level inherits. The shape style's fontRef color comes beneath the shape's
// list styles and its font beneath every one, as LibreOffice draws it.
function runStyleOf(rPr: XmlElement | undefined, inherited: Inherited, context: TextRunContext): RunStyle {
    const { theme, fontRef } = context;
    const chain = runChainOf(rPr, inherited);
    const attr = (name: string) => firstOf(chain, (element) => xmlAttr(element, '', name));
    const number = (name: string) => {
        const value = Number(attr(name));
        return Number.isFinite(value) ? value : undefined;
    };
    const typefaceIn = (element: XmlElement) => xmlAttr(childOf(element, A_NS, 'latin'), '', 'typeface') || undefined;
    const colorIn = (element: XmlElement) => {
        const paint = paintOf(fillIn(element), theme, { lost: context.lost });
        const color = paint?.type === 'gradient' ? paint.from : paint?.color;
        // A run with no fill keeps its color: text nobody can see is worse than a color that differs.
        return color === TRANSPARENT_COLOR ? undefined : color;
    };
    const refIdx = xmlAttr(fontRef, '', 'idx');
    const typeface =
        firstOf(chain, typefaceIn) ?? (refIdx === 'major' ? '+mj-lt' : refIdx === 'minor' ? '+mn-lt' : undefined);
    const font = typeface === '+mj-lt' ? theme.fonts.major : typeface === '+mn-lt' ? theme.fonts.minor : typeface;
    const size = number('sz');
    const underline = attr('u');
    const strike = attr('strike');
    return {
        fontFamily: (font && bundledFont(font)) ?? SLIDES_STYLE_DEFAULTS.fontFamily,
        size: ((size !== undefined && size > 0 ? size : DEFAULT_SIZE) / 100) * EMU_PER_POINT * context.pxPerEmu,
        color:
            (rPr && colorIn(rPr)) ??
            firstOf(inherited.shape, colorIn) ??
            resolvedColor(fontRef, theme.colors) ??
            firstOf(inherited.text, colorIn) ??
            SLIDES_STYLE_DEFAULTS.color,
        letterSpacing: ((number('spc') ?? 0) / 100) * EMU_PER_POINT * context.pxPerEmu,
        bold: isOn(attr('b')) ?? false,
        italic: isOn(attr('i')) ?? false,
        underline: underline !== undefined && underline !== 'none',
        strike: strike !== undefined && strike !== 'noStrike',
    };
}

// An external http, https or mailto target; a slide jump, a macro or a script is plain text.
function linkOf(rPr: XmlElement | undefined, rels: ReadonlyMap<string, Relationship>): string | undefined {
    const id = prefixedAttrOf(childOf(rPr, A_NS, 'hlinkClick'), R_NS, 'id');
    const rel = id === undefined ? undefined : rels.get(id);
    return rel?.external && rel.type.endsWith('/hyperlink') && LIGHT_EDITOR_HREF.test(rel.target)
        ? rel.target
        : undefined;
}

function firstOf<T>(elements: XmlElement[], read: (element: XmlElement) => T | undefined): T | undefined {
    for (const element of elements) {
        const found = read(element);
        if (found !== undefined) return found;
    }
    return undefined;
}

// A percentage as a fraction, no smaller than none: a font scale, a line spacing.
function nonNegativePercent(value: string | undefined): number | undefined {
    const fraction = percent(value);
    return fraction !== undefined && fraction >= 0 ? fraction : undefined;
}
