// The React context the Workbook provides to every part of the grid: what never changes in a Session, such as the
// way to read and write the workbook, the DOM refs and the host's hooks, undo and redo, and the paste a menu row runs.
// A part renders a field through useWorkbook, so a step that replaced another field leaves it alone. A handler reads
// `getContext()`, which holds every write so far, never a value an earlier render read.

import React, { useContext, useSyncExternalStore } from 'react';
import type { Context, GridView, RefValues } from '../state';
import { defaultContext } from '../state';
import type { Recipe } from '../state/session';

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
    subscribe: (listener: () => void) => () => void;
    getContext: () => Context;
    setContext: (recipe: Recipe) => void;
    refs: RefValues;
    handleUndo: () => void;
    handleRedo: () => void;
    pasteClipboard: (clipboardData: DataTransfer) => void;
}>({
    subscribe: () => () => {},
    getContext: () => defaultWorkbook,
    setContext: () => {},
    handleUndo: () => {},
    handleRedo: () => {},
    pasteClipboard: () => {},
    refs: defaultRefs,
});

// One field of the workbook as it is now, such as its selections, compared by identity: a step assigns each field it
// changes a new value. `select` returns a field or a value the book hands out, never a fresh object or array, which
// would differ on every read.
function useWorkbook<T>(select: (context: Context) => T): T {
    const { subscribe, getContext } = useContext(WorkbookContext);
    return useSyncExternalStore(subscribe, () => select(getContext()));
}

// The open sheet's cells and their pixel edges, which most parts of the grid lay out from.
function useGrid(): GridView {
    return {
        book: useWorkbook((c) => c.book),
        currentSheetId: useWorkbook((c) => c.currentSheetId),
        visibledatarow: useWorkbook((c) => c.visibledatarow),
        visibledatacolumn: useWorkbook((c) => c.visibledatacolumn),
    };
}

export { useGrid, useWorkbook, WorkbookContext, workbookRefs };
