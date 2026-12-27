// The Docs comment anchor: the mark a card holds on a run of text, and the attribute it holds on a node the Yjs binding
// keeps no mark on, such as an image or a text box. It adds, finds, selects and removes a card's anchors, quotes the
// anchored text for the card, tells the hover card which anchor the pointer is on, and paints each card's color, until
// it is resolved, as decorations, which the editor component updates and a figure's node view draws as its corner
// mark. The anchor of the comment whose thread is open wears the find bar's current-match mark instead.

import type { HotkeyChord } from '@tanstack/react-hotkeys';
import type { Editor } from '@tiptap/core';
import type { Node } from '@tiptap/pm/model';
import type { EditorState } from '@tiptap/pm/state';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { softFill } from '@workspace/lib/constants/colors';
import type { FigureFrameNode } from '@workspace/lib/docs/eigendoc';
import {
    COMMENT_CARD_ATTRIBUTE,
    COMMENT_MARK_CARD_ATTRIBUTE,
    CommentMarkSchema,
    isFigureFrameNode,
    isStoryNode,
    linkCardAnchor,
    PAGE_NUMBER_TEXT,
    readEquation,
} from '@workspace/lib/docs/eigendoc';
import type { CommentHover } from '@workspace/lib/types/comments';
import { truncateText } from '@workspace/lib/validation';
import type React from 'react';
import { proseMirrorKey } from './prosemirror-key';

