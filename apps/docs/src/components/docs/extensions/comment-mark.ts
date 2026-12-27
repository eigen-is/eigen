// The Docs comment anchor: the mark a card holds on a run of text, and the attribute it holds on a node the Yjs binding
// keeps no mark on, such as an image or a text box. Comments may overlap, so a place can hold several cards. It adds,
// finds, selects and removes a card's anchors, quotes the anchored text for the card, and decides which one card a place
// shows. Decorations, which the editor component updates, paint that card until it is resolved and name it to a click, a
// hover and a node view's corner mark. The open comment wears the find bar's current-match mark instead.

import type { HotkeyChord } from '@tanstack/react-hotkeys';
import type { Editor } from '@tiptap/core';
import type { Mark, Node } from '@tiptap/pm/model';
import type { EditorState } from '@tiptap/pm/state';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { softFill } from '@workspace/lib/constants/colors';
import type { FigureFrameNode } from '@workspace/lib/docs/eigendoc';
import {
    COMMENT_CARD_ATTRIBUTE,
    COMMENT_MARK_CARD_ATTRIBUTE,
    CommentMarkSchema,
    isCommentCardId,
    isFigureFrameNode,
    isStoryNode,
    PAGE_NUMBER_TEXT,
    readCommentCardIds,
    readEquation,
    writeCommentCardIds,
} from '@workspace/lib/docs/eigendoc';
import type { CommentHover } from '@workspace/lib/types/comments';
import { truncateText } from '@workspace/lib/validation';
import { cn } from '@workspace/ui/lib/utils';
import type React from 'react';
import { proseMirrorKey } from './prosemirror-key';

type CommentMarkOptions = {
    onCommentClick?: (cardId: string) => void;
    // True when it opened a menu; false leaves the browser's own.
    onContextMenu?: (event: MouseEvent) => boolean;
    onAddComment?: () => void;
    onToggleComments?: () => void;
};

type CommentColors = {
    resolvedIds: ReadonlySet<string>;
    colorMap: ReadonlyMap<string, string>;
    openId: string | null;
};

declare module '@tiptap/core' {
    interface Storage {
        comment: CommentColors;
    }
}

const decorationKey = new PluginKey<DecorationSet>('commentDecorations');

// Names the one card a place shows. The marks' own `data-comment-id` names every card on it, a resolved one too.
const SHOWN_CARD_ATTRIBUTE = 'data-shown-comment-id';

export const ADD_COMMENT_HOTKEY = 'Mod+Alt+M' satisfies HotkeyChord;

// A node whose schema gives it the card attribute, such as an image, a text box or an equation, holds its cards there:
// the Yjs binding persists a mark only on text.
const anchorsByAttribute = (node: Node): boolean => node.type.spec.attrs?.[COMMENT_CARD_ATTRIBUTE] !== undefined;

// Yjs gives a text's marks in an order that can differ between two tabs, so its cards are sorted by id.
export function nodeCommentCardIds(node: Node): string[] {
    if (anchorsByAttribute(node)) return readCommentCardIds(node.attrs[COMMENT_CARD_ATTRIBUTE]);
    return node.marks
        .filter(({ type }) => type.name === CommentMarkSchema.name)
        .map(({ attrs }) => attrs[COMMENT_MARK_CARD_ATTRIBUTE])
        .filter(isCommentCardId)
        .toSorted();
}

const commentMarkOf = ({ type }: Node, cardId: string): Mark =>
    type.schema.marks[CommentMarkSchema.name].create({ [COMMENT_MARK_CARD_ATTRIBUTE]: cardId });

// Of the unresolved comments on a place, the one on the least text, so a word's comment stays in reach inside its
// sentence's. A tie shows the first in the list: on a node the older, on text the lower id.
function shownCardId(
    ids: readonly string[],
    sizes: ReadonlyMap<string, number>,
    resolvedIds: ReadonlySet<string>,
): string | undefined {
    return ids
        .filter((id) => !resolvedIds.has(id))
        .toSorted((a, b) => (sizes.get(a) ?? 0) - (sizes.get(b) ?? 0))
        .at(0);
}

// The card a node's corner mark shows, and its color.
export const cornerMarkOf = (decorations: readonly Decoration[]): { cardId?: string; color?: string } =>
    decorations.find(({ spec }) => 'cardId' in spec)?.spec ?? {};

// The card the corner mark of the node at `pos` shows. An open story draws the body's marks and has none of its own.
export function nodeShownCardId(editor: Editor, pos: number): string | null {
    const on = decorationKey.getState(editor.state)?.find(pos, pos) ?? [];
    return cornerMarkOf(on.filter(({ from }) => from === pos)).cardId ?? null;
}

function findCommentAnchors(doc: Node, cardId: string): { node: Node; pos: number; end: number }[] {
    const anchors: { node: Node; pos: number; end: number }[] = [];
    doc.descendants((node, pos) => {
        if (nodeCommentCardIds(node).includes(cardId)) anchors.push({ node, pos, end: pos + node.nodeSize });
    });
    return anchors;
}

