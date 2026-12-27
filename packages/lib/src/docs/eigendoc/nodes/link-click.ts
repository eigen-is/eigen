// What a click on a link does in a rich-text editor that can be written in, as in Google Docs: it puts the caret in the
// link and shows the link card, and a mod-click opens the link instead. The link mark runs this plugin, and an editor's
// host draws the card at the anchor it gives, for as long as the caret stays on a link. In a read-only editor the
// browser follows the link.

import { getMarkRange, isMacOS } from '@tiptap/core';
import type { EditorState } from '@tiptap/pm/state';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { webLinkHref } from '../../../validation/web-link';

export type DocLink = { from: number; to: number; href: string };

// The key a click holds to act on what it lands on rather than on the text, as ProseMirror reads it. On a Mac, control
// and a click is the right-click.
export const MOD_KEY = isMacOS() ? 'metaKey' : 'ctrlKey';

// Whether the card shows.
const linkCardKey = new PluginKey<boolean>('linkCard');

// The whole link around a position. A link ends with its text, so a caret at its end is off the mark, and this counts
// both ends as on it.
export function linkAt({ doc, schema }: EditorState, pos: number): DocLink | null {
    const type = schema.marks['link'];
    const range = type && getMarkRange(doc.resolve(pos), type);
    const href = range && doc.nodeAt(range.from)?.marks.find((mark) => mark.type === type)?.attrs['href'];
    return href ? { ...range, href } : null;
}

// What a link's address opens, or null when that is no page or mail, as a mail or a peer can store any. A path stays
// one, as an imported document stores its links into this Eigen.
export function linkHref(address: string): string | null {
    const trimmed = address.trim();
    return /^\/(?![/\\])/.test(trimmed) ? trimmed : webLinkHref(trimmed);
}

export function openLink(address: string): void {
    const href = linkHref(address);
    if (href) window.open(href, '_blank', 'noopener,noreferrer');
}

export function linkClick(): Plugin<boolean> {
    return new Plugin<boolean>({
        key: linkCardKey,
        state: {
            init: () => false,
            apply: (tr, shown, _oldState, state) => {
                const { empty, from } = state.selection;
                return (tr.getMeta(linkCardKey) ?? shown) && !tr.getMeta('blur') && empty && !!linkAt(state, from);
            },
        },
        props: {
            handleClick: (view, pos, event) => {
                // A press on a node inside a link, such as an equation, is the node's.
                const { target } = event;
                const pressed = target instanceof Element ? target.closest('a, [contenteditable="false"]') : null;
                const link = pressed?.matches('a') && linkAt(view.state, view.posAtDOM(pressed, 0));
                if (!link || !view.editable || event.button !== 0) return false;
                if (event[MOD_KEY]) {
                    openLink(link.href);
                    return true;
                }
                // Between two links that touch, a caret is on the second.
                const caret = linkAt(view.state, pos)?.from === link.from ? pos : link.to - 1;
                // The browser may tell ProseMirror of the caret only after this click.
                const { tr } = view.state;
                tr.setSelection(TextSelection.create(tr.doc, caret)).setMeta('pointer', true);
                view.dispatch(tr.setMeta(linkCardKey, true));
                return true;
            },
        },
    });
}

export function closeLinkCard(view: EditorView): void {
    view.dispatch(view.state.tr.setMeta(linkCardKey, false));
}

// The element the card hangs from, the link's own, or null while no card shows. An edit or a peer's caret in the link
// draws a new one, so it is read again after each transaction.
export function linkCardAnchor(state: EditorState, view: EditorView): Element | null {
    const link = linkCardKey.getState(state) ? linkAt(state, state.selection.from) : null;
    return (link && view.nodeDOM(link.from)?.parentElement?.closest('a')) ?? null;
}