type CommentMarkOptions = {
    onCommentClick?: (cardId: string) => void;
    onCommentContextMenu?: (cardId: string, event: MouseEvent) => void;
    // A right-click off a card's anchor. True when it opened a menu; false leaves the browser's own.
    onSelectionContextMenu?: (event: MouseEvent) => boolean;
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

const decorationKey = new PluginKey('commentDecorations');

export const ADD_COMMENT_HOTKEY = 'Mod+Alt+M' satisfies HotkeyChord;

// A node whose schema gives it the card attribute, such as an image, a text box or an equation, holds its card there:
// the Yjs binding persists a mark only on text.
const anchorsByAttribute = (node: Node): boolean => node.type.spec.attrs?.[COMMENT_CARD_ATTRIBUTE] !== undefined;

export function nodeCommentCardId(node: Node): string | null {
    if (anchorsByAttribute(node)) return node.attrs[COMMENT_CARD_ATTRIBUTE];
    return node.marks.find((m) => m.type.name === CommentMarkSchema.name)?.attrs[COMMENT_MARK_CARD_ATTRIBUTE] ?? null;
}

function findCommentAnchors(doc: Node, cardId: string): { node: Node; pos: number; end: number }[] {
    const anchors: { node: Node; pos: number; end: number }[] = [];
    doc.descendants((node, pos) => {
        if (nodeCommentCardId(node) === cardId) anchors.push({ node, pos, end: pos + node.nodeSize });
    });
    return anchors;
}

// The card of the comment highlight an event lands on, as text draws it.
export function commentCardIdAt(target: EventTarget | null): string | null {
    if (!(target instanceof Element)) return null;
    return target.closest('.comment-highlight')?.getAttribute('data-comment-id') || null;
}

// From a React handler, as node views stop ProseMirror's events: unlike commentCardIdAt it also finds a corner mark.
// Nothing while the link card shows, which the comment's would cover.
export function reportCommentHover(editor: Editor, { report }: CommentHover, event: React.MouseEvent): void {
    const anchor = event.target instanceof Element ? event.target.closest('[data-comment-id]') : null;
    const cardId = anchor?.getAttribute('data-comment-id');
    if (!anchor || !cardId || event.buttons !== 0 || linkCardAnchor(editor.state, editor.view)) {
        report(null);
        return;
    }
    const highlightGone =
        anchor.classList.contains('comment-highlight') && editor.storage.comment.resolvedIds.has(cardId);
    report(highlightGone ? null : { cardId, rect: lineUnderPointer(anchor, event) });
}

// One rect per line of a wrapped span, so the card opens by the line the pointer is on.
function lineUnderPointer(anchor: Element, { clientX, clientY }: React.MouseEvent): DOMRect {
    const line = [...anchor.getClientRects()].find(
        ({ left, right, top, bottom }) => left <= clientX && clientX <= right && top <= clientY && clientY <= bottom,
    );
    return line ?? anchor.getBoundingClientRect();
}

// A node that holds a card attribute and is selected alone takes the new card there. Any other selection takes it as the
// comment mark on its text. False, with nothing written, when the selection holds nothing to anchor on.
export function addCommentAnchor(editor: Editor, cardId: string): false | undefined {
    if (!canAnchorComment(editor.state)) return false;
    const { doc, selection, tr } = editor.state;
    const { from, to } = selection;
    const node = doc.nodeAt(from);
    if (node && anchorsByAttribute(node) && to === from + node.nodeSize) {
        editor.view.dispatch(tr.setNodeAttribute(from, COMMENT_CARD_ATTRIBUTE, cardId));
        return;
    }
    editor.chain().focus().setTextSelection({ from, to }).setComment(cardId).run();
}

// Whether a node's text takes the comment mark: code takes no mark, in a line or as a block. A mark type excludes itself,
// so an older comment there is no refusal, and the new one replaces it.
function takesComment({ isText, type, marks }: Node, parent: Node | null): boolean {
    const comment = type.schema.marks[CommentMarkSchema.name];
    return (
        isText &&
        !!parent?.type.allowsMarkType(comment) &&
        !marks.some((mark) => mark.type !== comment && mark.type.excludes(comment))
    );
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
    const { tr } = editor.state;
    const commentType = editor.state.schema.marks[CommentMarkSchema.name];
    for (const { node, pos, end } of findCommentAnchors(editor.state.doc, cardId)) {
        if (anchorsByAttribute(node)) tr.setNodeAttribute(pos, COMMENT_CARD_ATTRIBUTE, null);
        else tr.removeMark(pos, end, commentType);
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

function buildDecorations(state: EditorState, colors: CommentColors): DecorationSet {
    const decorations: Decoration[] = [];
    state.doc.descendants((node, pos) => {
        const cardId = nodeCommentCardId(node);
        if (cardId) {
            const end = pos + node.nodeSize;
            const color = colors.colorMap.get(cardId);
            const open = cardId === colors.openId;
            const figure = isFigureFrameNode(node.type.name);
            // The node view of a node that holds its card, such as an image's or a text box's, paints the corner mark
            // from this spec, resolved or not, like a commented canvas element.
            if (anchorsByAttribute(node)) {
                const attrs = open && figure ? { class: 'eigen-search-ring-active' } : {};
                decorations.push(Decoration.node(pos, end, attrs, { commentColor: color }));
            }
            // Resolved text has no highlight, so the open mark is all that shows where its comment sits.
            if (open && !figure) {
                decorations.push(Decoration.inline(pos, end, { class: 'comment-open' }));
            } else if (!figure && !colors.resolvedIds.has(cardId) && color) {
                decorations.push(
                    Decoration.inline(pos, end, {
                        class: 'comment-colored',
                        style: `background-color:${softFill(color)}`,
                    }),
                );
            }
        }
    });
    return DecorationSet.create(state.doc, decorations);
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
        const { onCommentClick, onCommentContextMenu, onSelectionContextMenu } = this.options;
        const { storage } = this;

        return [
            new Plugin({
                key: new PluginKey('commentInteraction'),
                props: {
                    handleClick: onCommentClick
                        ? (_view, _pos, event) => {
                              const cardId = commentCardIdAt(event.target);
                              if (cardId) {
                                  onCommentClick(cardId);
                                  return true;
                              }
                              return false;
                          }
                        : undefined,
                    handleDOMEvents: {
                        contextmenu: (_view, event) => {
                            const cardId = commentCardIdAt(event.target);
                            if (cardId && onCommentContextMenu) {
                                event.preventDefault();
                                onCommentContextMenu(cardId, event);
                                return true;
                            }
                            if (onSelectionContextMenu?.(event)) {
                                event.preventDefault();
                                return true;
                            }
                            return false;
                        },
                    },
                },
            }),
            new Plugin({
                key: decorationKey,
                state: {
                    init: (_, state) => buildDecorations(state, storage),
                    apply: (tr, old, _oldState, newState) => {
                        if (tr.docChanged || tr.getMeta(decorationKey)) {
                            return buildDecorations(newState, storage);
                        }
                        return old.map(tr.mapping, tr.doc);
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
