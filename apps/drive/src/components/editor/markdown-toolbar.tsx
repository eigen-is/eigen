// The markdown editor's formatting controls in Drive's edit toolbar. A wide bar shows them as icon buttons; a compact
// one folds them into a Format and an Insert menu, a bar of their own. Source mode shows only the toggle back to the
// rich editor. Each pick runs its command on the editor, which takes the focus back.

import type { Editor } from '@tiptap/react';
import { useIsCompactToolbar } from '@workspace/lib/media';
import {
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
} from '@workspace/ui/components/dropdown-menu';
import { AppBarMenu, TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { Menubar } from '@workspace/ui/components/menubar';
import { Separator } from '@workspace/ui/components/separator';
import {
    Bold,
    CheckSquare,
    Code,
    Code2,
    Heading1,
    Heading2,
    Heading3,
    Italic,
    Link,
    List,
    ListOrdered,
    Minus,
    Pilcrow,
    Quote,
    Redo,
    Strikethrough,
    Table,
    Type,
    Undo,
} from 'lucide-react';

type MarkdownToolbarButtonsProps = {
    editor: Editor;
    sourceMode: boolean;
    onToggleSource: () => void;
};

export function MarkdownToolbarButtons({ editor, sourceMode, onToggleSource }: MarkdownToolbarButtonsProps) {
    const isCompact = useIsCompactToolbar();

    return (
        <>
            {!sourceMode &&
                (isCompact ? (
                    <Menubar>
                        <AppBarMenu label="Format">
                            <DropdownMenuItem
                                disabled={!editor.can().undo()}
                                onClick={() => editor.chain().focus().undo().run()}
                            >
                                <Undo className="h-4 w-4" /> Undo
                            </DropdownMenuItem>
                            <DropdownMenuItem
                                disabled={!editor.can().redo()}
                                onClick={() => editor.chain().focus().redo().run()}
                            >
                                <Redo className="h-4 w-4" /> Redo
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuSub>
                                <DropdownMenuSubTrigger>
                                    <Type className="h-4 w-4" /> Text
                                </DropdownMenuSubTrigger>
                                <DropdownMenuSubContent>
                                    <DropdownMenuItem onClick={() => editor.chain().focus().toggleBold().run()}>
                                        <Bold className="h-4 w-4" /> Bold
                                    </DropdownMenuItem>
                                    <DropdownMenuItem onClick={() => editor.chain().focus().toggleItalic().run()}>
                                        <Italic className="h-4 w-4" /> Italic
                                    </DropdownMenuItem>
                                    <DropdownMenuItem onClick={() => editor.chain().focus().toggleStrike().run()}>
                                        <Strikethrough className="h-4 w-4" /> Strikethrough
                                    </DropdownMenuItem>
                                    <DropdownMenuItem onClick={() => editor.chain().focus().toggleCode().run()}>
                                        <Code className="h-4 w-4" /> Code
                                    </DropdownMenuItem>
                                </DropdownMenuSubContent>
                            </DropdownMenuSub>
                            <DropdownMenuSeparator />
                            <DropdownMenuSub>
                                <DropdownMenuSubTrigger>
                                    <Heading2 className="h-4 w-4" /> Heading
                                </DropdownMenuSubTrigger>
                                <DropdownMenuSubContent>
                                    <DropdownMenuItem onClick={() => editor.chain().focus().setParagraph().run()}>
                                        <Pilcrow className="h-4 w-4" /> Normal text
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                        onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
                                    >
                                        <Heading1 className="h-4 w-4" /> Heading 1
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                        onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
                                    >
                                        <Heading2 className="h-4 w-4" /> Heading 2
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                        onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
                                    >
                                        <Heading3 className="h-4 w-4" /> Heading 3
                                    </DropdownMenuItem>
                                </DropdownMenuSubContent>
                            </DropdownMenuSub>
                            <DropdownMenuSeparator />
                            <DropdownMenuSub>
                                <DropdownMenuSubTrigger>
                                    <List className="h-4 w-4" /> Lists
                                </DropdownMenuSubTrigger>
                                <DropdownMenuSubContent>
                                    <DropdownMenuItem onClick={() => editor.chain().focus().toggleBulletList().run()}>
                                        <List className="h-4 w-4" /> Bulleted
                                    </DropdownMenuItem>
                                    <DropdownMenuItem onClick={() => editor.chain().focus().toggleOrderedList().run()}>
                                        <ListOrdered className="h-4 w-4" /> Numbered
                                    </DropdownMenuItem>
                                    <DropdownMenuItem onClick={() => editor.chain().focus().toggleTaskList().run()}>
                                        <CheckSquare className="h-4 w-4" /> Checklist
                                    </DropdownMenuItem>
                                </DropdownMenuSubContent>
                            </DropdownMenuSub>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onClick={() => editor.chain().focus().toggleBlockquote().run()}>
                                <Quote className="h-4 w-4" /> Blockquote
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onClick={onToggleSource}>
                                <Code2 className="h-4 w-4" /> Source mode
                            </DropdownMenuItem>
                        </AppBarMenu>

                        <AppBarMenu label="Insert">
                            <DropdownMenuItem onClick={() => promptForLink(editor)}>
                                <Link className="h-4 w-4" /> Link
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => editor.chain().focus().setHorizontalRule().run()}>
                                <Minus className="h-4 w-4" /> Horizontal rule
                            </DropdownMenuItem>
                            <DropdownMenuItem
                                onClick={() =>
                                    editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
                                }
                            >
                                <Table className="h-4 w-4" /> Table
                            </DropdownMenuItem>
                        </AppBarMenu>
                    </Menubar>
                ) : (
                    <>
                        <TooltipButton
                            icon={Undo}
                            tooltipText="Undo"
                            onClick={() => editor.chain().focus().undo().run()}
                            preventFocusLoss
                            disabled={!editor.can().undo()}
                        />
                        <TooltipButton
                            icon={Redo}
                            tooltipText="Redo"
                            onClick={() => editor.chain().focus().redo().run()}
                            preventFocusLoss
                            disabled={!editor.can().redo()}
                        />
                        <Separator orientation="vertical" className="h-6 mx-1" />

                        <TooltipButton
                            icon={Bold}
                            tooltipText="Bold"
                            onClick={() => editor.chain().focus().toggleBold().run()}
                            preventFocusLoss
                            active={editor.isActive('bold')}
                        />
                        <TooltipButton
                            icon={Italic}
                            tooltipText="Italic"
                            onClick={() => editor.chain().focus().toggleItalic().run()}
                            preventFocusLoss
                            active={editor.isActive('italic')}
                        />
                        <TooltipButton
                            icon={Strikethrough}
                            tooltipText="Strikethrough"
                            onClick={() => editor.chain().focus().toggleStrike().run()}
                            preventFocusLoss
                            active={editor.isActive('strike')}
                        />
                        <TooltipButton
                            icon={Code}
                            tooltipText="Code"
                            onClick={() => editor.chain().focus().toggleCode().run()}
                            preventFocusLoss
                            active={editor.isActive('code')}
                        />
                        <Separator orientation="vertical" className="h-6 mx-1" />

                        <TooltipButton
                            icon={Heading1}
                            tooltipText="Heading 1"
                            onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
                            preventFocusLoss
                            active={editor.isActive('heading', { level: 1 })}
                        />
                        <TooltipButton
                            icon={Heading2}
                            tooltipText="Heading 2"
                            onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
                            preventFocusLoss
                            active={editor.isActive('heading', { level: 2 })}
                        />
                        <TooltipButton
                            icon={Heading3}
                            tooltipText="Heading 3"
                            onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
                            preventFocusLoss
                            active={editor.isActive('heading', { level: 3 })}
                        />
                        <Separator orientation="vertical" className="h-6 mx-1" />

                        <TooltipButton
                            icon={List}
                            tooltipText="Bullet list"
                            onClick={() => editor.chain().focus().toggleBulletList().run()}
                            preventFocusLoss
                            active={editor.isActive('bulletList')}
                        />
                        <TooltipButton
                            icon={ListOrdered}
                            tooltipText="Ordered list"
                            onClick={() => editor.chain().focus().toggleOrderedList().run()}
                            preventFocusLoss
                            active={editor.isActive('orderedList')}
                        />
                        <TooltipButton
                            icon={CheckSquare}
                            tooltipText="Task list"
                            onClick={() => editor.chain().focus().toggleTaskList().run()}
                            preventFocusLoss
                            active={editor.isActive('taskList')}
                        />
                        <Separator orientation="vertical" className="h-6 mx-1" />

                        <TooltipButton
                            icon={Quote}
                            tooltipText="Blockquote"
                            onClick={() => editor.chain().focus().toggleBlockquote().run()}
                            preventFocusLoss
                            active={editor.isActive('blockquote')}
                        />
                        <TooltipButton
                            icon={Minus}
                            tooltipText="Horizontal rule"
                            onClick={() => editor.chain().focus().setHorizontalRule().run()}
                            preventFocusLoss
                        />
                        <TooltipButton
                            icon={Link}
                            tooltipText="Link"
                            onClick={() => promptForLink(editor)}
                            preventFocusLoss
                            active={editor.isActive('link')}
                        />
                        <TooltipButton
                            icon={Table}
                            tooltipText="Insert table"
                            onClick={() =>
                                editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
                            }
                            preventFocusLoss
                        />
                        <Separator orientation="vertical" className="h-6 mx-1" />
                    </>
                ))}
            {/* Compact WYSIWYG folds the Source toggle into the Format menu; keep the standalone button
                for the wide toolbar and for source mode (where the Format menu isn't rendered). */}
            {(!isCompact || sourceMode) && (
                <TooltipButton
                    icon={Code2}
                    tooltipText={sourceMode ? 'WYSIWYG mode' : 'Source mode'}
                    onClick={onToggleSource}
                    active={sourceMode}
                />
            )}
        </>
    );
}

// With the caret inside a link, the whole link gets the new address, and the caret stays, as the next key would replace
// a link left selected.
function promptForLink(editor: Editor) {
    const url = window.prompt('URL');
    if (!url) return;
    const { to } = editor.state.selection;
    const chain = editor.chain().focus();
    if (editor.isActive('link')) chain.extendMarkRange('link').setLink({ href: url }).setTextSelection(to).run();
    else chain.setLink({ href: url }).run();
}
