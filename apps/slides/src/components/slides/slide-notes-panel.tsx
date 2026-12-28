// The current slide's speaker notes, a small rich-text field. The editor mounts it under the slide's background, in the
// side panel's slot for when nothing is selected. Every keystroke writes straight through, so the last writer wins.

import { sanitizeToLightEditorHtml } from '@workspace/lib/html-dom';
import type { VectorFrame } from '@workspace/lib/vector';
import { LightEditor } from '@workspace/ui/components/editor/light-editor';
import { LIGHT_EDITOR_TOOLBAR } from '@workspace/ui/components/editor/light-editor-toolbar';
import { PropertySection, useHeldGesture } from '@workspace/ui/components/properties-panel';
import { undoChord } from '@workspace/ui/lib/undoChord';
import { useId, useMemo, useRef, useState } from 'react';

type SlideNotesPanelProps = {
    frame: VectorFrame;
    updateFrame: (id: string, fields: Partial<VectorFrame>) => void;
};

export function SlideNotesPanel({ frame, updateFrame }: SlideNotesPanelProps) {
    const titleId = useId();
    return (
        <PropertySection title="Speaker notes" titleId={titleId}>
            {/* A peer can delete the slide under the caret, so each slide has a field of its own and no text crosses over. */}
            <NotesField
                key={frame.id}
                notes={frame.notes}
                onChange={(notes) => updateFrame(frame.id, { notes })}
                labelledBy={titleId}
            />
        </PropertySection>
    );
}

type NotesFieldProps = {
    notes: string;
    onChange: (notes: string) => void;
    labelledBy: string;
};

function NotesField({ notes, onChange, labelledBy }: NotesFieldProps) {
    const { hold, end } = useHeldGesture();
    const [focused, setFocused] = useState(false);
    // LightEditor reads its content once. So stored notes that are not what the field holds, such as a peer's or an
    // undo's, mount a new one, but never under the user's caret.
    const [field, setField] = useState({ mount: 0, holds: notes });
    if (!focused && field.holds !== notes) setField({ mount: field.mount + 1, holds: notes });
    // Any peer may have written the notes, and an edit would store them again as trusted markup.
    const content = useMemo(() => sanitizeToLightEditorHtml(field.holds), [field.mount]);
    // The html as the editor writes it, which can differ from the stored spelling: only an edit is stored.
    const written = useRef(content);

    return (
        <div
            onFocus={() => setFocused(true)}
            onBlur={({ currentTarget, relatedTarget: next }) => {
                // The toolbar's link field takes the focus while the edit goes on.
                const toolbar = `[data-slot="${LIGHT_EDITOR_TOOLBAR}"]`;
                if (next instanceof Element && (currentTarget.contains(next) || next.closest(toolbar))) return;
                setFocused(false);
                end();
            }}
            onKeyDown={(e) => {
                // The editor undoes its own typing. The canvas's document listener would undo the slide too.
                if (undoChord(e.nativeEvent)) e.stopPropagation();
            }}
        >
            <LightEditor
                key={field.mount}
                content={content}
                onReady={({ html }) => {
                    written.current = html;
                }}
                onChange={(html) => {
                    if (html === written.current) return;
                    written.current = html;
                    setField({ ...field, holds: html });
                    hold();
                    onChange(html);
                }}
                labelledBy={labelledBy}
                placeholder="Add speaker notes"
                proseStyle={false}
                className="px-2 py-1.5 text-xs break-words"
                containerClassName="relative flex flex-col min-h-24 max-h-64 overflow-y-auto rounded-md border border-input bg-background shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50"
                // The panel's scroller would clip it.
                toolbarParent={document.body}
            />
        </div>
    );
}