const shownAnchorAt = (target: EventTarget | null): Element | null =>
    target instanceof Element ? target.closest(`[${SHOWN_CARD_ATTRIBUTE}]`) : null;

// The card an event lands on, as text or a corner mark shows it.
export const shownCardIdAt = (target: EventTarget | null): string | null =>
    shownAnchorAt(target)?.getAttribute(SHOWN_CARD_ATTRIBUTE) ?? null;

// From a React handler, as node views stop ProseMirror's events.
export function reportCommentHover({ report }: CommentHover, event: React.MouseEvent): void {
    const anchor = shownAnchorAt(event.target);
    const cardId = shownCardIdAt(event.target);
    report(anchor && cardId && event.buttons === 0 ? { cardId, rect: lineUnderPointer(anchor, event) } : null);
}

// One rect per line of a wrapped span, so the card opens by the line the pointer is on.
function lineUnderPointer(anchor: Element, { clientX, clientY }: React.MouseEvent): DOMRect {
    const line = [...anchor.getClientRects()].find(
        ({ left, right, top, bottom }) => left <= clientX && clientX <= right && top <= clientY && clientY <= bottom,
    );
    return line ?? anchor.getBoundingClientRect();
}

// A node that holds a card attribute and is selected alone takes the new card there, any other selection as the comment
// mark on its text. False, with nothing written, when the selection holds nothing to anchor on.
export function addCommentAnchor(editor: Editor, cardId: string): false | undefined {
    if (!canAnchorComment(editor.state)) return false;
    const { doc, selection, tr } = editor.state;
    const { from, to } = selection;
    const node = doc.nodeAt(from);
    if (node && anchorsByAttribute(node) && to === from + node.nodeSize) {
        const ids = [...nodeCommentCardIds(node), cardId];
        editor.view.dispatch(tr.setNodeAttribute(from, COMMENT_CARD_ATTRIBUTE, writeCommentCardIds(ids)));
        return;
    }
    doc.nodesBetween(from, to, (child, pos, parent) => {
        if (takesComment(child, parent)) {
            tr.addMark(Math.max(from, pos), Math.min(to, pos + child.nodeSize), commentMarkOf(child, cardId));
        }
        return !isStoryNode(child.type.name);
    });
    editor.view.dispatch(tr);
    editor.commands.focus();
}

// Whether a node's text takes the comment mark: code takes no mark, in a line or as a block.
function takesComment({ isText, type, marks }: Node, parent: Node | null): boolean {
    const comment = type.schema.marks[CommentMarkSchema.name];
    return isText && !!parent?.type.allowsMarkType(comment) && !marks.some((mark) => mark.type.excludes(comment));
}

// Whether addCommentAnchor would anchor a card on the selection. AtomMarks strips the mark from any other atom, and a
// story keeps the body's marks off its text, so a page number or a note's reference alone takes no comment.
export function canAnchorComment({ doc, selection: { from, to, empty } }: EditorState): boolean {
    if (empty) return false;
    const node = doc.nodeAt(from);
    if (node && anchorsByAttribute(node) && to === from + node.nodeSize) return true;
    let text = false;
    doc.nodesBetween(from, to, (child, _pos, parent) => {
        text ||= takesComment(child, parent);
        return !text && !isStoryNode(child.type.name);
    });
    return text;
}

export function removeCommentAnchors(editor: Editor, cardId: string): void {
    const { doc, tr } = editor.state;
    for (const { node, pos, end } of findCommentAnchors(doc, cardId)) {
        if (anchorsByAttribute(node)) {
            const others = nodeCommentCardIds(node).filter((id) => id !== cardId);
            tr.setNodeAttribute(pos, COMMENT_CARD_ATTRIBUTE, writeCommentCardIds(others));
            continue;
        }
        // A text can hold the same mark twice, under an older document's Yjs key and today's. Each step takes off one.
        const mark = commentMarkOf(node, cardId);
        for (const held of node.marks) if (held.eq(mark)) tr.removeMark(pos, end, held);
    }
    editor.view.dispatch(tr);
}

// Says whether the card had an anchor to select. It scrolls nothing: the caller places the anchor in the view. It takes
// no focus, because Tiptap's focus lands a frame later and would take it from the thread's reply box.
export function selectCommentAnchor(editor: Editor, cardId: string): boolean {
    const anchors = findCommentAnchors(editor.state.doc, cardId);
    if (anchors.length === 0) return false;
    const { node, pos } = anchors[0];
    const chain = editor.chain();
    (anchorsByAttribute(node) ? chain.setNodeSelection(pos) : chain.setTextSelection(pos)).run();
    return true;
}

const QUOTE_WORDS: Record<FigureFrameNode, string> = { figure: 'Image', chart: 'Chart', textBox: 'Text box' };

