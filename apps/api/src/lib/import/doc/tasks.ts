// How a document file spells a task: a checkbox glyph before its text, which Google Docs writes as text and the
// programs with a checkbox of their own draw it as. The document readers call these for each paragraph.

import type { JSONContent } from '@tiptap/core';
import { CHECKBOX_GLYPHS } from '../../document/looks';

const CHECKBOXES = new Map([
    [CHECKBOX_GLYPHS.unchecked, false],
    ['☑', true],
    [CHECKBOX_GLYPHS.checked, true],
]);

// The checkbox a paragraph's text opens with, and the text after it. A glyph that runs into a word is none.
export function openingCheckbox(text: string): { checked: boolean; rest: string } | undefined {
    const checked = CHECKBOXES.get(text.charAt(0));
    if (checked === undefined || (text.length > 1 && !/^[\t ]/.test(text.slice(1)))) return undefined;
    return { checked, rest: text.slice(1) };
}

// A file sets a task's text off its checkbox, and a note's off its number, with spaces or a tab; Eigen draws its own.
export function trimStart(inlines: JSONContent[]): void {
    for (let first = inlines[0]; first?.type === 'text'; first = inlines[0]) {
        const rest = (first.text ?? '').replace(/^[\t ]+/, '');
        if (rest) {
            first.text = rest;
            return;
        }
        inlines.shift();
    }
}
