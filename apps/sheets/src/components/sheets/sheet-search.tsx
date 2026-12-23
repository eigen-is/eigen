// The find bar around the sheet editor's grid. An open search counts its matches again on each version of the book, so
// the editor hands every version to this leaf: it renders the find bar's provider, and not the editor and the grid,
// which pass through it as children.

import type { WorkbookInstance } from '@workspace/sheet';
import type { Book } from '@workspace/sheet/engine';
import { DocSearchProvider } from '@workspace/ui/components/search/doc-search-provider';
import type { ComponentProps, Ref, RefObject } from 'react';
import { startTransition, useImperativeHandle, useState } from 'react';
import { useSheetSearchController } from './hooks/use-search-controller';

export type SheetSearchHandle = { showBook: (book: Book) => void };

type SheetSearchProps = Omit<ComponentProps<typeof DocSearchProvider>, 'controller'> & {
    ref: Ref<SheetSearchHandle>;
    workbookRef: RefObject<WorkbookInstance | null>;
    canWrite: boolean;
};

export function SheetSearch({ ref, workbookRef, canWrite, ...provider }: SheetSearchProps) {
    const [book, setBook] = useState<Book | null>(null);
    // The count may trail the grid, so a held key's edits don't wait for it.
    useImperativeHandle(ref, () => ({ showBook: (next) => startTransition(() => setBook(next)) }), []);
    const controller = useSheetSearchController(workbookRef, book, canWrite);
    return <DocSearchProvider {...provider} controller={controller} />;
}
