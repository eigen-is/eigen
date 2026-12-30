// The React context the Workbook provides to every part of the grid: what never changes in a Session, such as the
// way to read and write the workbook, the DOM refs and the host's hooks, undo and redo, and the paste a menu row runs.
// A part renders a field through useWorkbook, so a step that replaced another field leaves it alone. A handler reads
// `getContext()`, which holds every write so far, never a value an earlier render read.

import React, { useContext, useSyncExternalStore } from 'react';
import type { Context, GridView, RefValues } from '../state';
import { defaultContext } from '../state';
import type { Listener, Recipe } from '../state/session';

// The DOM refs and the scroll cache of one mounted workbook, with no host hooks yet.
function workbookRefs(): RefValues {
    return {
        globalCache: { scrollLeft: 0, scrollTop: 0, scrollListeners: new Set(), linkCardHeld: { current: false } },
        cellInput: React.createRef<HTMLDivElement | null>(),
        fxInput: React.createRef<HTMLDivElement | null>(),
        canvas: React.createRef<HTMLCanvasElement | null>(),
        cellArea: React.createRef<HTMLDivElement | null>(),
        workbookContainer: React.createRef<HTMLDivElement | null>(),
        hooks: { current: {} },
    };
}

const defaultRefs = workbookRefs();

const defaultWorkbook = defaultContext(defaultRefs);

const WorkbookContext = React.createContext<{
    subscribe: (listener: Listener) => () => void;
    getContext: () => Context;
    setContext: (recipe: Recipe) => void;
    // What a menu row, a dialog's opener or a tab does: it saves the text being typed first, and a text its cell refuses
    // stays open with nothing else done. A row that styles the text goes through setContext and leaves it open.
    saveThen: (recipe: Recipe) => void;
    refs: RefValues;
    handleUndo: () => void;
    handleRedo: () => void;
    // The edits until the release it returns join one undo step.
    beginGesture: () => () => void;
    pasteClipboard: (clipboardData: DataTransfer, valuesOnly: boolean) => void;
}>({
    subscribe: () => () => {},
    getContext: () => defaultWorkbook,
    setContext: () => {},
    saveThen: () => {},
    handleUndo: () => {},
    handleRedo: () => {},
    beginGesture: () => () => {},
    pasteClipboard: () => {},
    refs: defaultRefs,
});

// One field of the workbook, compared by identity, as a step gives each field it changes a new value. `select` returns
// a field or a value the book hands out, never a fresh object or array, which would differ on every read.
function useWorkbook<T>(select: (context: Context) => T): T {
    const { subscribe, getContext } = useContext(WorkbookContext);
    return useSyncExternalStore(subscribe, () => select(getContext()));
}

// The open sheet's cells and their pixel edges, for a part that places several things on the grid.
function useGrid(): GridView {
    return {
        book: useWorkbook((c) => c.book),
        currentSheetId: useWorkbook((c) => c.currentSheetId),
        visibledatarow: useWorkbook((c) => c.visibledatarow),
        visibledatacolumn: useWorkbook((c) => c.visibledatacolumn),
    };
}

export { useGrid, useWorkbook, WorkbookContext, workbookRefs };
