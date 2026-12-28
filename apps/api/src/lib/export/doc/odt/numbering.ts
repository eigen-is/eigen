// The odt writer's lists: each a text:list in a list style of its own type and indent, nested as the doc nests them. An
// OpenDocument list holds no table, so a list closes before one in an item and goes on after it, the rest of that item
// in a list header, which draws no number.

import type { JSONContent } from '@tiptap/core';
import { twipsToPt } from '@workspace/lib/docs/eigendoc';
import { readIntIn } from '@workspace/lib/guards';
import { BLOCK_MARGINS, LIST_LEVEL, proseTwips, untypedListType } from '../../../document/looks';
import { NUMBER_FORMATS, pt } from '../../../odf/odf';
import type { Block, Context } from './paragraphs';
import { blocksOf } from './paragraphs';
import { PARAGRAPH, paragraphStyle } from './styles';

// A list style defines ten levels; a list nested deeper indents no further.
const LEVELS = 10;

// Below a numbered list that another one follows.
const RUNS_ON = proseTwips('.eigen-prose ol:has(+ ol)', 'margin-bottom');
const ITEM_AFTER = proseTwips('.eigen-prose li', 'margin-bottom');

export function listOf(node: JSONContent, context: Context): Block[] {
    const { list: outer, indent, numbered, closing, next } = context;
    const ordered = node.type === 'orderedList';
    const stored = node.attrs?.['type'];
    const type = ordered ? (NUMBER_FORMATS.has(stored) ? stored : untypedListType(numbered)) : undefined;
    const level = Math.min((outer?.level ?? 0) + 1, LEVELS);
    const text = indent + ((outer?.level ?? 0) < LEVELS ? LIST_LEVEL : 0);
    const style = listStyle(context, type, text - LIST_LEVEL * level);
    const start = ordered ? (readIntIn(node.attrs?.['start'], 0, 32767) ?? 1) : 1;
    const item: Context = {
        ...context,
        indent: text,
        list: { level, text },
        numbered: numbered + (ordered ? 1 : 0),
        after: ITEM_AFTER,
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
        const own = { ...item, closing: last ? below : 0, ends: last && context.ends };
        const number = index === 0 && start !== 1 ? ` text:start-value="${start}"` : '';
        let inner = '';
        let opened = false;
        const add = () => {
            if (!opened)
                items += `<text:list-item${number}>${inner || `<text:p text:style-name="${paragraphStyle(own, PARAGRAPH)}"/>`}</text:list-item>`;
            else if (inner) items += `<text:list-header>${inner}</text:list-header>`;
            opened = true;
            inner = '';
        };
        for (const block of blocksOf(child.type === 'listItem' ? (child.content ?? []) : [child], own)) {
            if (!block.outside) {
                inner += block.xml;
                continue;
            }
            add();
            close();
            blocks.push(block);
        }
        add();
    }
    close();
    return blocks;
}

// `base` is where the first level's label starts, in twips. No type is a bullet.
function listStyle({ pkg }: Context, type: string | undefined, base: number): string {
    const levels = Array.from({ length: LEVELS }, (_, index) => {
        const level = index + 1;
        const text = base + LIST_LEVEL * level;
        const alignment = `<style:list-level-label-alignment text:label-followed-by="listtab" text:list-tab-stop-position="${pt(twipsToPt(text))}" fo:margin-left="${pt(twipsToPt(text))}" fo:text-indent="${pt(-twipsToPt(LIST_LEVEL))}"/>`;
        const properties = `<style:list-level-properties text:list-level-position-and-space-mode="label-alignment">${alignment}</style:list-level-properties>`;
        return type === undefined
            ? `<text:list-level-style-bullet text:level="${level}" text:bullet-char="•">${properties}</text:list-level-style-bullet>`
            : `<text:list-level-style-number text:level="${level}" style:num-format="${type}" style:num-suffix=".">${properties}</text:list-level-style-number>`;
    });
    return pkg.automatic.use(
        'L',
        (name) => `<text:list-style style:name="${name}">${levels.join('')}</text:list-style>`,
    );
}
