// The odt writer's lists: each a text:list in a list style of its own type and indent, nested as the doc nests them. A
// task's checkbox stands in its text, where the list draws no label. An OpenDocument list holds no table, so a list
// closes before one in an item and goes on after it, the rest of that item in a list header, which draws no number.

import type { JSONContent } from '@tiptap/core';
import type { FigureLayout } from '@workspace/lib/docs/eigendoc';
import { figurePlacement, isFigureFrameNode, readFigureFrameAttrs, twipsToPt } from '@workspace/lib/docs/eigendoc';
import { readIntIn } from '@workspace/lib/guards';
import {
    BLOCK_MARGINS,
    CHECKBOX_GLYPHS,
    INNER_MARGINS,
    LIST_LEVEL,
    proseTwips,
    untypedListType,
} from '../../../document/looks';
import { NUMBER_FORMATS, pt } from '../../../odf/odf';
import type { Context } from './package';
import type { Block } from './paragraphs';
import { blocksOf, flowXml } from './paragraphs';
import { spanXml } from './runs';
import { faceOf, PARAGRAPH, paragraphStyle, SPACER } from './styles';

// A list style defines ten levels; a list nested deeper indents no further.
const LEVELS = 10;

// Below a numbered list that another one follows.
const RUNS_ON = proseTwips('.eigen-prose ol:has(+ ol)', 'margin-bottom');

export function listOf(node: JSONContent, context: Context): Block[] {
    const { list: outer, indent, numbered, closing, next } = context;
    const ordered = node.type === 'orderedList';
    const stored = node.attrs?.['type'];
    const tasks = node.type === 'taskList';
    const type = ordered ? (NUMBER_FORMATS.has(stored) ? stored : untypedListType(numbered)) : tasks ? '' : undefined;
    const level = Math.min((outer?.level ?? 0) + 1, LEVELS);
    const text = indent + ((outer?.level ?? 0) < LEVELS ? LIST_LEVEL : 0);
    const style = listStyle(context, type, text - LIST_LEVEL * level);
    const start = ordered ? (readIntIn(node.attrs?.['start'], 0, 32767) ?? 1) : 1;
    const item: Context = {
        ...context,
        indent: text,
        list: { level, text, style },
        numbered: numbered + (ordered ? 1 : 0),
        after: INNER_MARGINS[tasks ? 'taskItem' : 'listItem'],
    };
    // Only an outermost list has a margin of its own.
    const margin = ordered && next === 'orderedList' ? RUNS_ON : BLOCK_MARGINS[ordered ? 'ol' : 'ul'];
    const below = Math.max(closing, outer ? 0 : margin);

    const blocks: Block[] = [];
    let items = '';
    const close = () => {
        if (items)
            blocks.push({
                xml: `<text:list text:style-name="${style}" text:continue-numbering="${blocks.length > 0}">${items}</text:list>`,
            });
        items = '';
    };
    const nodes = node.content ?? [];
    for (const [index, child] of nodes.entries()) {
        const last = index === nodes.length - 1;
        const end = { closing: last ? below : 0, ends: last && context.ends };
        const floats = holdsFloat(child);
        const checkbox = tasks ? child.attrs?.['checked'] === true : undefined;
        const own: Context = {
            ...item,
            ...(floats ? { closing: 0 } : end),
            opensItem: true,
            checkbox,
            done: checkbox ?? context.done,
        };
        const number = index === 0 && start !== 1 ? ` text:start-value="${start}"` : '';
        let inner = '';
        let opened = false;
        const add = () => {
            if (!opened)
                items += `<text:list-item${number}>${inner || flowXml([{ type: 'paragraph' }], own)}</text:list-item>`;
            else if (inner) items += `<text:list-header>${inner}</text:list-header>`;
            opened = true;
            inner = '';
        };
        for (const block of blocksOf(ITEMS.has(child.type ?? '') ? (child.content ?? []) : [child], own)) {
            if (!block.outside) {
                inner += block.xml;
                continue;
            }
            add();
            close();
            blocks.push(block);
        }
        // The editor's item holds what floats in it, so the next one starts below.
        if (floats)
            inner += `<text:p text:style-name="${paragraphStyle({ ...item, ...end }, SPACER)}"><text:line-break loext:clear="all"/></text:p>`;
        add();
    }
    close();
    return blocks;
}

const ITEMS = new Set(['listItem', 'taskItem']);

// A nested item and a cell hold their own.
const HOLDS_FLOATS = new Set([...ITEMS, 'table', 'textBox']);

const holdsFloat = ({ content = [] }: JSONContent): boolean =>
    content.some(
        (node) =>
            (isFigureFrameNode(node.type) &&
                FLOATS.has(figurePlacement(readFigureFrameAttrs(node.attrs ?? {})).layout)) ||
            (!HOLDS_FLOATS.has(node.type ?? '') && holdsFloat(node)),
    );
const FLOATS = new Set<FigureLayout>(['wrap-left', 'wrap-right']);

// LibreOffice's checkbox, which a click changes, and the glyph it draws for every other program. The tab sets the text
// where the list's other lines start. The line through a done task starts at its text.
export function checkboxXml(checked: boolean, context: Context): string {
    const { checked: on, unchecked: off } = CHECKBOX_GLYPHS;
    const xml = `<loext:content-control loext:checkbox="true" loext:checked="${checked}" loext:checked-state="${on}" loext:unchecked-state="${off}">${checked ? on : off}</loext:content-control><text:tab/>`;
    return checked ? spanXml(xml, { strike: false }, context.pkg, faceOf(context, PARAGRAPH)) : xml;
}

// `base` is where the first level's label starts, in twips. No type is a bullet, and an empty one draws no label.
function listStyle({ pkg }: Context, type: string | undefined, base: number): string {
    const levels = Array.from({ length: LEVELS }, (_, index) => {
        const level = index + 1;
        const text = base + LIST_LEVEL * level;
        const tab =
            type === ''
                ? 'text:label-followed-by="nothing"'
                : `text:label-followed-by="listtab" text:list-tab-stop-position="${pt(twipsToPt(text))}"`;
        const alignment = `<style:list-level-label-alignment ${tab} fo:margin-left="${pt(twipsToPt(text))}" fo:text-indent="${pt(-twipsToPt(LIST_LEVEL))}"/>`;
        const properties = `<style:list-level-properties text:list-level-position-and-space-mode="label-alignment">${alignment}</style:list-level-properties>`;
        return type === undefined
            ? `<text:list-level-style-bullet text:level="${level}" text:bullet-char="•">${properties}</text:list-level-style-bullet>`
            : `<text:list-level-style-number text:level="${level}" style:num-format="${type}"${type && ' style:num-suffix="."'}>${properties}</text:list-level-style-number>`;
    });
    return pkg.automatic.use(
        'L',
        (name) => `<text:list-style style:name="${name}">${levels.join('')}</text:list-style>`,
    );
}
