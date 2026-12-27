// A small rich-text editor on TipTap, for text such as a mail body, a card's description or an email signature: bold,
// italic, lists, quotes and links, with no headings or code. Its toolbar floats over a selection. It hands its
// content on as html and as plain text, without empty paragraphs at either end.

import { createDocument } from '@tiptap/core';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Fragment, Slice } from '@tiptap/pm/model';
import type { Editor } from '@tiptap/react';
import { EditorContent, useEditor } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import StarterKit from '@tiptap/starter-kit';
import { EigenLink, mathAsText } from '@workspace/lib/docs/eigendoc';
import { useEffect, useRef } from 'react';
import { isFilesOnlyClipboard } from '../../hooks/use-file-paste-target';
import { cn } from '../../lib/utils';
import { LeaveQuoteOnEnter } from './leave-quote-on-enter';
import { lightEditorText } from './light-editor-text';
import { LIGHT_EDITOR_BUBBLE_MENU, LightEditorToolbar } from './light-editor-toolbar';

type LightEditorProps = {
    content: string;
    onChange?: (html: string) => void;
    onChangeText?: (text: string) => void;
    // The trimmed html and text of the first parse, so a caller that compares against them sees no change until an edit.
    onReady?: (arg: { editor: Editor; html: string; text: string }) => void;
    placeholder?: string;
    // The id of the label that names the field, such as a form's "Description".
    labelledBy?: string;
    // The id of the message under the field that says what is wrong with it, which marks the field invalid.
    errorId?: string;
    className?: string;
    editable?: boolean;
    proseStyle?: boolean;
    // A minimum height goes here: the editor fills this box, and the shared .tiptap style overrides one of its own.
    containerClassName?: string;
    // An editor in a scaled layer draws its floating toolbar in here, not beside its text. Read once, when the editor
    // mounts.
    toolbarParent?: HTMLElement;
    // Read once, when the editor mounts.
    taskList?: boolean;
    // Inside a form, Mod+Enter adds no line break, so the form's submit shortcut gets the key. Read once, when the editor
    // mounts.
    submitOnModEnter?: boolean;
    // Enter in a quote goes on below it on a normal line, as a mail reply wants. Read once, when the editor mounts.
    leaveQuoteOnEnter?: boolean;
};

export function LightEditor({
    content,
    onChange,
    onChangeText,
    onReady,
    placeholder,
    labelledBy,
    errorId,
    className,
    editable = true,
    proseStyle = true,
    containerClassName = 'relative flex flex-col h-full',
    toolbarParent,
    taskList = false,
    submitOnModEnter = false,
    leaveQuoteOnEnter = false,
}: LightEditorProps) {
    const menu = useRef<HTMLDivElement>(null);
    const editor = useEditor({
        extensions: [
            StarterKit.configure({
                heading: false,
                codeBlock: false,
                code: false,
                horizontalRule: false,
                link: false,
            }),
            EigenLink,
            ...(taskList ? [TaskList, TaskItem.configure({ nested: true })] : []),
            ...(leaveQuoteOnEnter ? [LeaveQuoteOnEnter] : []),
        ],
        content,
        onBeforeCreate: ({ editor: e }) => {
            const doc = createDocument(content, e.schema);
            e.options.content = { type: 'doc', content: withoutEndBreaks(doc.content).toJSON() };
        },
        editable,
        editorProps: {
            attributes: {
                class: cn(proseStyle && 'eigen-prose', 'outline-none', className),
                ...(placeholder ? { 'data-placeholder': placeholder } : {}),
                ...(labelledBy ? { 'aria-labelledby': labelledBy } : {}),
                ...(errorId ? { 'aria-invalid': 'true', 'aria-describedby': errorId } : {}),
            },
            // No equation node either: a pasted equation reads as its linear text.
            transformPastedHTML: mathAsText,
            transformPasted: ({ content: pasted, openStart, openEnd }) =>
                new Slice(withoutEndBreaks(pasted), openStart, openEnd),
            // No file node in the schema: decline files-only pastes so the event bubbles to the host's attach flow.
            handlePaste: (_view, event) => event.clipboardData != null && isFilesOnlyClipboard(event.clipboardData),
            // This runs before the line-break shortcut, so taking Mod+Enter here keeps the line break out.
            handleKeyDown: (_view, event) =>
                submitOnModEnter && (event.metaKey || event.ctrlKey) && event.key === 'Enter',
        },
        onUpdate: ({ editor: e }) => {
            onChange?.(trimEmptyEdges(e.getHTML()));
            onChangeText?.(lightEditorText(e.state.doc));
        },
        // Tiptap keeps the toolbar through the first blur after a press on it, though our buttons leave the focus in the
        // text, and while the focus is anywhere in its parent.
        onBlur: ({ editor: e, event }) => {
            if (event.relatedTarget instanceof Node && menu.current?.contains(event.relatedTarget)) return;
            e.commands.setMeta(LIGHT_EDITOR_BUBBLE_MENU, 'hide');
        },
    });

    const readyFiredRef = useRef(false);
    useEffect(() => {
        // When React shows a rendered editor late, as after a lazy load, Tiptap has destroyed it and makes another.
        if (readyFiredRef.current || editor.isDestroyed) return;
        readyFiredRef.current = true;
        onReady?.({ editor, html: trimEmptyEdges(editor.getHTML()), text: lightEditorText(editor.state.doc) });
    }, [editor, onReady]);

    return (
        <div className={containerClassName}>
            <BubbleMenu
                ref={menu}
                editor={editor}
                pluginKey={LIGHT_EDITOR_BUBBLE_MENU}
                appendTo={toolbarParent}
                className={toolbarParent && 'z-50'}
            >
                <LightEditorToolbar editor={editor} taskList={taskList} />
            </BubbleMenu>
            <EditorContent editor={editor} className="flex-1 flex flex-col [&>.tiptap]:flex-1" />
        </div>
    );
}

// A line break at the end of a paragraph shows nothing in HTML, but the editor draws a line for it: the `<p><br></p>`
// a mail writes for a blank line would be two lines high.
function withoutEndBreaks(blocks: Fragment): Fragment {
    const { content } = blocks;
    return Fragment.from(
        content.map((node) => {
            if (node.isInline) return node;
            if (!node.isTextblock) return node.copy(withoutEndBreaks(node.content));
            return node.lastChild?.type.name === 'hardBreak' ? node.cut(0, node.content.size - 1) : node;
        }),
    );
}

// An empty paragraph in the middle is spacing the user added.
const EMPTY_PARA_LEADING = /^\s*(?:<p>(?:\s|&nbsp;|<br\s*\/?>)*<\/p>\s*)+/i;
const EMPTY_PARA_TRAILING = /(?:\s*<p>(?:\s|&nbsp;|<br\s*\/?>)*<\/p>)+\s*$/i;

function trimEmptyEdges(html: string): string {
    return html.replace(EMPTY_PARA_LEADING, '').replace(EMPTY_PARA_TRAILING, '');
}
