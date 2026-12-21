// The row of formatting buttons above or over a LightEditor: bold, italic, lists, quote and a link. The link button
// opens a small URL field. Enter there sets the link without submitting a form the editor sits in, and Escape drops
// what was typed without closing a dialog around it; both give the focus back to the editor.

import type { Editor } from '@tiptap/react';
import { useEditorState } from '@tiptap/react';
import { webLinkHref } from '@workspace/lib/validation';
import { Bold, Italic, Link, List, ListChecks, ListOrdered, Quote } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cn } from '../../lib/utils';

// The key of the bubble menu a floating toolbar sits in, so the toolbar can ask the menu to place itself again.
export const LIGHT_EDITOR_BUBBLE_MENU = 'lightEditorBubbleMenu';

export function LightEditorToolbar({ editor }: { editor: Editor }) {
    const [linkUrl, setLinkUrl] = useState('');
    const [showLinkInput, setShowLinkInput] = useState(false);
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

    // The field widens a floating toolbar past where its menu was placed, and in a dialog that scrolls, focusing the
    // field would scroll the dialog sideways to show it. So the menu places itself again and the focus does not scroll.
    useEffect(() => {
        if (!showLinkInput) return;
        linkField.current?.focus({ preventScroll: true });
        editor.view.dispatch(editor.state.tr.setMeta(LIGHT_EDITOR_BUBBLE_MENU, 'updatePosition'));
    }, [editor, showLinkInput]);

    // Enter sets the typed link, Escape drops it; either way the field closes empty and the editor has the focus. An
    // address no browser opens stays in the field.
    const closeLinkField = (set: boolean) => {
        const href = set ? webLinkHref(linkUrl) : null;
        if (set && linkUrl.trim() && !href) return;
        const chain = editor.chain().focus();
        if (href) chain.setLink({ href });
        chain.run();
        setShowLinkInput(false);
        setLinkUrl('');
    };

    return (
        <div className="flex items-center gap-0.5 p-1 rounded-md border bg-popover text-popover-foreground shadow-md">
            <ToolbarButton
                icon={Bold}
                isActive={active.bold}
                onClick={() => editor.chain().focus().toggleBold().run()}
                title="Bold"
            />
            <ToolbarButton
                icon={Italic}
                isActive={active.italic}
                onClick={() => editor.chain().focus().toggleItalic().run()}
                title="Italic"
            />
            <ToolbarButton
                icon={List}
                isActive={active.bulletList}
                onClick={() => editor.chain().focus().toggleBulletList().run()}
                title="Bullet list"
            />
            <ToolbarButton
                icon={ListOrdered}
                isActive={active.orderedList}
                onClick={() => editor.chain().focus().toggleOrderedList().run()}
                title="Numbered list"
            />
            {editor.schema.nodes.taskList && (
                <ToolbarButton
                    icon={ListChecks}
                    isActive={active.taskList}
                    onClick={() => editor.chain().focus().toggleTaskList().run()}
                    title="Checklist"
                />
            )}
            <ToolbarButton
                icon={Quote}
                isActive={active.blockquote}
                onClick={() => editor.chain().focus().toggleBlockquote().run()}
                title="Quote"
            />
            <ToolbarButton
                icon={Link}
                isActive={active.link}
                onClick={() => {
                    if (active.link) {
                        editor.chain().focus().unsetLink().run();
                    } else {
                        setShowLinkInput(true);
                    }
                }}
                title="Link"
            />
            {showLinkInput && (
                <input
                    ref={linkField}
                    type="url"
                    aria-label="Link URL"
                    // Escape closes this field only, not a dialog the editor sits in.
                    data-owns-escape
                    placeholder="https://..."
                    className="ml-1 px-2 py-1 text-xs border rounded bg-background w-40"
                    value={linkUrl}
                    onChange={(e) => setLinkUrl(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter') e.preventDefault();
                        if (e.key === 'Enter' || e.key === 'Escape') closeLinkField(e.key === 'Enter');
                    }}
                />
            )}
        </div>
    );
}

type ToolbarButtonProps = {
    icon: React.ComponentType<{ className?: string }>;
    isActive?: boolean;
    onClick: () => void;
    title: string;
};

function ToolbarButton({ icon: Icon, isActive, onClick, title }: ToolbarButtonProps) {
    return (
        <button
            type="button"
            title={title}
            aria-label={title}
            className={cn('p-1.5 rounded hover:bg-muted transition-colors', isActive && 'bg-muted text-foreground')}
            onMouseDown={(e) => {
                e.preventDefault();
                onClick();
            }}
        >
            <Icon className="h-4 w-4" />
        </button>
    );
}
