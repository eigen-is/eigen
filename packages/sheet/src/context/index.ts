// The React context the Workbook provides to every part of the grid: the workbook it renders, the way to write it, the
// DOM refs and the host's hooks, undo and redo, and the paste a menu row runs. `context` is the workbook as it was last
// rendered. A read that must see a write made since that render, such as one right after an edit, goes through
// `getContext()`. A host render changes none of this, so the parts behind a memo stay as they are.

import React from 'react';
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

export { WorkbookContext };
