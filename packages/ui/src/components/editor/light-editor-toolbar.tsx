// The row of formatting buttons that floats over a LightEditor's selection: bold, italic, lists, quote and a link. The
// link button and the pencil of the link card, which is drawn here too, open a small URL field. Enter there sets a link a
// browser can open, without submitting a form the editor sits in, and Escape drops what was typed without closing a
// dialog around it; both give the focus back to the editor.

import type { Editor } from '@tiptap/react';
import { useEditorState } from '@tiptap/react';
import type { DocLink } from '@workspace/lib/docs/eigendoc';
import { webLinkHref } from '@workspace/lib/validation';
import { Bold, Italic, Link, List, ListChecks, ListOrdered, Quote } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { isImeKey } from '../../hooks/is-ime-key';
import { TooltipButton } from '../layout/toolbar/tooltip-button';
import { EditorLinkCard } from './editor-link-card';

// The toolbar's data-slot. A host that has it drawn outside the editor tells by it that a focus there is the editor's.
export const LIGHT_EDITOR_TOOLBAR = 'light-editor-toolbar';

// The key of the bubble menu the toolbar sits in, so the toolbar can ask the menu to show or to place itself again.
export const LIGHT_EDITOR_BUBBLE_MENU = 'lightEditorBubbleMenu';

// Whether the editor has checklists is passed in: one that React shows late is destroyed by then, and has no schema.
export function LightEditorToolbar({ editor, taskList }: { editor: Editor; taskList: boolean }) {
    // What the URL field holds, or null while it is closed.
    const [linkUrl, setLinkUrl] = useState<string | null>(null);
    const showLinkInput = linkUrl !== null;
    const linkField = useRef<HTMLInputElement>(null);
    // The editor re-renders nothing on a new selection, so the toolbar follows what it shows.
    const active = useEditorState({
        editor,
        selector: ({ editor: e }) => ({
            bold: e.isActive('bold'),
            italic: e.isActive('italic'),
            bulletList: e.isActive('bulletList'),
            orderedList: e.isActive('orderedList'),
            taskList: e.isActive('taskList'),
            blockquote: e.isActive('blockquote'),
            link: e.isActive('link'),
        }),
    });

    // The field widens the toolbar past where its menu was placed, and focusing it there could scroll a dialog sideways.
    useEffect(() => {
        if (!showLinkInput) return;
        linkField.current?.focus({ preventScroll: true });
        editor.view.dispatch(editor.state.tr.setMeta(LIGHT_EDITOR_BUBBLE_MENU, 'updatePosition'));
        // The address is for the selection the field opened on, not for the next one.
        const close = () => setLinkUrl(null);
        editor.on('focus', close);
        return () => {
            editor.off('focus', close);
        };
    }, [editor, showLinkInput]);

    // An address no browser opens stays in the field.
    const closeLinkField = (typed: string) => {
        const href = webLinkHref(typed);
        if (typed.trim() && !href) return;
        const chain = editor.chain().focus();
        if (href) chain.setLink({ href });
        // The next key would replace a link left selected.
        if (href || active.link) chain.setTextSelection(editor.state.selection.to);
        chain.run();
        setLinkUrl(null);
    };

    // The menu waits a quarter second to show a new selection, and its field can't take the focus before that.
    const editLink = ({ from, to, href }: DocLink) => {
        editor.chain().setTextSelection({ from, to }).setMeta(LIGHT_EDITOR_BUBBLE_MENU, 'show').run();
        setLinkUrl(href);
    };

    return (
        <div
            data-slot={LIGHT_EDITOR_TOOLBAR}
            className="flex items-center gap-0.5 p-1 rounded-md border bg-popover text-popover-foreground shadow-md max-sm:max-w-72 max-sm:flex-wrap"
        >
            <EditorLinkCard editor={editor} onEdit={editLink} />
            <TooltipButton
                icon={Bold}
                active={active.bold}
                className="h-7 w-7"
                preventFocusLoss
                onClick={() => editor.chain().focus().toggleBold().run()}
                tooltipText="Bold"
            />
            <TooltipButton
                icon={Italic}
                active={active.italic}
                className="h-7 w-7"
                preventFocusLoss
                onClick={() => editor.chain().focus().toggleItalic().run()}
                tooltipText="Italic"
            />
            <TooltipButton
                icon={List}
                active={active.bulletList}
                className="h-7 w-7"
                preventFocusLoss
                onClick={() => editor.chain().focus().toggleBulletList().run()}
                tooltipText="Bullet list"
            />
            <TooltipButton
                icon={ListOrdered}
                active={active.orderedList}
                className="h-7 w-7"
                preventFocusLoss
                onClick={() => editor.chain().focus().toggleOrderedList().run()}
                tooltipText="Numbered list"
            />
            {taskList && (
                <TooltipButton
                    icon={ListChecks}
                    active={active.taskList}
                    className="h-7 w-7"
                    preventFocusLoss
                    onClick={() => editor.chain().focus().toggleTaskList().run()}
                    tooltipText="Checklist"
                />
            )}
            <TooltipButton
                icon={Quote}
                active={active.blockquote}
                className="h-7 w-7"
                preventFocusLoss
                onClick={() => editor.chain().focus().toggleBlockquote().run()}
                tooltipText="Quote"
            />
            <TooltipButton
                icon={Link}
                active={active.link}
                className="h-7 w-7"
                preventFocusLoss
                onClick={() => {
                    if (active.link) {
                        editor.chain().focus().unsetLink().run();
                    } else {
                        setLinkUrl(linkUrl ?? '');
                    }
                }}
                tooltipText="Link"
            />
            {showLinkInput && (
                <input
                    ref={linkField}
                    type="url"
                    aria-label="Link URL"
                    // Radix hears Escape on the document first, so this keeps a dialog around the editor open.
                    data-owns-escape
                    placeholder="https://..."
                    className="ml-1 px-2 py-1 text-xs border rounded bg-background w-40 max-sm:grow"
                    value={linkUrl}
                    onChange={(e) => setLinkUrl(e.target.value)}
                    onKeyDown={(e) => {
                        if (isImeKey(e.nativeEvent)) return;
                        if (e.key === 'Enter') {
                            e.preventDefault();
                            closeLinkField(linkUrl);
                        }
                        if (e.key === 'Escape') {
                            // It would end a slide's text session.
                            e.stopPropagation();
                            closeLinkField('');
                        }
                    }}
                />
            )}
        </div>
    );
}