// A new card's title: the selected text that takes the mark, so no code and no story's text. An image, a chart or a text
// box reads as a word, such as "Image".
export function commentAnchorText(doc: Node, from: number, to: number): string {
    let text = '';
    doc.nodesBetween(from, to, (node, pos, parent) => {
        if (node.isTextblock) text += ' ';
        if (isFigureFrameNode(node.type.name)) text += QUOTE_WORDS[node.type.name];
        else if (node.type.name === 'equation') text += readEquation(node.attrs).text || 'Equation';
        else if (node.type.name === 'pageNumber') text += PAGE_NUMBER_TEXT;
        else if (takesComment(node, parent)) text += node.textBetween(Math.max(0, from - pos), to - pos);
        return !isStoryNode(node.type.name);
    });
    return truncateText(text.replace(/\s+/g, ' ').trim(), 100);
}

function buildDecorations(doc: Node, { resolvedIds, colorMap, openId }: CommentColors): DecorationSet {
    const sizes = new Map<string, number>();
    const anchors: { node: Node; pos: number; ids: string[] }[] = [];
    doc.descendants((node, pos) => {
        const ids = nodeCommentCardIds(node);
        if (ids.length > 0) anchors.push({ node, pos, ids });
        for (const id of ids) sizes.set(id, (sizes.get(id) ?? 0) + node.nodeSize);
    });
    const decorations: Decoration[] = [];
    for (const { node, pos, ids } of anchors) {
        const end = pos + node.nodeSize;
        const open = openId !== null && ids.includes(openId);
        const figure = isFigureFrameNode(node.type.name);
        const cardId = shownCardId(ids, sizes, resolvedIds);
        // The node view of a node that holds its cards, such as an image's or a text box's, paints the corner mark from
        // this spec, resolved or not, like a commented canvas element.
        if (anchorsByAttribute(node)) {
            const markId = cardId ?? ids[0];
            const attrs = open && figure ? { class: 'eigen-search-ring-active' } : {};
            decorations.push(Decoration.node(pos, end, attrs, { cardId: markId, color: colorMap.get(markId) }));
        }
        // Resolved text has no highlight, so the open mark is all that shows where its comment sits.
        if (figure || (!open && !cardId)) continue;
        const color = open || !cardId ? undefined : colorMap.get(cardId);
        const target = node.isText ? cardId : undefined;
        decorations.push(
            Decoration.inline(pos, end, {
                class: cn(target && 'comment-highlight', open && 'comment-open', color && 'comment-colored'),
                style: color && `background-color:${softFill(color)}`,
                [SHOWN_CARD_ATTRIBUTE]: target,
            }),
        );
    }
    return DecorationSet.create(doc, decorations);
}

export const CommentMark = CommentMarkSchema.extend<CommentMarkOptions, CommentColors>({
    addOptions() {
        return {};
    },

    addStorage() {
        return { resolvedIds: new Set<string>(), colorMap: new Map<string, string>(), openId: null };
    },

    addKeyboardShortcuts() {
        return {
            [proseMirrorKey(ADD_COMMENT_HOTKEY)]: () => {
                if (canAnchorComment(this.editor.state) && this.options.onAddComment) {
                    this.options.onAddComment();
                    return true;
                }
                if (this.options.onToggleComments) {
                    this.options.onToggleComments();
                    return true;
                }
                return false;
            },
        };
    },

    addProseMirrorPlugins() {
        const { onCommentClick, onContextMenu } = this.options;
        const { storage } = this;

        return [
            new Plugin({
                key: new PluginKey('commentInteraction'),
                props: {
                    handleClick: onCommentClick
                        ? (_view, _pos, event) => {
                              // ProseMirror calls this for a right-click too, a Mac's Ctrl+click included.
                              if (event.button !== 0 || event.ctrlKey) return false;
                              const cardId = shownCardIdAt(event.target);
                              if (cardId) {
                                  onCommentClick(cardId);
                                  return true;
                              }
                              return false;
                          }
                        : undefined,
                    handleDOMEvents: {
                        contextmenu: (_view, event) => {
                            if (!onContextMenu?.(event)) return false;
                            event.preventDefault();
                            return true;
                        },
                    },
                },
            }),
            new Plugin<DecorationSet>({
                key: decorationKey,
                state: {
                    init: (_, state) => buildDecorations(state.doc, storage),
                    apply: (tr, old, _oldState, newState) => {
                        if (tr.docChanged || tr.getMeta(decorationKey)) {
                            return buildDecorations(newState.doc, storage);
                        }
                        return old;
                    },
                },
                props: {
                    decorations: (state) => decorationKey.getState(state),
                },
            }),
        ];
    },
});

export function updateCommentDecorations(editor: Editor, { resolvedIds, colorMap, openId }: CommentColors): void {
    // A destroyed editor has empty storage, and the cards may still change as the page unmounts.
    if (editor.isDestroyed) return;
    // The decoration plugin holds this storage object, so the fields change in place.
    const storage = editor.storage.comment;
    storage.resolvedIds = resolvedIds;
    storage.colorMap = colorMap;
    storage.openId = openId;
    editor.view.dispatch(editor.view.state.tr.setMeta(decorationKey, true));
}
