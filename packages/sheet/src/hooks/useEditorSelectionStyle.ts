// The style at the open cell editor's caret or selection, so the format controls, such as the toolbar's
// Bold, font, size and color, show the run the user is in rather than the cell's own style. It follows
// the selection as it moves. Null while no cell is open, or while one is open on a formula, where the
// controls show the cell. Each control that shows it reads it itself, so a cell that opens or a caret that moves
// renders that control and not the menu bar around it.

import { useContext, useEffect, useState } from 'react';
import { useWorkbook, WorkbookContext } from '../context';
import type { RunStyle } from '../state';
import { editorSelectionStyle, sameRunStyle } from '../state';

export function useEditorSelectionStyle(): RunStyle | null {
    const { refs } = useContext(WorkbookContext);
    // The style is state, read on each selectionchange. Read from the DOM during render, it would stay at
    // its first value in the app: the React Compiler memoizes the read, and a moved caret changes nothing
    // the compiler can see.
    const [style, setStyle] = useState<RunStyle | null>(null);
    const isEditing = useWorkbook((ctx) => ctx.editingCellPosition.length > 0);
    // The book hands out one look object while the open cell's look is unchanged.
    const cell = useWorkbook((ctx) => {
        const [r, c] = ctx.editingCellPosition;
        return ctx.editingCellPosition.length > 0 ? ctx.book.sheet(ctx.currentSheetId)?.look(r, c) : undefined;
    });

    useEffect(() => {
        const input = refs.cellInput.current;
        if (!isEditing || !input) {
            setStyle(null);
            return;
        }
        // A caret that moves inside one run keeps the style object, so the controls don't re-render.
        const read = () => {
            const next = input.textContent?.startsWith('=') ? null : editorSelectionStyle(input, cell);
            setStyle((style) => (style && next && sameRunStyle(style, next) ? style : next));
        };
        read();
        document.addEventListener('selectionchange', read);
        return () => document.removeEventListener('selectionchange', read);
    }, [isEditing, cell, refs.cellInput]);

    return isEditing ? style : null;
}
