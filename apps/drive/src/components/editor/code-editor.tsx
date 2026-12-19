// Drive's one inline editor: CodeMirror over a text file, such as a .txt, a .md or source code, with
// highlighting picked from the file name and the app's light or dark theme. It sits under the edit
// toolbar, hosts the find bar, and saves the text exactly as typed through useEditorSave.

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
import { yaml } from '@codemirror/lang-yaml';
import { bracketMatching, defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { Compartment, EditorState } from '@codemirror/state';
import { oneDark } from '@codemirror/theme-one-dark';
import {
    drawSelection,
    EditorView,
    highlightActiveLine,
    highlightActiveLineGutter,
    keymap,
    lineNumbers,
} from '@codemirror/view';
import { downloadBlob } from '@workspace/lib/download';
import type { DrivePath } from '@workspace/lib/types/drive';
import { Column, LeaveGuard } from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { DocSearchProvider } from '@workspace/ui/components/search/doc-search-provider';
import { Redo, Undo } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ConflictDialog } from './conflict-dialog';
import { EditToolbar } from './editor-toolbar';
import { useCodeMirrorSearchController } from './use-codemirror-search-controller';
import { useEditorSave } from './use-editor-save';

type CodeEditorProps = {
    content: string;
    etag: string;
    path: DrivePath;
    canWrite: boolean;
    onBack: () => void;
    onCancel: () => void;
    onSaved: () => void;
    onReload: () => void;
};

export function CodeEditor({ content, etag, path, canWrite, onBack, onCancel, onSaved, onReload }: CodeEditorProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef(content);
    const [view, setView] = useState<EditorView | null>(null);
    // The theme sits in its own compartment, so a light or dark switch reconfigures the live view and keeps its
    // text, selection and undo history. Rebuilding the view would reset it to the content it opened with.
    const [themeCompartment] = useState(() => new Compartment());
    const isDark = useDarkMode();
    const searchController = useCodeMirrorSearchController(view, canWrite);

    const getContent = useCallback(() => contentRef.current, []);

    const { saveState, atRisk, showConflict, setShowConflict, markDirty, doSave, cancel, discardDialog } =
        useEditorSave({
            ownerId: path.ownerId,
            mountId: path.mountId,
            pathId: path.id,
            etag,
            getContent,
            onCancel,
        });

    useEffect(() => {
        if (!containerRef.current) return;
        const extensions = [
            lineNumbers(),
            highlightActiveLine(),
            highlightActiveLineGutter(),
            drawSelection(),
            bracketMatching(),
            history(),
            syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
            keymap.of([...defaultKeymap, ...historyKeymap]),
            languageExtension(path.name),
            themeCompartment.of(themeExtensions(isDark)),
            EditorView.updateListener.of((update) => {
                if (!update.docChanged) return;
                contentRef.current = update.state.doc.toString();
                markDirty();
            }),
        ];
        const created = new EditorView({
            state: EditorState.create({ doc: content, extensions }),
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

    useEffect(() => {
        view?.dispatch({ effects: themeCompartment.reconfigure(themeExtensions(isDark)) });
    }, [view, isDark]);

    const handleUndo = () => view && undo(view);
    const handleRedo = () => view && redo(view);

    const handleDownload = () => {
        downloadBlob(new Blob([contentRef.current], { type: 'text/plain' }), path.name);
        setShowConflict(false);
        onReload();
    };

    const handleSave = async () => {
        const ok = await doSave();
        if (ok) onSaved();
    };

    const toolbar = (
        <EditToolbar onBack={onBack} onCancel={cancel} onSave={handleSave} isSaving={saveState === 'saving'}>
            <TooltipButton icon={Undo} tooltipText="Undo" onClick={handleUndo} />
            <TooltipButton icon={Redo} tooltipText="Redo" onClick={handleRedo} />
        </EditToolbar>
    );

    return (
        <DocSearchProvider controller={searchController} onUndo={handleUndo} onRedo={handleRedo}>
            <Column id="list" width="flex" toolbar={toolbar}>
                <div ref={containerRef} className="h-full overflow-hidden" />
                <ConflictDialog
                    open={showConflict}
                    onOpenChange={setShowConflict}
                    onOverwrite={() => {
                        setShowConflict(false);
                        doSave(true);
                    }}
                    onReload={() => {
                        setShowConflict(false);
                        onReload();
                    }}
                    onDownload={handleDownload}
                />
                {discardDialog}
                <LeaveGuard active={atRisk} />
            </Column>
        </DocSearchProvider>
    );
}

function useDarkMode(): boolean {
    const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
    useEffect(() => {
        const observer = new MutationObserver(() => {
            setDark(document.documentElement.classList.contains('dark'));
        });
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
        return () => observer.disconnect();
    }, []);
    return dark;
}

function themeExtensions(isDark: boolean) {
    return [
        EditorView.lineWrapping,
        EditorView.theme({
            '&': { height: '100%' },
            '.cm-scroller': { overflow: 'auto' },
            '.cm-content': { padding: '16px 0', fontFamily: 'var(--font-mono)' },
            '.cm-gutters': { paddingRight: '8px', fontFamily: 'var(--font-mono)' },
        }),
        ...(isDark ? [oneDark] : []),
    ];
}

function languageExtension(fileName: string) {
    switch (fileName.slice(fileName.lastIndexOf('.')).toLowerCase()) {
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
            return markdown();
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
