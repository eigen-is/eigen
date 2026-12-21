// The React context the Workbook provides to every part of the grid: the workbook it renders, the way to write it, the
// DOM refs and the host's hooks, undo and redo, and the paste a menu row runs. A part renders a field through
// useWorkbook, so a step that replaced another field leaves it alone. A handler reads `getContext()`, which holds every
// write so far, never a value an earlier render read. A host render changes none of this, so the parts behind a memo
// stay as they are.

import React, { useContext, useSyncExternalStore } from 'react';
import type { Context, GlobalCache, RefValues } from '../state';
import { defaultContext } from '../state';
import type { Recipe } from '../state/session';

const defaultGlobalCache: GlobalCache = {
    scrollLeft: 0,
    scrollTop: 0,
    scrollListeners: new Set(),
    linkCardHeld: { current: false },
};

const defaultRefs: RefValues = {
    globalCache: defaultGlobalCache,
    cellInput: React.createRef<HTMLDivElement | null>(),
    fxInput: React.createRef<HTMLDivElement | null>(),
    canvas: React.createRef<HTMLCanvasElement | null>(),
    cellArea: React.createRef<HTMLDivElement | null>(),
    workbookContainer: React.createRef<HTMLDivElement | null>(),
    hooks: { current: {} },
};

const defaultWorkbook = defaultContext(defaultRefs);

const WorkbookContext = React.createContext<{
    context: Context;
    subscribe: (listener: () => void) => () => void;
    getContext: () => Context;
    setContext: (recipe: Recipe) => void;
    aspectLocked: boolean;
    refs: RefValues;
    handleUndo: () => void;
    handleRedo: () => void;
    pasteClipboard: (clipboardData: DataTransfer) => void;
}>({
    context: defaultWorkbook,
    subscribe: () => () => {},
    getContext: () => defaultWorkbook,
    setContext: () => {},
    aspectLocked: false,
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

export { useWorkbook, WorkbookContext };
