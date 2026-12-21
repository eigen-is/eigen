// A stand-in for the Session a test of one part of the grid mounts that part under: it holds a Context, applies a
// recipe to a copy of it as a step does, and tells its subscribers. WorkbookStore provides it as the Workbook provides
// its Session. A test replaces the whole Context, such as a peer's edit landing, with `replace` inside act. Import
// it after installHappyDom.

import type { ReactNode } from 'react';
import { createElement, createRef, useMemo, useSyncExternalStore } from 'react';
import { WorkbookContext } from '../../context';
import type { Context, RefValues } from '../../state';
import type { Apply, Derive, Recipe } from '../../state/session';

// A recipe over the test's own kind of Context, such as one that keeps its old sheets beside it.
type StoreRecipe<C> = (ctx: C, apply: Apply, derive: Derive) => void;

export type Store<C extends Context> = ReturnType<typeof workbookStore<C>>;

// The workbook's refs, fresh for each mount.
export function workbookRefs(): RefValues {
    return {
        globalCache: {
            scrollLeft: 0,
            scrollTop: 0,
            scrollListeners: new Set<() => void>(),
            linkCardHeld: { current: false },
        },
        cellInput: createRef<HTMLDivElement | null>(),
        fxInput: createRef<HTMLDivElement | null>(),
        canvas: createRef<HTMLCanvasElement | null>(),
        cellArea: createRef<HTMLDivElement | null>(),
        workbookContainer: createRef<HTMLDivElement | null>(),
        hooks: { current: {} },
    };
}

// `apply` and `derive` take what a recipe hands the Session: by default every batch lands and an intent goes nowhere.
export function workbookStore<C extends Context>(
    initial: C,
    { apply = () => true, derive = () => {} }: { apply?: Apply; derive?: Derive } = {},
) {
    let context = initial;
    const listeners = new Set<() => void>();
    const replace = (next: C) => {
        context = next;
        for (const listener of listeners) listener();
    };
    return {
        getContext: () => context,
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        setContext: (recipe: StoreRecipe<C>) => {
            const next = { ...context };
            recipe(next, apply, derive);
            replace(next);
        },
        replace,
    };
}

// The store's provider. `setContext` takes the place of the store's own writer in what the parts read, such as one
// that counts the recipes or holds them.
export function WorkbookStore({
    store,
    setContext = store.setContext,
    children,
}: {
    store: Omit<Store<Context>, 'replace'>;
    setContext?: (recipe: Recipe) => void;
    children?: ReactNode;
}) {
    const context = useSyncExternalStore(store.subscribe, store.getContext);
    const { subscribe, getContext } = store;
    const value = useMemo(
        () => ({
            context,
            subscribe,
            getContext,
            setContext,
            aspectLocked: false,
            refs: context.getRefs(),
            handleUndo: () => {},
            handleRedo: () => {},
            pasteClipboard: () => {},
        }),
        [context, subscribe, getContext, setContext],
    );
    return createElement(WorkbookContext.Provider, { value }, children);
}
