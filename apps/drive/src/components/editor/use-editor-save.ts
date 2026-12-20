// The save story of Drive's text editor: whether its text is unsaved, its saves, the conflict a save can meet and the
// "Discard changes?" its Cancel asks. Each save sends the etag the editor loaded, or the one its last save answered,
// so a file someone changed meanwhile answers a conflict instead of being overwritten. `atRisk` says a close would
// lose work: unsaved edits, or a save in flight, which may still fail.

import { useHotkey } from '@tanstack/react-hotkeys';
import { useFileSave } from '@workspace/lib/editor';
import type { DrivePath } from '@workspace/lib/types/drive';
import { useDialogOpen } from '@workspace/ui/hooks/use-dialog-open';
import { useRef, useState } from 'react';

// The toolbar's Save closes the editor once the text is saved, and Mod+S keeps it open.
type AfterSave = 'close' | 'stay';

type EditorSaveOptions = {
    path: DrivePath;
    etag: string;
    getContent: () => string;
    onDone: () => void;
};

type EditorSave = {
    atRisk: boolean;
    saving: boolean;
    markDirty: () => void;
    save: () => void;
    conflictOpen: boolean;
    closeConflict: () => void;
    overwrite: () => void;
    cancel: () => void;
    discardOpen: boolean;
    setDiscardOpen: (open: boolean) => void;
};

export function useEditorSave({ path, etag, getContent, onDone }: EditorSaveOptions): EditorSave {
    const [unsaved, setUnsaved] = useState(false);
    // What the save that met the conflict was to do next, so Overwrite ends where that save would have.
    const [conflict, setConflict] = useState<AfterSave | null>(null);
    const [discardOpen, setDiscardOpen] = useState(false);
    const etagRef = useRef(etag);
    // Counts edits, so a save that lands knows whether the user typed while it was in flight.
    const editsRef = useRef(0);
    const fileSave = useFileSave(path.ownerId, path.mountId, path.id);
    const saving = fileSave.isPending;
    const atRisk = unsaved || saving;

    const save = (after: AfterSave, force = false) => {
        if (saving) return;
        if (!unsaved) {
            if (after === 'close') onDone();
            return;
        }
        const sentEdits = editsRef.current;
        fileSave.mutate(
            { content: getContent(), expectedEtag: etagRef.current, force },
            {
                onSuccess: (result) => {
                    if (result.conflict) {
                        setConflict(after);
                        return;
                    }
                    etagRef.current = result.etag;
                    if (editsRef.current !== sentEdits) return;
                    setUnsaved(false);
                    if (after === 'close') onDone();
                },
            },
        );
    };

    const dialogOpen = useDialogOpen();
    useHotkey(
        'Mod+S',
        (event) => {
            event.preventDefault();
            save('stay');
        },
        { enabled: !dialogOpen },
    );

    return {
        atRisk,
        saving,
        markDirty: () => {
            editsRef.current++;
            setUnsaved(true);
        },
        save: () => save('close'),
        conflictOpen: conflict !== null,
        closeConflict: () => setConflict(null),
        overwrite: () => {
            setConflict(null);
            if (conflict) save(conflict, true);
        },
        cancel: () => (atRisk ? setDiscardOpen(true) : onDone()),
        discardOpen,
        setDiscardOpen,
    };
}
