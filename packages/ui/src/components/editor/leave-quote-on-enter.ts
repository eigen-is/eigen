// Enter inside a quote splits the quote at the caret and puts the caret on a normal line in between, so a reply can
// answer a mail line by line. The breaks and blank lines at the split go, whether the quoted mail wrote its lines as
// paragraphs or as line breaks. Backspace on that line, still empty, joins the quote again, and Shift+Enter adds a line
// to the quote. The mail composer turns it on.

import { Extension } from '@tiptap/core';
import type { Node, ResolvedPos } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';

type Side = 'before' | 'after';

export const LeaveQuoteOnEnter = Extension.create({
    name: 'leaveQuoteOnEnter',
    // Before the list and paragraph keymaps, which would split the quoted block and stay in the quote.
    priority: 1000,

    addKeyboardShortcuts() {
        return {
            Enter: ({ editor }) => {
                const { tr, schema } = editor.state;
                const caret = tr.deleteSelection().selection.$from;
                const depth = outermostQuote(caret);
                if (!depth) return false;
                const before = partOf(caret, depth, 'before');
                const after = partOf(caret, depth, 'after');
                const line = schema.nodes.paragraph.create();
                const start = caret.before(depth);
                tr.replaceWith(
                    start,
                    caret.after(depth),
                    [before, line, after].filter((node) => node !== null),
                );
                tr.setSelection(TextSelection.create(tr.doc, start + (before?.nodeSize ?? 0) + 1));
                editor.view.dispatch(tr.scrollIntoView());
                return true;
            },
            Backspace: ({ editor }) => {
                const { tr, selection } = editor.state;
                const { $from: caret } = selection;
                if (!selection.empty || caret.depth !== 1 || caret.parent.content.size) return false;
                const line = caret.before();
                const { nodeBefore } = tr.doc.resolve(line);
                const { nodeAfter } = tr.doc.resolve(caret.after());
                if (nodeBefore?.type.name !== 'blockquote' || nodeAfter?.type.name !== 'blockquote') return false;
                tr.delete(line, caret.after()).join(line);
                tr.setSelection(TextSelection.near(tr.doc.resolve(line - 1), -1));
                editor.view.dispatch(tr.scrollIntoView());
                return true;
            },
        };
    },
});

function outermostQuote(pos: ResolvedPos): number | undefined {
    for (let depth = 1; depth < pos.depth; depth++) {
        if (pos.node(depth).type.name === 'blockquote') return depth;
    }
}

// What the node around `pos` at `depth` holds on one side of it, without the blank lines next to `pos`. Null when that
// leaves nothing.
function partOf(pos: ResolvedPos, depth: number, side: Side): Node | null {
    const node = pos.node(depth);
    if (node.isTextblock) {
        const part = side === 'before' ? node.cut(0, pos.parentOffset) : node.cut(pos.parentOffset);
        return withoutBreaks(part, side);
    }

    const children = node.children;
    const index = pos.index(depth);
    const edge = partOf(pos, depth + 1, side);
    const rest = side === 'before' ? children.slice(0, index) : children.slice(index + 1);
    if (!edge) {
        const nearest = () => (side === 'before' ? rest.length - 1 : 0);
        while (rest.length && !rest[nearest()].textContent.trim()) rest.splice(nearest(), 1);
    }
    const kept = !edge ? rest : side === 'before' ? [...rest, edge] : [edge, ...rest];
    if (!kept.length) return null;

    // The second half of a numbered list counts on from the first.
    const attrs =
        side === 'after' && node.type.name === 'orderedList'
            ? { ...node.attrs, start: node.attrs.start + children.length - kept.length }
            : node.attrs;
    // A list item opens with a paragraph, so one that keeps only its nested list gets an empty one.
    return node.type.createAndFill(attrs, kept, node.marks);
}

function withoutBreaks(textblock: Node, side: Side): Node | null {
    let part = textblock;
    while (part.childCount) {
        const edge = side === 'before' ? part.child(part.childCount - 1) : part.child(0);
        if (edge.type.name !== 'hardBreak') break;
        part = side === 'before' ? part.cut(0, part.content.size - 1) : part.cut(1);
    }
    return part.textContent.trim() ? part : null;
}
