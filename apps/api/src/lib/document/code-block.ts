// A code block in a document file: the name of the paragraph style that holds it and its language, which each format
// spells the same, and its text in the colors the editor highlights it in.

import type { JSONContent } from '@tiptap/core';
import type { TextLook } from './looks';
import { OWN_STYLES, proseTextLook } from './looks';
import type { HastNode } from './lowlight';
import { lowlight } from './lowlight';

// A block's language is kept in a style of its own, based on Code Block.
export function codeBlockStyleName(language: string): string {
    return `${OWN_STYLES.codeBlock} (${language})`;
}

const CODE_BLOCK_LANGUAGE = new RegExp(`^${OWN_STYLES.codeBlock} \\((.+)\\)$`, 'i');

export function codeBlockLanguage(styleName: string): string | undefined {
    return CODE_BLOCK_LANGUAGE.exec(styleName)?.[1];
}

// A block's text, and its language where lowlight knows it, as the name of a style carries that verbatim.
export function readCodeBlock(node: JSONContent): { language: string | undefined; code: string } {
    const stored = node.attrs?.['language'];
    const language = typeof stored === 'string' && lowlight.registered(stored) ? stored : undefined;
    return { language, code: textOf(node) };
}

const textOf = (node: JSONContent): string => node.text ?? (node.content ?? []).map(textOf).join('');

type CodeToken = { text: string; look: TextLook };

// The highlighted text in order. A token in another takes what its own look leaves out from that one.
export function codeTokens(tree: HastNode): CodeToken[] {
    const tokens: CodeToken[] = [];
    const walk = (node: HastNode, around: TextLook) => {
        if (node.type === 'text') {
            tokens.push({ text: node.value ?? '', look: around });
            return;
        }
        const look = { ...around };
        for (const name of node.properties?.className ?? [])
            Object.assign(look, proseTextLook(`.eigen-prose pre .${name}`));
        for (const child of node.children ?? []) walk(child, look);
    };
    walk(tree, {});
    return tokens;
}
