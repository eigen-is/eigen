// Drive's edit page for a text file, such as a .txt, a .md or source code: CodeMirror under the edit toolbar, with the
// find bar, the conflict dialog, the Cancel question and the leave guard around it. Highlighting is picked from the file
// name and drawn in the app's own colors, so it follows light and dark. The text page mounts it on Edit, and a save
// writes the text as typed, in the file's own line endings.

import { defaultKeymap, history, historyKeymap, redo, undo } from '@codemirror/commands';
import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { php } from '@codemirror/lang-php';
import { python } from '@codemirror/lang-python';
import { rust } from '@codemirror/lang-rust';
import { sql } from '@codemirror/lang-sql';
import { xml } from '@codemirror/lang-xml';
import { yaml, yamlFrontmatter } from '@codemirror/lang-yaml';
import { bracketMatching, HighlightStyle, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import {
    drawSelection,
    EditorView,
    highlightActiveLine,
    highlightActiveLineGutter,
    keymap,
    lineNumbers,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { getExtension } from '@workspace/lib/constants/preview';
import { downloadBlob } from '@workspace/lib/download';
import type { DrivePath } from '@workspace/lib/types/drive';
import { Button } from '@workspace/ui/components/button';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { Column, ColumnLayout, LeaveGuard } from '@workspace/ui/components/layout/app';
import { BackButton, Toolbar, TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { DocSearchProvider } from '@workspace/ui/components/search/doc-search-provider';
import { FindInDocumentButton } from '@workspace/ui/components/search/find-in-document-button';
import { DISCARD_CHANGES_QUESTION } from '@workspace/ui/hooks/use-discard-changes';
import { Redo, Undo } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ConflictDialog } from './conflict-dialog';
import { useCodeMirrorSearchController } from './use-codemirror-search-controller';
import { useEditorSave } from './use-editor-save';

type CodeEditorProps = {
    content: string;
    etag: string;
    path: DrivePath;
    onBack: () => void;
    onDone: () => void;
    onReload: () => void;
};

export function CodeEditor({ content, etag, path, onBack, onDone, onReload }: CodeEditorProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const [view, setView] = useState<EditorView | null>(null);
    const [eol] = useState(() => lineEnding(content));
    // A byte order mark stays out of the editor, where text typed at the start would land before it, and goes back on save.
    const [bom] = useState(() => (content.startsWith(BOM) ? BOM : ''));
    const search = useCodeMirrorSearchController(view);
    const getContent = () => (view ? bom + view.state.doc.sliceString(0, undefined, eol) : content);
    const editorSave = useEditorSave({ path, etag, getContent, onDone });

    useEffect(() => {
        if (!containerRef.current) return;
        const created = new EditorView({
            state: EditorState.create({
                doc: content.slice(bom.length),
                extensions: [
                    lineNumbers(),
                    highlightActiveLine(),
                    highlightActiveLineGutter(),
                    drawSelection(),
                    bracketMatching(),
                    indentUnit.of(indentation(content)),
                    history(),
                    keymap.of([...defaultKeymap, ...historyKeymap]),
                    languageFor(path.name),
                    EditorView.lineWrapping,
                    eigenTheme,
                    syntaxHighlighting(eigenHighlightStyle),
                    search.extension,
                    EditorView.updateListener.of((update) => {
                        if (update.docChanged) editorSave.markDirty();
                    }),
                ],
            }),
            parent: containerRef.current,
        });
        // It mounts when Edit is pressed, so typing goes into the text at once.
        created.focus();
        setView(created);
        return () => {
            created.destroy();
            setView(null);
        };
    }, []);

    const handleUndo = () => view && undo(view);
    const handleRedo = () => view && redo(view);

    const toolbar = (
        <Toolbar>
            <div className="flex items-center gap-1">
                <BackButton onClick={onBack} label="Files" />
                <TooltipButton icon={Undo} tooltipText="Undo" preventFocusLoss onClick={handleUndo} />
                <TooltipButton icon={Redo} tooltipText="Redo" preventFocusLoss onClick={handleRedo} />
                <FindInDocumentButton />
            </div>
            <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" onClick={editorSave.cancel}>
                    Cancel
                </Button>
                <Button size="sm" pending={editorSave.saving} onClick={editorSave.save}>
                    Save
                </Button>
            </div>
        </Toolbar>
    );

    return (
        <ColumnLayout>
            {/* The find bar's provider wraps the Column, and this grows it in the row. */}
            <div className="flex-1 min-w-0 h-full">
                <DocSearchProvider controller={search.controller} onUndo={handleUndo} onRedo={handleRedo}>
                    <Column id="editor" width="flex" toolbar={toolbar}>
                        <div ref={containerRef} className="h-full overflow-hidden" />
                        <ConflictDialog
                            open={editorSave.conflictOpen}
                            onOpenChange={editorSave.closeConflict}
                            onOverwrite={editorSave.overwrite}
                            onReload={onReload}
                            onDownload={() => {
                                downloadBlob(new Blob([getContent()], { type: 'text/plain' }), path.name);
                                onReload();
                            }}
                        />
                        {/* Keep editing puts the caret back where it was. Discard closes the editor, and with it the
                            view. */}
                        <ConfirmDialog
                            {...DISCARD_CHANGES_QUESTION}
                            open={editorSave.discardOpen}
                            onOpenChange={editorSave.setDiscardOpen}
                            destructive
                            onConfirm={onDone}
                            onCloseAutoFocus={(event) => {
                                if (!view?.dom.isConnected) return;
                                event.preventDefault();
                                view.focus();
                            }}
                        />
                        <LeaveGuard active={editorSave.atRisk} />
                    </Column>
                </DocSearchProvider>
            </div>
        </ColumnLayout>
    );
}

const BOM = '\uFEFF';

// A progress bar leaves lone CRs in a log whose lines end in LF, so a lone CR counts only in a text without any LF.
// Mixed LF and CRLF settle on the more common one.
function lineEnding(text: string): string {
    const breaks = text.match(/\r?\n/g);
    if (!breaks) return text.includes('\r') ? '\r' : '\n';
    const crlfs = breaks.filter((lineBreak) => lineBreak === '\r\n').length;
    return crlfs > breaks.length / 2 ? '\r\n' : '\n';
}

// What Enter indents a new line with: a tab when most of the text's indented lines start with one, else CodeMirror's own
// two spaces. A line with a single space is no indent, as in a comment block.
function indentation(text: string): string {
    const indents = text.match(/^(?:\t| {2})/gm) ?? [];
    const tabs = indents.filter((indent) => indent === '\t').length;
    return tabs > indents.length / 2 ? '\t' : '  ';
}

// The size view mode and the quick preview draw a file's code at: eigen-prose.css's 11pt text, and 0.85em in a <pre>.
const CODE_FONT_SIZE = 'calc(11pt * 0.85)';

const eigenTheme = EditorView.theme({
    '&': { height: '100%', color: 'var(--foreground)', backgroundColor: 'var(--background)' },
    '.cm-scroller': { overflow: 'auto', fontFamily: 'var(--font-mono)', fontSize: CODE_FONT_SIZE },
    '.cm-content': { padding: 'var(--app-gutter-y) 0', caretColor: 'var(--foreground)' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--foreground)' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
        { backgroundColor: 'var(--selected)' },
    '.cm-activeLine': { backgroundColor: 'color-mix(in oklab, var(--muted) 50%, transparent)' },
    '.cm-gutters': {
        paddingRight: '0.5rem',
        color: 'var(--muted-foreground)',
        backgroundColor: 'var(--background)',
        border: 'none',
    },
    '.cm-activeLineGutter': { color: 'var(--foreground)', backgroundColor: 'transparent' },
    '&.cm-focused .cm-matchingBracket': { backgroundColor: 'var(--selected-hover)' },
});

// Syntax colors from the theme's tokens, so they follow light and dark. Names, types and properties keep the text color.
const eigenHighlightStyle = HighlightStyle.define([
    { tag: tags.meta, color: 'var(--muted-foreground)' },
    { tag: tags.link, textDecoration: 'underline' },
    { tag: tags.heading, textDecoration: 'underline', fontWeight: 'bold' },
    { tag: tags.emphasis, fontStyle: 'italic' },
    { tag: tags.strong, fontWeight: 'bold' },
    { tag: tags.strikethrough, textDecoration: 'line-through' },
    { tag: [tags.keyword, tags.invalid], color: 'var(--destructive)' },
    {
        tag: [tags.atom, tags.bool, tags.url, tags.contentSeparator, tags.labelName, tags.literal, tags.macroName],
        color: 'var(--link)',
    },
    { tag: [tags.string, tags.regexp, tags.escape, tags.special(tags.string)], color: 'var(--success)' },
    { tag: tags.comment, color: 'var(--muted-foreground)' },
]);

function languageFor(fileName: string) {
    switch (getExtension(fileName)) {
        case '.json':
            return json();
        case '.yaml':
        case '.yml':
            return yaml();
        case '.xml':
            return xml();
        case '.html':
        case '.htm':
        case '.svelte':
        case '.vue':
        case '.astro':
            return html();
        case '.css':
            return css();
        case '.md':
        case '.markdown':
            return yamlFrontmatter({ content: markdown() });
        case '.js':
        case '.mjs':
        case '.cjs':
            return javascript();
        case '.jsx':
            return javascript({ jsx: true });
        case '.ts':
        case '.mts':
        case '.cts':
            return javascript({ typescript: true });
        case '.tsx':
            return javascript({ jsx: true, typescript: true });
        case '.py':
            return python();
        case '.rs':
            return rust();
        case '.sql':
        case '.graphql':
        case '.gql':
            return sql();
        case '.php':
            return php();
        default:
            return [];
    }
}
